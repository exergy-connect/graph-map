/** Minimal POSIX `node:path` for the browser. The virtual filesystem's cwd is "/". */

function normalizeParts(parts: string[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out;
}

export function resolve(...paths: string[]): string {
  let acc = "";
  for (const p of paths) {
    if (!p) continue;
    acc = p.startsWith("/") ? p : `${acc}/${p}`;
  }
  return "/" + normalizeParts(acc.split("/")).join("/");
}

export function join(...paths: string[]): string {
  const joined = paths.filter(Boolean).join("/");
  const abs = joined.startsWith("/");
  const body = normalizeParts(joined.split("/")).join("/");
  return (abs ? "/" : "") + body || ".";
}

export function dirname(p: string): string {
  const s = p.replace(/\/+$/, "");
  const i = s.lastIndexOf("/");
  if (i < 0) return ".";
  if (i === 0) return "/";
  return s.slice(0, i);
}

export function basename(p: string, ext?: string): string {
  const b = p.replace(/\/+$/, "").split("/").pop() ?? "";
  return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b;
}

export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i) : "";
}

export function isAbsolute(p: string): boolean {
  return p.startsWith("/");
}

export function relative(from: string, to: string): string {
  const f = resolve(from).split("/").filter(Boolean);
  const t = resolve(to).split("/").filter(Boolean);
  let i = 0;
  while (i < f.length && i < t.length && f[i] === t[i]) i++;
  return [...Array(f.length - i).fill(".."), ...t.slice(i)].join("/");
}

export const sep = "/";
export const delimiter = ":";
const path = { resolve, join, dirname, basename, extname, isAbsolute, relative, sep, delimiter };
export const posix = path;
export default path;
