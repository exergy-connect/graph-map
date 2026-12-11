/** Cytoscape rendering of an InstanceTree: layout, collapse, highlight, focus. */
import cytoscape, { type Core, type ElementDefinition, type NodeSingular } from "cytoscape";
import type { InstanceTree, TNode } from "./tree";
import type { Category } from "./yang";
import { SHAPE, chrome, currentTheme, seriesColor } from "./palette";

export type LayoutMode = "tree" | "radial" | "force";

export interface GraphCallbacks {
  onSelect(node: TNode | null): void;
  onHover(node: TNode | null, x: number, y: number): void;
}

/** Above this many visible nodes the initial view collapses deeper levels. */
const AUTO_COLLAPSE_LIMIT = 1200;
const ROW = 24;
const CHAR_W = 6.4;
const LABEL_CAP = 240;

export class GraphView {
  private cy: Core;
  private tree: InstanceTree | null = null;
  private collapsed = new Set<string>();
  private cyIds = new Map<TNode, string>();
  private nodesByCy = new Map<string, TNode>();
  layout: LayoutMode = "tree";
  showRefs = true;
  private highlight: Set<Category> | null = null;
  private matches: Set<string> | null = null;

  constructor(
    private container: HTMLElement,
    private cb: GraphCallbacks,
  ) {
    this.cy = cytoscape({
      container,
      minZoom: 0.05,
      maxZoom: 4,
      boxSelectionEnabled: false,
      textureOnViewport: true,
      hideEdgesOnViewport: false,
    });
    this.cy.on("tap", "node", (e) => this.cb.onSelect(this.nodesByCy.get(e.target.id()) ?? null));
    this.cy.on("tap", (e) => {
      if (e.target === this.cy) this.cb.onSelect(null);
    });
    this.cy.on("dbltap", "node", (e) => {
      const n = this.nodesByCy.get(e.target.id());
      if (n && n.children.length) this.toggle(n);
    });
    this.cy.on("mouseover", "node", (e) => {
      const n = this.nodesByCy.get(e.target.id());
      const p = (e.target as NodeSingular).renderedPosition();
      this.cb.onHover(n ?? null, p.x, p.y);
      container.style.cursor = "pointer";
    });
    this.cy.on("mouseout", "node", () => {
      this.cb.onHover(null, 0, 0);
      container.style.cursor = "";
    });
    this.cy.on("viewport", () => this.cb.onHover(null, 0, 0));
    this.restyle();
  }

  setTree(tree: InstanceTree, keepCollapse = false): void {
    const previous = this.tree;
    this.tree = tree;
    if (!keepCollapse || !previous) this.autoCollapse();
    else for (const id of [...this.collapsed]) if (!tree.byId.has(id)) this.collapsed.delete(id);
    this.render(true);
  }

  private autoCollapse(): void {
    this.collapsed.clear();
    if (!this.tree) return;
    const byDepth: number[] = [];
    for (const n of this.tree.byId.values()) byDepth[n.depth] = (byDepth[n.depth] ?? 0) + 1;
    let total = 0;
    let depth = 0;
    for (; depth < byDepth.length; depth++) {
      if (total + byDepth[depth] > AUTO_COLLAPSE_LIMIT) break;
      total += byDepth[depth];
    }
    if (depth >= byDepth.length) return;
    // keep `depth - 1` levels open; collapse nodes at that level that have children
    for (const n of this.tree.byId.values()) if (n.depth === Math.max(depth - 1, 1) && n.children.length) this.collapsed.add(n.id);
  }

  /** Visible nodes in display (pre-)order. */
  private visible(): TNode[] {
    const out: TNode[] = [];
    const visit = (n: TNode) => {
      out.push(n);
      if (!this.collapsed.has(n.id)) n.children.forEach(visit);
    };
    if (this.tree) visit(this.tree.root);
    return out;
  }

