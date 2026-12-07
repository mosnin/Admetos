import { defineConfig } from "vitest/config";

// Real password hashing and many requests per test: 5s is too tight on a loaded machine or a shared CI runner.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], environment: "node", testTimeout: 20_000 } });
