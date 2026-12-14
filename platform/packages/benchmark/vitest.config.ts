import { defineConfig } from "vitest/config";

// The browser tests (the mutation suite) start a Chromium and run each fixture several times; they are skipped
// where Playwright or a browser is missing, and say so.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], environment: "node", testTimeout: 30_000, hookTimeout: 600_000 } });
