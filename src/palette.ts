/**
 * Colors by role. Leaf categories take the eight categorical slots in their
 * fixed, CVD-validated order (dataviz reference palette); structure is neutral
 * and told apart by shape; validation state uses the reserved status colors and
 * always comes with an icon.
 */
import type { Category } from "./yang";
import type { Kind } from "./tree";

export type Theme = "light" | "dark";

export const CATEGORIES: { id: Category; label: string; types: string }[] = [
  { id: "string", label: "string", types: "string" },
  { id: "integer", label: "integer", types: "int8 … uint64" },
  { id: "decimal", label: "decimal64", types: "decimal64" },
  { id: "boolean", label: "boolean", types: "boolean" },
  { id: "enumeration", label: "enumeration", types: "enumeration, bits" },
  { id: "identityref", label: "identityref", types: "identityref" },
  { id: "reference", label: "reference", types: "leafref, instance-identifier" },
  { id: "union", label: "union", types: "union" },
  { id: "other", label: "other", types: "empty, binary, anydata" },
];

const SERIES: Record<Theme, Record<Category, string>> = {
  light: {
    string: "#257de0",
    integer: "#f47230",
    decimal: "#00b894",
    boolean: "#f2a600",
    enumeration: "#ee7fac",
    identityref: "#008a17",
    reference: "#6a4ce2",
    union: "#ec4647",
    other: "#a3a3a3",
  },
  dark: {
    string: "#338ced",
    integer: "#e76624",
    decimal: "#00a888",
    boolean: "#d28e05",
    enumeration: "#e24d8b",
    identityref: "#0aac23",
    reference: "#9887ef",
    union: "#eb6263",
    other: "#6f6f6f",
  },
};

export const STRUCTURE: { kind: Kind; label: string; shape: string; note: string }[] = [
  { kind: "root", label: "document", shape: "diamond", note: "instance root" },
  { kind: "container", label: "container", shape: "round-rectangle", note: "" },
  { kind: "list", label: "list", shape: "rhomboid", note: "" },
  { kind: "entry", label: "list entry", shape: "hexagon", note: "labelled by key" },
  { kind: "leaf-list", label: "leaf-list", shape: "tag", note: "colored by item type" },
  { kind: "leaf", label: "leaf / item", shape: "ellipse", note: "colored by type" },
  { kind: "unknown", label: "not in schema", shape: "ellipse", note: "hollow, dashed" },
];

export const SHAPE: Record<Kind, string> = {
  root: "diamond",
  container: "round-rectangle",
  list: "rhomboid",
  entry: "hexagon",
  "leaf-list": "tag",
  leaf: "ellipse",
  item: "ellipse",
  anydata: "star",
  unknown: "ellipse",
};

export interface Chrome {
  surface: string;
  plane: string;
  ink: string;
  ink2: string;
  grid: string;
  axis: string;
  structure: string;
  critical: string;
  warning: string;
}

const CHROME: Record<Theme, Chrome> = {
  light: {
    surface: "#ffffff",
    plane: "#f9f9f9",
    ink: "#191919",
    ink2: "#666666",
    grid: "#e7e7e7",
    axis: "#c2c2c2",
    structure: "#4d4d4d",
    critical: "#dc3c3d",
    warning: "#fbb315",
  },
  dark: {
    surface: "#191919",
    plane: "#0b0b0b",
    ink: "#efefef",
    ink2: "#9c9c9c",
    grid: "#303030",
    axis: "#474747",
    structure: "#bdbdbd",
    critical: "#dc3c3d",
    warning: "#fbb315",
  },
};

export function seriesColor(theme: Theme, c: Category): string {
  return SERIES[theme][c];
}

export function chrome(theme: Theme): Chrome {
  return CHROME[theme];
}

export function currentTheme(): Theme {
  const forced = document.documentElement.dataset.theme;
  if (forced === "light" || forced === "dark") return forced;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
