import { defineConfig } from "vitest/config";

// Screens are rendered to strings with react-dom/server; no DOM emulation is needed or installed.
export default defineConfig({ test: { include: ["test/**/*.test.{ts,tsx}"], environment: "node", testTimeout: 20_000 }, esbuild: { jsx: "automatic" } });
