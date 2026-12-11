/** Minimal `node:url` for the browser. */
export function fileURLToPath(url: string | URL): string {
  const s = String(url);
  return s.startsWith("file://") ? decodeURIComponent(s.slice("file://".length)) : s;
}

export function pathToFileURL(path: string): URL {
  return new URL(`file://${path.startsWith("/") ? "" : "/"}${path}`);
}

const URLImpl = globalThis.URL;
export { URLImpl as URL };
export default { fileURLToPath, pathToFileURL, URL: URLImpl };
