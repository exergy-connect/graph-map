/**
 * Walk a JSON instance alongside its YANG schema and produce a tree of typed
 * nodes. Every node id is the RFC 6901 JSON Pointer of the instance value, the
 * same form xYang uses for validation issue paths.
 */
import type { YangStatement } from "@exergy-connect/xyang";
import {
  type Category,
  type Issue,
  type LoadedSchema,
  type ResolvedType,
  type TypeShape,
  findChild,
  findTopLevel,
  nodeKeyword,
  resolveType,
  splitMember,
} from "./yang";

export type Kind =
  | "root"
  | "container"
  | "list"
  | "entry"
  | "leaf-list"
  | "leaf"
  | "item"
  | "anydata"
  | "unknown";

export interface TNode {
  /** JSON Pointer of the value ("" for the document). */
  id: string;
  parent: TNode | null;
  /** Instance member name or array index. */
  key: string;
  /** Schema node name (YANG identifier), when known. */
  schemaName: string;
  label: string;
  kind: Kind;
  /** Leaf type category. Undefined for structural nodes. */
  category?: Category;
  stmt?: YangStatement;
  type?: ResolvedType;
  module?: string;
  value?: unknown;
  children: TNode[];
  depth: number;
  issues: Issue[];
  /** Number of descendants (for collapse badges). */
  size: number;
}

export interface InstanceTree {
  root: TNode;
  byId: Map<string, TNode>;
  /** Leafref edges: source leaf -> resolved target leaves. */
  refs: { from: TNode; to: TNode }[];
  /** Issues whose path is not in the instance, attached to the nearest ancestor. */
  orphanIssues: Issue[];
}

const MAX_LABEL = 36;

export function escapePointer(key: string): string {
  return key.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function formatValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value) && value.length === 1 && value[0] === null) return "[null]";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function clip(s: string, n = MAX_LABEL): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function isEmptyValue(v: unknown): boolean {
  return v === null || (Array.isArray(v) && v.length === 1 && v[0] === null);
}

