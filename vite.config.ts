import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// xYang's ESM build resolves YANG imports via node:fs. In the browser we swap in
// an in-memory filesystem so multi-module models (import/include) still parse.
export default defineConfig({
  base: "./",
  resolve: {
    alias: {
      "node:fs": here("./src/shims/fs.ts"),
      "node:path": here("./src/shims/path.ts"),
      "node:url": here("./src/shims/url.ts"),
      "xyang-shared": here("./node_modules/@exergy-connect/xyang/dist/shared"),
    },
  },
  optimizeDeps: { exclude: ["@exergy-connect/xyang"] },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
  test: {
    environment: "node",
    server: { deps: { inline: ["@exergy-connect/xyang"] } },
  },
});
