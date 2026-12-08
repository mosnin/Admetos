import { defineConfig } from "vitest/config";

// node:sqlite migrations and 8 MiB parts take a while on a loaded machine.
export default defineConfig({ test: { testTimeout: 30_000 } });
