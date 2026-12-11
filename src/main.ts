import "./style.css";
import { GraphView, type LayoutMode } from "./graph";
import { CATEGORIES, STRUCTURE, chrome, currentTheme, seriesColor } from "./palette";
import { attachIssues, buildTree, formatValue, type InstanceTree, type TNode } from "./tree";
import {
  type Category,
  type Issue,
  type LoadedSchema,
  type YangSource,
  formatType,
  loadSchema,
  readHeader,
  validateInstance,
} from "./yang";
import sampleNetwork from "./samples/acme-network.yang?raw";
import sampleTypes from "./samples/acme-types.yang?raw";
import sampleJson from "./samples/network.json?raw";
import jaxTypesYang from "../examples/novamac/jax-types.yang?raw";
import jaxAppYang from "../examples/novamac/jax-app.yang?raw";
import novamacYang from "../examples/novamac/novamac.yang?raw";
import novamacJson from "../examples/novamac/novamac.json?raw";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STORE_KEY = "graph-map:v1";

interface State {
  sources: YangSource[];
  json: string;
  native: boolean;
}

const state: State = { sources: [], json: "", native: false };
let schema: LoadedSchema | null = null;
let schemaKey = "";
let tree: InstanceTree | null = null;
let issues: Issue[] = [];
let selected: TNode | null = null;
let highlight = new Set<Category>();
let view: "graph" | "table" = "graph";
let matches: TNode[] = [];
let matchIndex = 0;

const graph = new GraphView($("cy"), {
  onSelect: (n) => select(n, false),
  onHover: showTooltip,
});

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

function save(): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    /* quota exceeded: keep working without persistence */
  }
}

function restore(): boolean {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw) as State;
    if (!Array.isArray(s.sources)) return false;
    Object.assign(state, s);
    return true;
  } catch {
    return false;
  }
}

const SAMPLES: Record<string, { sources: YangSource[]; json: string }> = {
  acme: {
    sources: [
      { file: "acme-network.yang", text: sampleNetwork },
      { file: "acme-types.yang", text: sampleTypes },
    ],
    json: sampleJson,
  },
  novamac: {
    sources: [
      { file: "jax-types.yang", text: jaxTypesYang },
      { file: "jax-app.yang", text: jaxAppYang },
      { file: "novamac.yang", text: novamacYang },
    ],
    json: novamacJson,
  },
};

function loadSample(): void {
  const sample = SAMPLES[$<HTMLSelectElement>("sample").value] ?? SAMPLES.acme;
  state.sources = sample.sources.map((s) => ({ ...s }));
  state.json = sample.json;
  state.native = false;
  syncInputs();
  run(true);
}

/* ------------------------------------------------------------------ */
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

function syncInputs(): void {
  $<HTMLTextAreaElement>("json-text").value = state.json;
  $<HTMLSelectElement>("encoding").value = state.native ? "native" : "rfc7951";
  renderModules();
}

function renderModules(): void {
  const list = $("module-list");
  $("module-count").textContent = state.sources.length ? `(${state.sources.length})` : "";
  if (!state.sources.length) {
    list.innerHTML = `<li class="empty-row">No modules loaded</li>`;
    return;
  }
  const roots = new Set(schema?.roots.map((m) => m.name));
  list.innerHTML = state.sources
    .map((s, i) => {
      const h = readHeader(s.text);
      const name = h?.name ?? s.file;
      const tag = h?.kind === "submodule" ? "submodule" : roots.has(name) ? "" : "imported";
      return `<li title="${esc(s.file)}"><span class="name">${esc(name)}</span><span class="tag">${tag}</span><button data-i="${i}" aria-label="Remove ${esc(name)}">✕</button></li>`;
    })
    .join("");
}

