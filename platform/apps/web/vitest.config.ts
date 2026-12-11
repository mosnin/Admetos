import { defineConfig } from "vitest/config";

// Screens are rendered to strings with react-dom/server; no DOM emulation is needed or installed. The Worker's
// routes run against a stand-in for the Workers runtime module (test/support/cloudflare-workers.ts).
export default defineConfig({
  test: { include: ["test/**/*.test.{ts,tsx}"], environment: "node", testTimeout: 20_000 },
  esbuild: { jsx: "automatic" },
  resolve: { alias: { "cloudflare:workers": new URL("./test/support/cloudflare-workers.ts", import.meta.url).pathname } },
});
