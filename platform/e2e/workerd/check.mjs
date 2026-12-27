// Use the same compiler and runtime as the Worker packages. All generated
// bundles live under a disposable directory, never in an app or deployment.
import { mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { apps } from "./stack.mjs";

const mode = process.argv[2];
if (process.argv.length > 3 || (mode !== undefined && mode !== "--load" && mode !== "--capacity" && mode !== "--keys" && mode !== "--public")) {
  throw Error("Use --load, --keys, --public or --capacity for an optional local workload");
}
const root = fileURLToPath(new URL("../", import.meta.url));
const bundles = mkdtempSync(join(tmpdir(), "admetos-local-workers-"));
const env = { ...process.env, CI: "1", DO_NOT_TRACK: "1", MCPJAM_TELEMETRY_DISABLED: "1", WRANGLER_SEND_METRICS: "false" };
function run(cwd, entry, args, flags = {}) {
  const command = spawnSync(process.execPath, [entry, ...args], {
    cwd, env: { ...env, ...flags }, stdio: "inherit",
  });
  if (command.error) throw command.error;
  if (command.status !== 0) throw new Error("Local rehearsal failed in " + cwd);
}

try {
  const wrangler = join(dirname(fileURLToPath(import.meta.resolve("wrangler/package.json"))), "bin/wrangler.js");
  for (const app of apps) {
    console.log("Bundling", app);
    run(join(root, "../apps", app), wrangler, ["deploy", "--dry-run", "--env", "", "--outdir", join(bundles, app)]);
  }
  const vitest = join(dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))), "vitest.mjs");
  const files = ["test/mcp-workers.test.ts"];
  if (mode === "--keys") files.push("test/mcp-key-load.test.ts");
  else if (mode === "--public") files.push("test/mcp-public-load.test.ts");
  else if (mode) files.push("test/mcp-load.test.ts");
  run(root, vitest, ["run", ...files, "--no-file-parallelism", "--reporter=verbose", "--silent=false"], {
    MCP_LOCAL_BUNDLES: bundles, MCP_LOCAL_LOAD_PLAN: mode === "--capacity" ? "steps" : "layout",
  });
} finally {
  rmSync(bundles, { recursive: true, force: true });
}