  private labelFor(n: TNode): string {
    const icon = n.issues.some((i) => i.severity === "error") ? "⚠ " : n.issues.length ? "△ " : "";
    const badge = this.collapsed.has(n.id) && n.children.length ? `  ⊕ ${n.size}` : "";
    return `${icon}${n.label}${badge}`;
  }

  private positions(nodes: TNode[]): Map<TNode, { x: number; y: number }> {
    const pos = new Map<TNode, { x: number; y: number }>();
    if (this.layout === "force") return pos;
    const shown = new Set(nodes);
    const kids = (n: TNode) => (this.collapsed.has(n.id) ? [] : n.children.filter((c) => shown.has(c)));

    // column x from the widest label per depth (tree) / ring radius per depth (radial)
    const width: number[] = [];
    for (const n of nodes) width[n.depth] = Math.max(width[n.depth] ?? 0, Math.min(this.labelFor(n).length * CHAR_W, LABEL_CAP));
    const colX: number[] = [0];
    for (let d = 1; d < width.length; d++) colX[d] = colX[d - 1] + width[d - 1] + 56;

    let row = 0;
    const leafIndex = new Map<TNode, number>();
    const place = (n: TNode): number => {
      const ks = kids(n);
      let y: number;
      if (!ks.length) {
        y = row++;
        leafIndex.set(n, y);
      } else {
        const ys = ks.map(place);
        y = (ys[0] + ys[ys.length - 1]) / 2;
      }
      pos.set(n, { x: colX[n.depth], y: y * ROW });
      return y;
    };
    if (this.tree) place(this.tree.root);

    if (this.layout === "radial") {
      const rings: number[] = [0];
      for (let d = 1; d < width.length; d++) rings[d] = rings[d - 1] + Math.max(120, (width[d - 1] ?? 0) * 0.6 + 60);
      const total = Math.max(row, 1);
      // keep leaves at least ~22px apart on the outer rings
      const scale = Math.max(1, (total * 22) / (2 * Math.PI * (rings[rings.length - 1] || 1)));
      for (const [n, p] of pos) {
        const angle = (p.y / ROW / total) * 2 * Math.PI - Math.PI / 2;
        const r = rings[n.depth] * scale;
        pos.set(n, { x: r * Math.cos(angle), y: r * Math.sin(angle) });
      }
    }
    return pos;
  }

  render(fit = false, anchor?: TNode): void {
    if (!this.tree) return;
    const nodes = this.visible();
    const shown = new Set(nodes);
    const pos = this.positions(nodes);
    const anchorBefore = anchor ? this.cy.getElementById(this.cyIds.get(anchor) ?? "").renderedPosition() : undefined;

    this.cyIds.clear();
    this.nodesByCy.clear();
    nodes.forEach((n, i) => {
      const id = `n${i}`;
      this.cyIds.set(n, id);
      this.nodesByCy.set(id, n);
    });

    const theme = currentTheme();
    const els: ElementDefinition[] = [];
    for (const n of nodes) {
      const classes: string[] = [n.kind];
      if (n.issues.some((i) => i.severity === "error")) classes.push("error");
      else if (n.issues.length) classes.push("warning");
      if (this.collapsed.has(n.id) && n.children.length) classes.push("collapsed");
      if (n.category && n.kind !== "anydata") classes.push("typed");
      els.push({
        group: "nodes",
        data: {
          id: this.cyIds.get(n)!,
          label: this.labelFor(n),
          color: n.category ? seriesColor(theme, n.category) : chrome(theme).structure,
          shape: SHAPE[n.kind],
        },
        position: pos.get(n),
        classes: classes.join(" "),
      });
      if (n.parent && shown.has(n.parent)) {
        els.push({ group: "edges", data: { id: `e${this.cyIds.get(n)}`, source: this.cyIds.get(n.parent)!, target: this.cyIds.get(n)! }, classes: "tree" });
      }
    }
    if (this.showRefs) {
      this.tree.refs.forEach((r, i) => {
        if (shown.has(r.from) && shown.has(r.to)) {
          els.push({ group: "edges", data: { id: `r${i}`, source: this.cyIds.get(r.from)!, target: this.cyIds.get(r.to)! }, classes: "ref" });
        }
      });
    }

    this.cy.batch(() => {
      this.cy.elements().remove();
      this.cy.add(els);
    });
    this.applyEdgeCurve();
    if (this.layout === "force") {
      this.cy.layout({ name: "cose", animate: false, nodeRepulsion: () => 9000, idealEdgeLength: () => 60, randomize: true, fit: false } as cytoscape.LayoutOptions).run();
      if (fit) this.initialView();
    } else if (fit) {
      this.initialView();
    }
    if (anchor && anchorBefore && !fit) {
      const now = this.cy.getElementById(this.cyIds.get(anchor) ?? "");
      if (now.nonempty()) {
        const p = now.renderedPosition();
        this.cy.panBy({ x: anchorBefore.x - p.x, y: anchorBefore.y - p.y });
      }
    }
    this.applyDim();
  }