export function buildTree(data: unknown, schema: LoadedSchema): InstanceTree {
  const byId = new Map<string, TNode>();
  const typeCache = new Map<object, ResolvedType | undefined>();

  const typeOf = (stmt: YangStatement): ResolvedType | undefined => {
    const t = stmt.type as TypeShape | undefined;
    if (!t) return undefined;
    if (!typeCache.has(t)) typeCache.set(t, resolveType(t, schema));
    return typeCache.get(t);
  };

  const make = (parent: TNode | null, key: string, kind: Kind, extra: Partial<TNode> = {}): TNode => {
    const id = parent ? `${parent.id}/${escapePointer(key)}` : "";
    const node: TNode = {
      id,
      parent,
      key,
      schemaName: extra.stmt?.name ?? splitMember(key).local,
      label: key,
      kind,
      children: [],
      depth: parent ? parent.depth + 1 : 0,
      issues: [],
      size: 0,
      ...extra,
    };
    byId.set(id, node);
    parent?.children.push(node);
    return node;
  };

  const walkMembers = (obj: Record<string, unknown>, parent: TNode, schemaParent: YangStatement | undefined) => {
    for (const [key, value] of Object.entries(obj)) {
      const { module } = splitMember(key);
      const stmt = schemaParent ? findChild(schemaParent, key, module ?? parent.module) : undefined;
      walk(value, parent, key, stmt, module ?? parent.module);
    }
  };

  const walkUnknown = (value: unknown, parent: TNode, key: string): TNode => {
    const node = make(parent, key, "unknown", { value: isPlainObject(value) || Array.isArray(value) ? undefined : value });
    if (isPlainObject(value)) {
      node.label = key;
      for (const [k, v] of Object.entries(value)) walkUnknown(v, node, k);
    } else if (Array.isArray(value)) {
      node.label = `${key} [${value.length}]`;
      value.forEach((v, i) => walkUnknown(v, node, String(i)));
    } else {
      node.label = clip(`${key}: ${formatValue(value)}`);
    }
    return node;
  };

  const entryLabel = (listStmt: YangStatement, entry: unknown, index: string): string => {
    const keys = (listStmt.key ?? "").split(/\s+/).filter(Boolean);
    if (isPlainObject(entry) && keys.length) {
      const parts = keys
        .map((k) => {
          const member = Object.keys(entry).find((m) => splitMember(m).local === k);
          return member === undefined ? undefined : `${k}=${String(entry[member])}`;
        })
        .filter(Boolean);
      if (parts.length) return clip(parts.join(", "));
    }
    return `#${index}`;
  };

  const walk = (value: unknown, parent: TNode, key: string, stmt: YangStatement | undefined, module?: string): void => {
    if (!stmt) {
      walkUnknown(value, parent, key);
      return;
    }
    const name = stmt.name ?? splitMember(key).local;
    switch (nodeKeyword(stmt)) {
      case "container": {
        const node = make(parent, key, "container", { stmt, module, label: clip(name) });
        if (isPlainObject(value)) walkMembers(value, node, stmt);
        else node.value = value;
        return;
      }
      case "list": {
        const node = make(parent, key, "list", { stmt, module });
        if (Array.isArray(value)) {
          node.label = clip(`${name} [${value.length}]`);
          value.forEach((entry, i) => {
            const e = make(node, String(i), "entry", { stmt, module, label: entryLabel(stmt, entry, String(i)) });
            if (isPlainObject(entry)) walkMembers(entry, e, stmt);
          });
        } else if (isPlainObject(value)) {
          // native encoding: entries keyed by their key value
          const entries = Object.entries(value);
          node.label = clip(`${name} [${entries.length}]`);
          for (const [k, entry] of entries) {
            const e = make(node, k, "entry", { stmt, module, label: clip(`${stmt.key ?? "key"}=${k}`) });
            if (isPlainObject(entry)) walkMembers(entry, e, stmt);
          }
        } else {
          node.label = clip(name);
          node.value = value;
        }
        return;
      }
      case "leaf-list": {
        const type = typeOf(stmt);
        const items = Array.isArray(value) ? value : [value];
        const node = make(parent, key, "leaf-list", {
          stmt,
          module,
          type,
          category: type?.category ?? "other",
          label: clip(`${name} [${items.length}]`),
        });
        items.forEach((item, i) =>
          make(node, String(i), "item", {
            stmt,
            module,
            type,
            category: type?.category ?? "other",
            value: item,
            label: clip(formatValue(item)),
          }),
        );
        return;
      }
      case "leaf": {
        const type = typeOf(stmt);
        const shown = type?.base === "empty" && isEmptyValue(value) ? "empty" : formatValue(value);
        make(parent, key, "leaf", {
          stmt,
          module,
          type,
          category: type?.category ?? "other",
          value,
          label: clip(`${name}: ${shown}`),
        });
        return;
      }
      case "anydata":
      case "anyxml": {
        const node = make(parent, key, "anydata", { stmt, module, label: clip(name), category: "other" });
        if (isPlainObject(value)) {
          // RFC 7951 anydata content is module-qualified: type it when that module is loaded.
          for (const [k, v] of Object.entries(value)) {
            const top = splitMember(k).module ? findTopLevel(schema, k) : {};
            walk(v, node, k, top.stmt, top.module);
          }
        } else node.value = value;
        return;
      }
      default:
        walkUnknown(value, parent, key);
    }
  };

  const root = make(null, "", "root", { label: "document" });
  if (isPlainObject(data)) {
    for (const [key, value] of Object.entries(data)) {
      const { stmt, module } = findTopLevel(schema, key);
      walk(value, root, key, stmt, module);
    }
  } else {
    root.value = data;
  }

  const count = (n: TNode): number => (n.size = n.children.reduce((s, c) => s + 1 + count(c), 0));
  count(root);

  return { root, byId, refs: resolveRefs(byId), orphanIssues: [] };
}

/** Attach validation issues to nodes (nearest existing ancestor for missing paths). */
export function attachIssues(tree: InstanceTree, issues: Issue[]): void {
  for (const n of tree.byId.values()) n.issues = [];
  tree.orphanIssues = [];
  for (const issue of issues) {
    let path = issue.path;
    let node = tree.byId.get(path);
    while (!node && path) {
      path = path.slice(0, path.lastIndexOf("/"));
      node = tree.byId.get(path);
    }
    (node ?? tree.root).issues.push(issue);
    if (!tree.byId.has(issue.path)) tree.orphanIssues.push(issue);
  }
}

