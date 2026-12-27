import { defineConfig } from "vitest/config";

// Several suites start independent identity providers and product databases.
// Bound worker contention so protocol deadlines still measure application work.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], environment: "node", maxWorkers: 2 } });