  private applyEdgeCurve(): void {
    this.cy.edges(".tree").style(
      this.layout === "tree"
        ? { "curve-style": "taxi", "taxi-direction": "horizontal", "taxi-turn": 28 }
        : { "curve-style": "straight" },
    );
  }

  restyle(): void {
    const theme = currentTheme();
    const c = chrome(theme);
    this.container.style.background = c.surface;
    this.cy.style([
      {
        selector: "node",
        style: {
          width: 13,
          height: 13,
          shape: "data(shape)" as never,
          "background-color": "data(color)",
          "border-width": 2,
          "border-color": c.surface,
          label: "data(label)",
          color: c.ink,
          "font-family": 'system-ui, -apple-system, "Segoe UI", sans-serif',
          "font-size": 11,
          "text-valign": "center",
          "text-halign": "right",
          "text-margin-x": 5,
          "min-zoomed-font-size": 5,
          "text-background-color": c.surface,
          "text-background-opacity": 0.75,
          "text-background-padding": "1px",
        },
      },
      { selector: "node.root", style: { width: 18, height: 18 } },
      { selector: "node.container, node.list, node.entry", style: { width: 17, height: 13, "font-weight": 600 } },
      { selector: "node.entry", style: { "font-weight": 500 } },
      { selector: "node.leaf-list", style: { width: 17, height: 13 } },
      { selector: "node.anydata", style: { width: 16, height: 16 } },
      {
        selector: "node.unknown",
        style: { "background-color": c.surface, "border-color": c.ink2, "border-width": 1.5, "border-style": "dashed", color: c.ink2 },
      },
      { selector: "node.collapsed", style: { "border-color": c.ink, "border-width": 2 } },
      { selector: "node.warning", style: { "border-color": c.warning, "border-width": 3 } },
      { selector: "node.error", style: { "border-color": c.critical, "border-width": 3, color: c.ink } },
      {
        selector: "node:selected",
        style: { "underlay-color": c.ink, "underlay-padding": 5, "underlay-opacity": 0.18, "underlay-shape": "ellipse" } as never,
      },
      { selector: "node.match", style: { "underlay-color": c.warning, "underlay-padding": 6, "underlay-opacity": 0.55 } as never },
      { selector: "edge.tree", style: { width: 1, "line-color": c.axis, "curve-style": "taxi" } },
      {
        selector: "edge.ref",
        style: {
          width: 1.5,
          "line-color": seriesColor(theme, "reference"),
          "line-style": "dashed",
          "line-dash-pattern": [5, 3],
          "curve-style": "unbundled-bezier",
          "control-point-distances": [60] as never,
          "control-point-weights": [0.5] as never,
          "target-arrow-shape": "triangle",
          "target-arrow-color": seriesColor(theme, "reference"),
          "arrow-scale": 0.8,
          opacity: 0.85,
        },
      },
      { selector: ".dim", style: { opacity: 0.12 } },
    ]);
    if (this.tree) this.render(false);
  }