async function addFiles(files: Iterable<File>): Promise<void> {
  let changed = false;
  for (const f of files) {
    const text = await f.text();
    if (/\.json$/i.test(f.name) || (!/\.yang$/i.test(f.name) && /^\s*[{[]/.test(text))) {
      state.json = text;
      changed = true;
    } else {
      const name = readHeader(text)?.name;
      state.sources = state.sources.filter((s) => readHeader(s.text)?.name !== name);
      state.sources.push({ file: f.name, text });
      changed = true;
    }
  }
  if (changed) {
    syncInputs();
    run(true);
  }
}

/* ------------------------------------------------------------------ */
/* Pipeline                                                            */
/* ------------------------------------------------------------------ */

function showEmpty(html: string | null): void {
  const el = $("empty");
  el.hidden = html === null;
  if (html !== null) el.innerHTML = `<div>${html}</div>`;
}

function setStatus(text: string, cls: string): void {
  const s = $("status");
  s.textContent = text;
  s.className = `status ${cls}`;
}

function fatal(title: string, detail: string): void {
  tree = null;
  issues = [];
  setStatus("✕ Not rendered", "bad");
  $("issues").innerHTML = `<li class="fatal"><span class="icon error">✕</span><span>${esc(title)}</span><span class="path">${esc(detail)}</span></li>`;
  showEmpty(`<b>${esc(title)}</b><pre>${esc(detail)}</pre>`);
  renderLegend();
  renderDetails();
}

function run(fresh = false): void {
  save();
  if (!state.sources.length) {
    schema = null;
    renderModules();
    return fatal("No YANG modules", "Add the .yang module(s) that define your data, or click “Load sample”.");
  }
  const key = JSON.stringify(state.sources.map((s) => s.text));
  if (key !== schemaKey || !schema) {
    try {
      schema = loadSchema(state.sources);
      schemaKey = key;
    } catch (e) {
      schema = null;
      schemaKey = "";
      renderModules();
      return fatal("YANG could not be parsed", (e as Error).message);
    }
    fresh = true;
  }
  renderModules();

  let data: unknown;
  try {
    data = JSON.parse(state.json);
  } catch (e) {
    return fatal("JSON could not be parsed", (e as Error).message);
  }

  issues = validateInstance(schema, data, state.native);
  const previousSelection = selected?.id;
  tree = buildTree(data, schema);
  attachIssues(tree, issues);
  showEmpty(null);
  graph.setTree(tree, !fresh);
  selected = previousSelection !== undefined ? (tree.byId.get(previousSelection) ?? null) : null;
  graph.select(selected);

  renderIssues();
  renderLegend();
  renderDetails();
  if (view === "table") renderTable();
  applySearch(false);
}

/* ------------------------------------------------------------------ */
/* Validation list                                                     */
/* ------------------------------------------------------------------ */

function renderIssues(): void {
  const skipped = (schema?.warnings ?? [])
    .map((w) => `<li class="fatal"><span class="icon warning">△</span><span>Module skipped: it could not be parsed</span><span class="path">${esc(w)}</span></li>`)
    .join("");
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.length - errors;
  if (!issues.length) setStatus("✓ Valid", "ok");
  else setStatus(`⚠ ${errors} error${errors === 1 ? "" : "s"}${warnings ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}`, errors ? "bad" : "warn");
  $("issues").innerHTML = issues
    .map(
      (i, idx) =>
        `<li data-idx="${idx}"><span class="icon ${i.severity}">${i.severity === "error" ? "⚠" : "△"}</span><span>${esc(i.message)}</span><span class="path">${esc(i.path || "/")} · ${esc(i.code)}</span></li>`,
    )
    .join("") + skipped;
}

function nodeForPath(path: string): TNode | undefined {
  if (!tree) return undefined;
  let p = path;
  let n = tree.byId.get(p);
  while (!n && p) {
    p = p.slice(0, p.lastIndexOf("/"));
    n = tree.byId.get(p);
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* Legend                                                              */
/* ------------------------------------------------------------------ */

function shapeSvg(shape: string, fill: string, stroke = "none", dashed = false): string {
  const s = `fill="${fill}" stroke="${stroke}" stroke-width="1.5"${dashed ? ' stroke-dasharray="2 1.5"' : ""}`;
  const body: Record<string, string> = {
    ellipse: `<circle cx="7" cy="7" r="5.5" ${s}/>`,
    "round-rectangle": `<rect x="1" y="3" width="12" height="8" rx="2" ${s}/>`,
    rhomboid: `<path d="M4 3h9l-3 8H1z" ${s}/>`,
    hexagon: `<path d="M4 2.5h6l3 4.5-3 4.5H4L1 7z" ${s}/>`,
    tag: `<path d="M1 3h8l4 4-4 4H1z" ${s}/>`,
    diamond: `<path d="M7 1l6 6-6 6-6-6z" ${s}/>`,
    star: `<path d="M7 1l1.8 3.9 4.2.4-3.2 2.8.9 4.1L7 10.1 3.3 12.2l.9-4.1L1 5.3l4.2-.4z" ${s}/>`,
  };
  return `<svg class="swatch" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">${body[shape] ?? body.ellipse}</svg>`;
}

let legendOpen = true;

function renderLegend(): void {
  const theme = currentTheme();
  const c = chrome(theme);
  const counts = new Map<string, number>();
  if (tree) {
    for (const n of tree.byId.values()) {
      if (n.category && (n.kind === "leaf" || n.kind === "item" || n.kind === "anydata")) counts.set(n.category, (counts.get(n.category) ?? 0) + 1);
      const k = n.kind === "item" ? "leaf" : n.kind;
      counts.set(`kind:${k}`, (counts.get(`kind:${k}`) ?? 0) + 1);
    }
  }
  const head = `<h3>Leaf type <button class="collapse" id="legend-toggle" aria-expanded="${legendOpen}" title="${legendOpen ? "Hide" : "Show"} legend">${legendOpen ? "–" : "+"}</button></h3>`;
  if (!legendOpen) {
    $("legend").innerHTML = head;
    return;
  }
  const types = CATEGORIES.map((cat) => {
    const n = counts.get(cat.id) ?? 0;
    return `<button class="item${n ? "" : " zero"}" data-cat="${cat.id}" aria-pressed="${highlight.has(cat.id)}" title="${esc(cat.types)}: click to highlight">
      ${shapeSvg("ellipse", seriesColor(theme, cat.id))}<span>${cat.id === "enumeration" ? "enum / bits" : cat.id === "reference" ? "leafref" : cat.id === "other" ? "empty / binary" : cat.label}</span><span class="count">${n}</span></button>`;
  }).join("");
  const structure = STRUCTURE.map((s) => {
    const n = s.kind === "leaf" ? undefined : (counts.get(`kind:${s.kind}`) ?? 0);
    const svg = s.kind === "unknown" ? shapeSvg(s.shape, c.surface, c.ink2, true) : shapeSvg(s.shape, s.kind === "leaf" ? c.axis : c.structure);
    return `<div class="item${n === 0 ? " zero" : ""}" title="${esc(s.note)}">${svg}<span>${s.label}</span><span class="count">${n ?? ""}</span></div>`;
  }).join("");
  const marks = `
    <div class="item">${shapeSvg("ellipse", c.axis, c.critical)}<span>⚠ validation error</span><span class="count">${issues.filter((i) => i.severity === "error").length}</span></div>
    <div class="item"><svg class="swatch" width="14" height="14" aria-hidden="true"><path d="M1 7h12" stroke="${seriesColor(theme, "reference")}" stroke-width="1.5" stroke-dasharray="3 2"/></svg><span>leafref → target</span><span class="count">${tree?.refs.length ?? 0}</span></div>`;
  $("legend").innerHTML = `${head}${types}<h3>Structure</h3>${structure}${marks}<div class="note">Click a type to highlight it.</div>`;
}

/* ------------------------------------------------------------------ */
/* Details                                                             */
/* ------------------------------------------------------------------ */

function schemaPath(n: TNode): string {
  const parts: string[] = [];
  for (let p: TNode | null = n; p && p.kind !== "root"; p = p.parent) {
    if (p.kind === "entry" || p.kind === "item") continue;
    parts.unshift(p.parent?.kind === "root" ? (p.key.includes(":") ? p.key : `${p.module ?? ""}:${p.schemaName}`) : p.schemaName);
  }
  return `/${parts.join("/")}`;
}

function kindLabel(n: TNode): string {
  switch (n.kind) {
    case "entry":
      return "list entry";
    case "item":
      return "leaf-list item";
    case "unknown":
      return "not in schema";
    case "root":
      return "document";
    default:
      return n.stmt?.keyword ?? n.kind;
  }
}

function nodeLink(n: TNode, text?: string): string {
  return `<button class="link" data-goto="${esc(n.id)}">${esc(text ?? (n.id || "/"))}</button>`;
}

function renderDetails(): void {
  const el = $("details");
  const n = selected;
  if (!n || !tree) {
    el.innerHTML = `<p class="muted">Select a node to see its YANG definition. Double-click a node to collapse or expand it.</p>${
      tree ? `<dl><dt>Nodes</dt><dd>${tree.byId.size}</dd><dt>Leafref edges</dt><dd>${tree.refs.length}</dd><dt>Modules loaded</dt><dd>${schema?.modules.size ?? 0} (${schema?.roots.length ?? 0} top-level)</dd></dl>` : ""
    }`;
    return;
  }
  const theme = currentTheme();
  const c = chrome(theme);
  const color = n.category ? seriesColor(theme, n.category) : n.kind === "unknown" ? c.surface : c.structure;
  const shape = { root: "diamond", container: "round-rectangle", list: "rhomboid", entry: "hexagon", "leaf-list": "tag", anydata: "star" }[n.kind as string] ?? "ellipse";
  const stmt = n.stmt;
  const rows: string[] = [];
  const row = (k: string, v: string | undefined, mono = false) => {
    if (v !== undefined && v !== "") rows.push(`<dt>${k}</dt><dd${mono ? ' class="mono"' : ""}>${v}</dd>`);
  };

  row("Instance path", esc(n.id || "/"), true);
  if (n.kind !== "root" && n.kind !== "unknown") row("Schema path", esc(schemaPath(n)), true);
  if (n.module) row("Module", esc(n.module), true);
  if (n.type) {
    row("Type", esc(formatType(n.type)), true);
    row("Built-in type", `${esc(n.type.base)}${n.category ? ` <span class="muted">· ${CATEGORIES.find((x) => x.id === n.category)?.label}</span>` : ""}`);
    if (n.type.restrictions.length) row("Restrictions", `<ul>${n.type.restrictions.map((r) => `<li class="mono">${esc(r)}</li>`).join("")}</ul>`);
    if (n.type.units) row("Units", esc(n.type.units));
  }
  if (stmt?.key) row("Key", esc(stmt.key), true);
  if (stmt) {
    const flags: string[] = [];
    if (stmt.mandatory) flags.push("mandatory");
    if (stmt.config === false) flags.push("config false");
    if (stmt.presence) flags.push(`presence “${esc(stmt.presence)}”`);
    if (stmt.min_elements !== undefined) flags.push(`min-elements ${stmt.min_elements}`);
    if (stmt.max_elements !== undefined) flags.push(`max-elements ${stmt.max_elements}`);
    row("Properties", flags.join(" · "));
    const def = stmt.default ?? stmt.defaults;
    if (def !== undefined && !(Array.isArray(def) && !def.length)) row("Default", esc(JSON.stringify(def)), true);
  }
  if (n.kind === "leaf" || n.kind === "item" || (n.kind === "unknown" && !n.children.length) || n.value !== undefined) {
    row("Value", `<pre>${esc(formatValue(n.value))}</pre>`);
  }
  if (n.children.length) row("Children", `${n.children.length} direct · ${n.size} total`);
  if (stmt?.description) row("Description", esc(stmt.description));

  const out = tree.refs.filter((r) => r.from === n);
  const inc = tree.refs.filter((r) => r.to === n);
  if (n.type?.base === "leafref") {
    row("References", out.length ? `<ul>${out.map((r) => `<li>${nodeLink(r.to)}</li>`).join("")}</ul>` : `<span class="muted">no matching target in this instance</span>`);
  }
  if (inc.length) row("Referenced by", `<ul>${inc.map((r) => `<li>${nodeLink(r.from)}</li>`).join("")}</ul>`);
  if (n.issues.length) {
    row(
      "Validation",
      `<ul>${n.issues.map((i) => `<li class="issue"><b>${i.severity === "error" ? "⚠" : "△"}</b> ${esc(i.message)}${i.path !== n.id ? ` <span class="muted mono">(${esc(i.path)})</span>` : ""}</li>`).join("")}</ul>`,
    );
  }
  if (n.parent) row("Parent", nodeLink(n.parent, n.parent.id || "/ (document)"));

  const title = n.kind === "root" ? "document" : n.kind === "entry" ? n.label : n.schemaName;
  el.innerHTML = `<div class="kind">${esc(kindLabel(n))}</div><h3>${shapeSvg(shape, color, n.kind === "unknown" ? c.ink2 : "none", n.kind === "unknown")}${esc(title)}</h3><dl>${rows.join("")}</dl>`;
}

function select(n: TNode | null, focus: boolean): void {
  selected = n;
  if (n && focus) graph.focus(n);
  else graph.select(n);
  renderDetails();
  if (view === "table") markTableSelection();
}

/* ------------------------------------------------------------------ */
/* Tooltip                                                             */
/* ------------------------------------------------------------------ */

function showTooltip(n: TNode | null, x: number, y: number): void {
  const tip = $("tooltip");
  if (!n) {
    tip.hidden = true;
    return;
  }
  const type = n.type ? formatType(n.type) : n.kind === "unknown" ? "not defined in the YANG model" : kindLabel(n);
  const value = n.kind === "leaf" || n.kind === "item" || (n.kind === "unknown" && n.value !== undefined) ? formatValue(n.value) : "";
  const issue = n.issues[0];
  tip.innerHTML = `<div class="t-name">${esc(n.kind === "entry" ? n.label : n.schemaName || "document")}${value ? ` = ${esc(value.length > 80 ? `${value.slice(0, 79)}…` : value)}` : ""}</div>
    <div class="t-type">${esc(type)}</div>${issue ? `<div class="t-issue">${issue.severity === "error" ? "⚠" : "△"} ${esc(issue.message)}</div>` : ""}`;
  tip.hidden = false;
  const wrap = $("cy").getBoundingClientRect();
  const w = tip.offsetWidth;
  const left = Math.min(x + 14, wrap.width - w - 8);
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, y + 14)}px`;
}

/* ------------------------------------------------------------------ */
/* Table view                                                          */
/* ------------------------------------------------------------------ */

const TABLE_LIMIT = 5000;

function renderTable(): void {
  const wrap = $("table-wrap");
  if (!tree) {
    wrap.innerHTML = "";
    return;
  }
  const q = $<HTMLInputElement>("search").value.trim().toLowerCase();
  const theme = currentTheme();
  const rows: string[] = [];
  let total = 0;
  for (const n of tree.byId.values()) {
    if (n.kind === "root") continue;
    if (highlight.size && !(n.category && highlight.has(n.category))) continue;
    if (q && !matchText(n).includes(q)) continue;
    total++;
    if (rows.length >= TABLE_LIMIT) continue;
    const sw = n.category ? shapeSvg("ellipse", seriesColor(theme, n.category)) : "";
    const status = n.issues.length ? `<span class="err">⚠ ${esc(n.issues[0].message)}</span>` : "";
    const val = n.kind === "leaf" || n.kind === "item" || n.value !== undefined ? formatValue(n.value) : n.children.length ? `${n.children.length} children` : "";
    rows.push(
      `<tr data-id="${esc(n.id)}"><td class="mono">${esc(n.id)}</td><td>${esc(kindLabel(n))}</td><td>${sw} <span class="mono">${esc(n.type ? formatType(n.type) : "")}</span></td><td class="mono">${esc(val.length > 120 ? `${val.slice(0, 119)}…` : val)}</td><td>${status}</td></tr>`,
    );
  }
  wrap.innerHTML = `<table class="nodes"><thead><tr><th>Path</th><th>Kind</th><th>YANG type</th><th>Value</th><th>Validation</th></tr></thead><tbody>${rows.join("")}</tbody></table>${
    total > TABLE_LIMIT ? `<p class="muted" style="padding:8px 10px">Showing ${TABLE_LIMIT} of ${total} rows. Narrow with the search box or the legend.</p>` : ""
  }`;
  markTableSelection();
}

function markTableSelection(): void {
  $("table-wrap").querySelectorAll("tr.sel").forEach((r) => r.classList.remove("sel"));
  if (!selected) return;
  const row = $("table-wrap").querySelector(`tr[data-id="${CSS.escape(selected.id)}"]`);
  row?.classList.add("sel");
}

function setView(v: "graph" | "table"): void {
  view = v;
  $("view-graph").classList.toggle("on", v === "graph");
  $("view-table").classList.toggle("on", v === "table");
  $("view-graph").setAttribute("aria-selected", String(v === "graph"));
  $("view-table").setAttribute("aria-selected", String(v === "table"));
  $("table-wrap").hidden = v !== "table";
  $("legend").hidden = v === "table";
  if (v === "table") renderTable();
  else graph.resize();
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

function matchText(n: TNode): string {
  return `${n.label} ${n.schemaName} ${n.value === undefined ? "" : formatValue(n.value)}`.toLowerCase();
}

function applySearch(jump: boolean): void {
  const q = $<HTMLInputElement>("search").value.trim().toLowerCase();
  if (!q || !tree) {
    matches = [];
    graph.setMatches(null);
    $("search-count").textContent = "";
    if (view === "table") renderTable();
    return;
  }
  matches = [...tree.byId.values()].filter((n) => n.kind !== "root" && matchText(n).includes(q));
  const shown = matches.slice(0, 200);
  graph.setMatches(new Set(shown.map((n) => n.id)));
  $("search-count").textContent = matches.length ? `${Math.min(matchIndex + 1, matches.length)}/${matches.length}` : "no match";
  if (jump && matches.length) {
    matchIndex %= matches.length;
    select(matches[matchIndex], true);
    $("search-count").textContent = `${matchIndex + 1}/${matches.length}`;
  }
  if (view === "table") renderTable();
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

let jsonTimer: number | undefined;
$<HTMLTextAreaElement>("json-text").addEventListener("input", (e) => {
  state.json = (e.target as HTMLTextAreaElement).value;
  clearTimeout(jsonTimer);
  jsonTimer = window.setTimeout(() => run(false), 450);
});
$<HTMLSelectElement>("encoding").addEventListener("change", (e) => {
  state.native = (e.target as HTMLSelectElement).value === "native";
  run(false);
});
$<HTMLInputElement>("in-yang").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  await addFiles(input.files ?? []);
  input.value = "";
});
$<HTMLInputElement>("in-json").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  if (f) {
    state.json = await f.text();
    syncInputs();
    run(true);
  }
  input.value = "";
});
$("module-list").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button[data-i]") as HTMLButtonElement | null;
  if (!b) return;
  state.sources.splice(Number(b.dataset.i), 1);
  run(true);
});
$("btn-clear").addEventListener("click", () => {
  state.sources = [];
  run(true);
});
$("issues").addEventListener("click", (e) => {
  const li = (e.target as HTMLElement).closest("li[data-idx]") as HTMLElement | null;
  if (!li) return;
  const n = nodeForPath(issues[Number(li.dataset.idx)].path);
  if (n) {
    if (view === "table") setView("graph");
    select(n, true);
  }
});
$("details").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("[data-goto]") as HTMLElement | null;
  const n = b && tree?.byId.get(b.dataset.goto!);
  if (n) select(n, view === "graph");
});
$("legend").addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  if (target.closest("#legend-toggle")) {
    legendOpen = !legendOpen;
    renderLegend();
    return;
  }
  const b = target.closest("button[data-cat]") as HTMLElement | null;
  if (!b) return;
  const cat = b.dataset.cat as Category;
  if (highlight.has(cat)) highlight.delete(cat);
  else highlight.add(cat);
  graph.setHighlight(highlight);
  renderLegend();
  if (view === "table") renderTable();
});
$("table-wrap").addEventListener("click", (e) => {
  const tr = (e.target as HTMLElement).closest("tr[data-id]") as HTMLElement | null;
  const n = tr && tree?.byId.get(tr.dataset.id!);
  if (n) select(n, false);
});
$("table-wrap").addEventListener("dblclick", (e) => {
  const tr = (e.target as HTMLElement).closest("tr[data-id]") as HTMLElement | null;
  const n = tr && tree?.byId.get(tr.dataset.id!);
  if (n) {
    setView("graph");
    select(n, true);
  }
});
$("view-graph").addEventListener("click", () => setView("graph"));
$("view-table").addEventListener("click", () => setView("table"));
$<HTMLSelectElement>("layout").addEventListener("change", (e) => graph.setLayout((e.target as HTMLSelectElement).value as LayoutMode));
$<HTMLInputElement>("show-refs").addEventListener("change", (e) => graph.setShowRefs((e.target as HTMLInputElement).checked));
$("btn-expand").addEventListener("click", () => graph.expandAll());
$("btn-collapse").addEventListener("click", () => graph.collapseTo(1));
$("btn-fit").addEventListener("click", () => graph.fit());
$("btn-png").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = graph.png();
  a.download = "graph-map.png";
  a.click();
});
$("btn-sample").addEventListener("click", loadSample);
$("btn-theme").addEventListener("click", () => {
  document.documentElement.dataset.theme = currentTheme() === "dark" ? "light" : "dark";
  onThemeChange();
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", onThemeChange);
function onThemeChange(): void {
  graph.restyle();
  graph.select(selected);
  renderLegend();
  renderDetails();
  if (view === "table") renderTable();
}

const search = $<HTMLInputElement>("search");
search.addEventListener("input", () => {
  matchIndex = 0;
  applySearch(false);
});
search.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (matches.length) matchIndex = (matchIndex + (e.shiftKey ? matches.length - 1 : 1)) % matches.length;
    applySearch(true);
  } else if (e.key === "Escape") {
    search.value = "";
    applySearch(false);
  }
});

// Drag and drop anywhere
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  dragDepth++;
  $("drop").hidden = false;
});
window.addEventListener("dragleave", () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    $("drop").hidden = true;
  }
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  $("drop").hidden = true;
  if (e.dataTransfer?.files.length) void addFiles(e.dataTransfer.files);
});
window.addEventListener("resize", () => graph.resize());

if (restore()) {
  syncInputs();
  run(true);
} else {
  loadSample();
}
