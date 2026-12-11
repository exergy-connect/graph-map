/**
 * In-memory `node:fs` for the browser. xYang resolves YANG `import` / `include`
 * statements through existsSync / readFileSync / readdirSync; serving those from
 * this map lets multi-module models parse without a real filesystem.
 */
import { resolve } from "./path";

const files = new Map<string, string>();

function enoent(path: string): Error {
  return Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: "ENOENT" });
}

export function vfsReset(): void {
  files.clear();
}

export function vfsWrite(path: string, content: string): void {
  files.set(resolve(path), content);
}

export function existsSync(path: string): boolean {
  const p = resolve(String(path));
  if (files.has(p)) return true;
  const dir = p === "/" ? "/" : `${p}/`;
  for (const k of files.keys()) if (k.startsWith(dir)) return true;
  return false;
}

export function readFileSync(path: string): string {
  const content = files.get(resolve(String(path)));
  if (content === undefined) throw enoent(String(path));
  return content;
}

export function readdirSync(path: string): string[] {
  const p = resolve(String(path));
  const dir = p === "/" ? "/" : `${p}/`;
  const names = new Set<string>();
  for (const k of files.keys()) {
    if (k.startsWith(dir)) names.add(k.slice(dir.length).split("/")[0]);
  }
  if (names.size === 0 && !files.has(p)) throw enoent(p);
  return [...names].sort();
}

export default { existsSync, readFileSync, readdirSync };