  setLayout(mode: LayoutMode): void {
    this.layout = mode;
    this.render(true);
  }

  setShowRefs(on: boolean): void {
    this.showRefs = on;
    this.render(false);
  }

  toggle(n: TNode): void {
    if (this.collapsed.has(n.id)) this.collapsed.delete(n.id);
    else this.collapsed.add(n.id);
    this.render(this.layout === "force", n);
  }

  expandAll(): void {
    this.collapsed.clear();
    this.render(true);
  }

  collapseTo(depth: number): void {
    if (!this.tree) return;
    this.collapsed.clear();
    for (const n of this.tree.byId.values()) if (n.depth === depth && n.children.length) this.collapsed.add(n.id);
    this.render(true);
  }

  /** Dim everything outside the given categories (null clears). */
  setHighlight(cats: Set<Category> | null): void {
    this.highlight = cats && cats.size ? cats : null;
    this.applyDim();
  }

  setMatches(ids: Set<string> | null): void {
    this.matches = ids;
    if (ids && this.tree) {
      let changed = false;
      for (const id of ids) {
        for (let p = this.tree.byId.get(id)?.parent; p; p = p.parent) {
          if (this.collapsed.delete(p.id)) changed = true;
        }
      }
      if (changed) this.render(false);
    }
    this.applyDim();
  }

  private applyDim(): void {
    this.cy.batch(() => {
      this.cy.elements().removeClass("dim match");
      if (this.matches) {
        for (const id of this.matches) {
          const n = this.tree?.byId.get(id);
          const cyId = n && this.cyIds.get(n);
          if (cyId) this.cy.getElementById(cyId).addClass("match");
        }
      }
      if (!this.highlight) return;
      this.cy.nodes().forEach((el) => {
        const n = this.nodesByCy.get(el.id());
        if (!n?.category || !this.highlight!.has(n.category)) el.addClass("dim");
      });
      this.cy.edges(".tree").addClass("dim");
    });
  }

  /** Make a node visible, select it and bring it into view. */
  focus(n: TNode): void {
    let changed = false;
    for (let p = n.parent; p; p = p.parent) if (this.collapsed.delete(p.id)) changed = true;
    if (changed) this.render(false);
    const el = this.cy.getElementById(this.cyIds.get(n) ?? "");
    if (el.empty()) return;
    this.cy.$(":selected").unselect();
    el.select();
    const zoom = Math.max(this.cy.zoom(), 0.9);
    this.cy.animate({ center: { eles: el }, zoom }, { duration: 250 });
  }

  select(n: TNode | null): void {
    this.cy.$(":selected").unselect();
    if (!n) return;
    const el = this.cy.getElementById(this.cyIds.get(n) ?? "");
    if (el.nonempty()) el.select();
  }

  fit(): void {
    this.cy.fit(undefined, 40);
  }

  /** Fit, but never so far out that labels vanish; then anchor on the root. */
  private initialView(): void {
    this.cy.fit(undefined, 40);
    const READABLE = 0.8;
    if (this.cy.zoom() >= READABLE || !this.tree) return;
    const root = this.cy.getElementById(this.cyIds.get(this.tree.root) ?? "");
    if (root.empty()) return;
    this.cy.zoom(READABLE);
    const p = root.position();
    const w = this.cy.width();
    const h = this.cy.height();
    if (this.layout === "tree") this.cy.pan({ x: 60 - p.x * READABLE, y: h / 2 - p.y * READABLE });
    else this.cy.pan({ x: w / 2 - p.x * READABLE, y: h / 2 - p.y * READABLE });
  }

  resize(): void {
    this.cy.resize();
  }

  png(): string {
    return this.cy.png({ full: true, scale: 2, bg: chrome(currentTheme()).surface });
  }
}
