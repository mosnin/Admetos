import { defineConfig } from "vitest/config";
import { tuningStandIn } from "./vite.config";

// Screens are rendered to strings with react-dom/server; no DOM emulation is needed or installed. The Worker's
// routes run against a stand-in for the Workers runtime module (test/support/cloudflare-workers.ts).
export default defineConfig({
  // Screens render with production's tuned values: lib/tuning resolves to its stand-in, as in a build.
  plugins: [tuningStandIn()],
  test: { include: ["test/**/*.test.{ts,tsx}"], environment: "node", testTimeout: 20_000 },
  esbuild: { jsx: "automatic" },
  resolve: { alias: { "cloudflare:workers": new URL("./test/support/cloudflare-workers.ts", import.meta.url).pathname } },
});
