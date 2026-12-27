#!/usr/bin/env node
// Workspace packages export TypeScript with .js specifiers. Resolve the
// trusted entry from here, independent of the caller's working directory.
// Published packages have a separate, precompiled bin in publishConfig.
process.env.TSX_DISABLE_CACHE = "1";
const { tsImport } = await import("tsx/esm/api");
await tsImport("./src/cli.ts", { parentURL: import.meta.url, tsconfig: false });