/* ------------------------------------------------------------------ */
/* Leafref resolution (a practical subset of XPath)                    */
/* ------------------------------------------------------------------ */

interface PathExpr {
  kind: "path";
  isAbsolute: boolean;
  segments: { step: string; predicate?: Expr }[];
}
type Expr =
  | PathExpr
  | { kind: "binary"; operator: string; left: Expr; right: Expr }
  | { kind: "function"; name: string; args: Expr[] }
  | { kind: string; value?: unknown };

/** XPath parent: a list entry's parent is the list's parent, not the list node. */
function xpParent(n: TNode): TNode | null {
  const p = n.parent;
  if (p && (n.kind === "entry" || n.kind === "item") && (p.kind === "list" || p.kind === "leaf-list")) return p.parent;
  return p;
}

function xpChildren(n: TNode, name: string): TNode[] {
  const out: TNode[] = [];
  for (const c of n.children) {
    if (c.schemaName !== name) continue;
    if (c.kind === "list" || c.kind === "leaf-list") out.push(...c.children);
    else out.push(c);
  }
  return out;
}

function evalPath(path: PathExpr, context: TNode, current: TNode, root: TNode): TNode[] {
  let set: TNode[] = [path.isAbsolute ? root : context];
  for (const seg of path.segments) {
    if (seg.step === "..") set = set.map(xpParent).filter((n): n is TNode => !!n);
    else if (seg.step === ".") continue;
    else {
      const local = splitMember(seg.step).local;
      set = set.flatMap((n) => xpChildren(n, local));
    }
    if (seg.predicate) set = set.filter((n) => evalPredicate(seg.predicate!, n, current, root));
  }
  return set;
}

function evalValues(e: Expr, context: TNode, current: TNode, root: TNode): unknown[] | undefined {
  if (e.kind === "path") return evalPath(e as PathExpr, context, current, root).map((n) => n.value);
  if (e.kind === "binary") {
    const b = e as Extract<Expr, { kind: "binary" }>;
    if (b.operator === "/" && b.left.kind === "function" && (b.left as { name: string }).name === "current") {
      return b.right.kind === "path" ? evalPath(b.right as PathExpr, current, current, root).map((n) => n.value) : undefined;
    }
    return undefined;
  }
  if (e.kind === "function" && (e as { name: string }).name === "current") return [current.value];
  if ("value" in e && e.value !== undefined) return [e.value];
  return undefined;
}

function evalPredicate(e: Expr, context: TNode, current: TNode, root: TNode): boolean {
  if (e.kind !== "binary") return true;
  const b = e as Extract<Expr, { kind: "binary" }>;
  if (b.operator === "and") return evalPredicate(b.left, context, current, root) && evalPredicate(b.right, context, current, root);
  if (b.operator !== "=") return true; // unsupported: do not filter
  const l = evalValues(b.left, context, current, root);
  const r = evalValues(b.right, context, current, root);
  if (!l || !r) return true;
  return l.some((x) => r.some((y) => String(x) === String(y)));
}

function resolveRefs(byId: Map<string, TNode>): { from: TNode; to: TNode }[] {
  const root = byId.get("")!;
  const refs: { from: TNode; to: TNode }[] = [];
  for (const node of byId.values()) {
    if (node.kind !== "leaf" && node.kind !== "item") continue;
    const shape = node.type?.shape;
    if (!shape || shape.name !== "leafref") continue;
    const path = shape.path as PathExpr | undefined;
    if (!path || path.kind !== "path") continue;
    let targets: TNode[] = [];
    try {
      // XPath context for a leafref path is the leaf itself (RFC 7950 §9.9.2).
      targets = evalPath(path, node, node, root);
    } catch {
      targets = [];
    }
    for (const t of targets) {
      if (t !== node && (t.kind === "leaf" || t.kind === "item") && String(t.value) === String(node.value)) {
        refs.push({ from: node, to: t });
      }
    }
  }
  return refs;
}
