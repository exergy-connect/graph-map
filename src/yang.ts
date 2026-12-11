/**
 * YANG side of graph-map, built on xYang (@exergy-connect/xyang):
 *  - load one or more modules (imports resolve through the in-memory fs shim)
 *  - look up schema nodes for instance members
 *  - resolve a leaf's type through its typedef chain to a YANG built-in type
 *  - validate the instance and return structured issues
 */
import "./shims/buffer";
import { YangParser, YangValidator, type YangModule, type YangStatement } from "@exergy-connect/xyang";
import { vfsReset, vfsWrite } from "./shims/fs";
import xyangTransform from "xyang-shared/xyang-transform.yang?raw";

export interface YangSource {
  /** File name as the user supplied it (display only). */
  file: string;
  text: string;
}

export interface LoadedSchema {
  /** Every module the parser loaded, by module name (imports included). */
  modules: Map<string, YangModule>;
  /** Modules no other supplied module imports: the ones parsed directly. */
  roots: YangModule[];
  /** Root modules that failed to parse and were skipped. */
  warnings: string[];
}

/** Loose view of xYang's StatementTypeShape (the union type is not exported by name). */
export type TypeShape = Record<string, unknown> & {
  kind: string;
  name: string;
  prefix?: string;
  scope_module?: string;
};

export type Category =
  | "string"
  | "integer"
  | "decimal"
  | "boolean"
  | "enumeration"
  | "identityref"
  | "reference"
  | "union"
  | "other";

export interface ResolvedType {
  /** The YANG built-in type the chain ends in, e.g. "uint16". */
  base: string;
  category: Category;
  /** Typedef names from the leaf's type to the built-in, e.g. ["at:host"]. */
  chain: string[];
  /** Restrictions met along the chain, most specific first. */
  restrictions: string[];
  units?: string;
  /** Final (built-in) type shape. */
  shape: TypeShape;
  /** Union members, each resolved. */
  members?: ResolvedType[];
}

const DATA_KEYWORDS = new Set(["container", "list", "leaf", "leaf-list", "anydata", "anyxml"]);

const INTEGER_TYPES = new Set(["int8", "int16", "int32", "int64", "uint8", "uint16", "uint32", "uint64"]);

export function categoryOf(base: string): Category {
  if (INTEGER_TYPES.has(base)) return "integer";
  switch (base) {
    case "string":
      return "string";
    case "decimal64":
      return "decimal";
    case "boolean":
      return "boolean";
    case "enumeration":
    case "bits":
      return "enumeration";
    case "identityref":
      return "identityref";
    case "leafref":
    case "instance-identifier":
      return "reference";
    case "union":
      return "union";
    default:
      return "other"; // empty, binary, unresolved
  }
}

interface Header {
  kind: "module" | "submodule";
  name: string;
  imports: string[];
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/.*$/gm, "$1");
}

