import { defineConfig } from "vitest/config";

// node:sqlite migrations and the conformance suite's key generation take a while on a loaded machine.
export default defineConfig({ test: { testTimeout: 30_000 } });