export function readHeader(text: string): Header | undefined {
  const clean = stripComments(text);
  const m = /^\s*(module|submodule)\s+["']?([A-Za-z_][\w.-]*)/m.exec(clean);
  if (!m) return undefined;
  const imports = [...clean.matchAll(/\b(?:import|include)\s+["']?([A-Za-z_][\w.-]*)/g)].map((x) => x[1]);
  return { kind: m[1] as Header["kind"], name: m[2], imports };
}

/**
 * Parse every supplied module with one parser, so a module imported by several
 * others is loaded once and every augment lands on the same schema tree.
 */
export function loadSchema(sources: YangSource[]): LoadedSchema {
  vfsReset();
  // xYang looks for shared definitions under <ancestor>/shared; "/shared" is on every path.
  vfsWrite("/shared/xyang-transform.yang", xyangTransform);

  const headers = new Map<string, { header: Header; source: YangSource }>();
  for (const source of sources) {
    const header = readHeader(source.text);
    if (!header) throw new Error(`${source.file}: no 'module' or 'submodule' statement found`);
    if (headers.has(header.name)) throw new Error(`${source.file}: module '${header.name}' was supplied twice`);
    headers.set(header.name, { header, source });
    vfsWrite(`/yang/${header.name}.yang`, source.text);
  }

  const imported = new Set<string>();
  for (const { header } of headers.values()) header.imports.forEach((i) => imported.add(i));
  let rootNames = [...headers.values()]
    .filter(({ header }) => header.kind === "module" && !imported.has(header.name))
    .map(({ header }) => header.name);
  if (rootNames.length === 0) {
    rootNames = [...headers.values()].filter(({ header }) => header.kind === "module").map(({ header }) => header.name);
  }

  const parser = new YangParser();
  const modules = new Map<string, YangModule>();
  const roots: YangModule[] = [];
  const warnings: string[] = [];
  for (const name of rootNames) {
    const { source } = headers.get(name)!;
    let module: YangModule;
    try {
      module = parser.parseString(source.text, `/yang/${name}.yang`, "/yang");
    } catch (e) {
      // One broken module should not hide the rest of a large library.
      warnings.push(`${source.file}: ${(e as Error).message}`);
      continue;
    }
    roots.push(module);
    const registry = module.module_registry ?? { [module.name ?? name]: module };
    for (const [n, m] of Object.entries(registry)) if (!modules.has(n)) modules.set(n, m);
    if (module.name && !modules.has(module.name)) modules.set(module.name, module);
  }
  if (!roots.length) throw new Error(warnings.join("\n"));
  return { modules, roots, warnings };
}

/* ------------------------------------------------------------------ */
/* Schema lookup                                                       */
/* ------------------------------------------------------------------ */

export type SchemaParent = { statements?: YangStatement[] };

/**
 * How a statement appears in instance data: its keyword for ordinary data nodes,
 * "container" for RFC 8791 sx:structure (xYang sets data_node_kind) and for
 * notifications (whose content can be carried in anydata).
 */
export function nodeKeyword(s: YangStatement): string | undefined {
  if (s.keyword && DATA_KEYWORDS.has(s.keyword)) return s.keyword;
  if (s.data_node_kind && DATA_KEYWORDS.has(s.data_node_kind)) return s.data_node_kind;
  if (s.keyword === "notification") return "container";
  return undefined;
}

/** Data-node children, looking through choice and case (they never appear in instance data). */
export function dataChildren(parent: SchemaParent): YangStatement[] {
  const out: YangStatement[] = [];
  for (const s of parent.statements ?? []) {
    if (nodeKeyword(s)) out.push(s);
    else if (s.keyword === "choice" || s.keyword === "case") out.push(...dataChildren(s));
  }
  return out;
}

export function splitMember(key: string): { module?: string; local: string } {
  const i = key.indexOf(":");
  return i > 0 ? { module: key.slice(0, i), local: key.slice(i + 1) } : { local: key };
}

/** The schema node for instance member `key` under `parent`. */
export function findChild(parent: SchemaParent, key: string, parentModule?: string): YangStatement | undefined {
  const { module, local } = splitMember(key);
  const matches = dataChildren(parent).filter((s) => s.name === local);
  if (matches.length <= 1) return matches[0];
  const wanted = module ?? parentModule;
  return matches.find((s) => (s.defining_module ?? parentModule) === wanted) ?? matches[0];
}

/** The schema node and owning module for a top-level member such as "acme-network:network". */
export function findTopLevel(schema: LoadedSchema, key: string): { stmt?: YangStatement; module?: string } {
  const { module, local } = splitMember(key);
  if (module) {
    const m = schema.modules.get(module);
    return { stmt: m ? findChild(m, local) : undefined, module };
  }
  for (const m of [...schema.roots, ...schema.modules.values()]) {
    const stmt = findChild(m, local);
    if (stmt) return { stmt, module: m.name };
  }
  return {};
}

/* ------------------------------------------------------------------ */
/* Type resolution                                                     */
/* ------------------------------------------------------------------ */

function typedefModule(t: TypeShape, schema: LoadedSchema): YangModule | undefined {
  const scope = t.scope_module ? schema.modules.get(t.scope_module) : undefined;
  if (!t.prefix) return scope;
  if (scope && scope.prefix === t.prefix) return scope;
  const viaImport = scope?.import_prefixes?.[t.prefix];
  if (viaImport) return viaImport;
  for (const fileImports of Object.values(scope?.file_imports ?? {})) {
    if (fileImports[t.prefix]) return fileImports[t.prefix];
  }
  return [...schema.modules.values()].find((m) => m.prefix === t.prefix);
}

function describeRestrictions(t: TypeShape): string[] {
  const r: string[] = [];
  if (typeof t.range === "string") r.push(`range ${t.range}`);
  if (typeof t.length === "string") r.push(`length ${t.length}`);
  if (typeof t.fraction_digits === "number") r.push(`fraction-digits ${t.fraction_digits}`);
  const patterns = Array.isArray(t.patterns) ? (t.patterns as { pattern: string; invert_match?: boolean }[]) : [];
  for (const p of patterns) r.push(`${p.invert_match ? "pattern (inverted)" : "pattern"} ${p.pattern}`);
  if (!patterns.length && typeof t.pattern === "string") r.push(`pattern ${t.pattern}`);
  if (Array.isArray(t.enums) && t.enums.length) r.push(`enum ${(t.enums as string[]).join(" | ")}`);
  if (Array.isArray(t.bits) && t.bits.length) {
    const names = (t.bits as unknown[]).map((b) => (typeof b === "string" ? b : String((b as { name?: string }).name ?? b)));
    r.push(`bits ${names.join(" ")}`);
  }
  if (Array.isArray(t.identityref_bases)) {
    const bases = (t.identityref_bases as { prefix?: string; name: string }[]).map((b) => (b.prefix ? `${b.prefix}:${b.name}` : b.name));
    r.push(`base ${bases.join(", ")}`);
  }
  if (t.path && typeof t.path === "object" && typeof (t.path as { source?: unknown }).source === "string") {
    r.push(`path ${(t.path as { source: string }).source}`);
  }
  if (t.require_instance === false) r.push("require-instance false");
  return r;
}

export function resolveType(type: TypeShape | undefined, schema: LoadedSchema, depth = 0): ResolvedType | undefined {
  if (!type) return undefined;
  const chain: string[] = [];
  const restrictions: string[] = [];
  let units: string | undefined;
  let t: TypeShape = type;
  for (let guard = 0; t.kind === "derived" && guard < 32; guard++) {
    restrictions.push(...describeRestrictions(t));
    units ??= typeof t.units === "string" ? t.units : undefined;
    chain.push(t.prefix ? `${t.prefix}:${t.name}` : t.name);
    const owner = typedefModule(t, schema);
    const typedef = owner?.typedefs?.[t.name] as { type?: TypeShape; units?: string } | undefined;
    if (!typedef?.type) {
      return { base: t.name, category: "other", chain, restrictions: [...restrictions, "typedef not found"], units, shape: t };
    }
    units ??= typedef.units;
    t = typedef.type;
  }
  restrictions.push(...describeRestrictions(t));
  units ??= typeof t.units === "string" ? t.units : undefined;
  const resolved: ResolvedType = { base: t.name, category: categoryOf(t.name), chain, restrictions, units, shape: t };
  if (t.kind === "union" && Array.isArray(t.types) && depth < 8) {
    resolved.members = (t.types as TypeShape[]).map((m) => resolveType(m, schema, depth + 1)!).filter(Boolean);
  }
  return resolved;
}

/** "at:host → union { at:ipv4-address → string | string }" */
export function formatType(r: ResolvedType): string {
  const base =
    r.members && r.members.length ? `union { ${r.members.map(formatType).join(" | ")} }` : r.base;
  return [...r.chain, base].join(" → ");
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export interface Issue {
  code: string;
  path: string;
  message: string;
  severity: "error" | "warning";
}

function topMember(path: string): string | undefined {
  const parts = path.split("/");
  return parts.length === 2 ? parts[1].replace(/~1/g, "/").replace(/~0/g, "~") : undefined;
}

/**
 * xYang validates a document against one module's data tree. A document can hold
 * top-level members of several loaded modules, so validate once per owning module
 * and drop the "unknown-field" reports each pass makes about the other modules' members.
 */
export function validateInstance(schema: LoadedSchema, data: unknown, nativeJson: boolean): Issue[] {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return [{ code: "document", path: "", message: "The instance document must be a JSON object", severity: "error" }];
  }
  const owners = new Map<string, string>(); // member -> module
  for (const key of Object.keys(data)) {
    const { module } = findTopLevel(schema, key);
    if (module && schema.modules.has(module)) owners.set(key, module);
  }
  const modulesToRun = new Set(owners.values());
  if (modulesToRun.size === 0 && schema.roots[0]?.name) modulesToRun.add(schema.roots[0].name);

  const seen = new Set<string>();
  const issues: Issue[] = [];
  for (const moduleName of modulesToRun) {
    const module = schema.modules.get(moduleName)!;
    let result;
    try {
      result = new YangValidator(module, { nativeJson }).validateDetailed(data);
    } catch (e) {
      issues.push({ code: "validator", path: "", message: `${moduleName}: ${(e as Error).message}`, severity: "error" });
      continue;
    }
    const all = [
      ...result.errors.map((e) => ({ ...e, severity: "error" as const })),
      ...result.warnings.map((w) => ({ ...w, severity: "warning" as const })),
    ];
    for (const issue of all) {
      const member = topMember(issue.path);
      if (issue.code === "unknown-field" && member && owners.has(member) && owners.get(member) !== moduleName) continue;
      const id = `${issue.code}|${issue.path}|${issue.message}`;
      if (seen.has(id)) continue;
      seen.add(id);
      issues.push({ code: issue.code, path: issue.path, message: issue.message, severity: issue.severity });
    }
  }
  return issues;
}
