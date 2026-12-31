// Use the same compiler and runtime as the Worker packages. All generated
// bundles live under a disposable directory, never in an app or deployment.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { apps, policyFixtureOptions } from "./stack.mjs";
import { workerMaterials, confirmMaterials } from "./components.mjs";

const { values, tokens } = parseArgs({ tokens: true, options: {
  reuse: { type: "boolean" }, directory: { type: "boolean" }, menus: { type: "boolean" }, bursts: { type: "boolean" }, plans: { type: "boolean" }, budgets: { type: "boolean" }, grants: { type: "boolean" }, waves: { type: "boolean" },
  resolution: { type: "boolean" }, groups: { type: "boolean" }, load: { type: "boolean" }, capacity: { type: "boolean" }, keys: { type: "boolean" }, public: { type: "boolean" },
  "private-policy": { type: "boolean" }, sbom: { type: "string" }, "expect-sbom": { type: "string" },
} });
const selected = ["reuse", "directory", "menus", "bursts", "plans", "budgets", "grants", "waves", "resolution", "groups", "load", "capacity", "keys", "public"].filter(name => values[name]);
const mode = selected.length ? "--" + selected[0] : undefined;
const expected = values["expect-sbom"];
const privatePolicy = values["private-policy"] === true;
const measureRelease = !mode && !privatePolicy;
if (selected.length > 1 || tokens.length !== Object.keys(values).length || (mode && tokens.length > (privatePolicy ? 2 : 1)) ||
    (privatePolicy && (values.sbom !== undefined || expected !== undefined || mode && !["--load", "--capacity"].includes(mode))) ||
    (expected !== undefined && !/^sha256:[a-f0-9]{64}$/.test(expected)) || values.sbom === "") {
  throw Error("Choose --sbom <new file> and/or --expect-sbom sha256:<hex>, or one local workload (--private-policy accepts --load or --capacity)");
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
  const manifest = fileURLToPath(import.meta.resolve("wrangler/package.json"));
  const wrangler = join(dirname(manifest), "bin/wrangler.js");
  const measure = () => workerMaterials({
    platform: join(root, ".."), bundles, apps, compiler: JSON.parse(readFileSync(manifest, "utf8")).version,
  });
  for (const app of apps) {
    console.log("Bundling", app);
    const flags = !measureRelease ? [] : ["--metafile", join(bundles, app + ".json")];
    run(join(root, "../apps", app), wrangler, ["deploy", "--dry-run", "--env", "", "--outdir", join(bundles, app), ...flags]);
  }
  if (privatePolicy) {
    console.log("Bundling disposable policy fixture");
    run(root, wrangler, policyFixtureOptions(bundles));
  }
  const before = measureRelease ? measure() : undefined;
  const vitest = join(dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))), "vitest.mjs");
  const files = ["test/mcp-workers.test.ts"];
  if (mode === "--keys") files.push("test/mcp-key-load.test.ts");
  else if (mode === "--public") files.push("test/mcp-public-load.test.ts");
  else if (mode === "--grants") files.push("test/mcp-grants-load.test.ts");
  else if (mode === "--reuse") files.push("test/mcp-metadata-load.test.ts");
  else if (mode === "--directory") files.push("test/mcp-directory-load.test.ts");
  else if (mode === "--menus") files.push("test/mcp-menu-workers.test.ts");
  else if (mode === "--bursts") files.push("test/mcp-burst-load.test.ts");
  else if (mode === "--plans") files.push("test/mcp-plan-load.test.ts");
  else if (mode === "--budgets") files.push("test/mcp-budget-load.test.ts");
  else if (mode === "--resolution") files.push("test/mcp-resolution-load.test.ts");
  else if (mode === "--groups") files.push("test/mcp-group-load.test.ts");
  else if (mode === "--waves") files.push("test/mcp-wave-load.test.ts");
  else if (mode) files.push("test/mcp-load.test.ts");
  else if (!privatePolicy) files.push("test/mcp-ticket-workers.test.ts");
  const check = (tests, fixture = "") => run(root, vitest, [
    "run", ...tests, "--no-file-parallelism", "--reporter=verbose", "--silent=false",
  ], { MCP_LOCAL_BUNDLES: bundles, MCP_LOCAL_LOAD_PLAN: mode === "--capacity" ? "steps" : "layout", MCP_LOCAL_POLICY: fixture });
  if (privatePolicy) {
    check(files.slice(0, 1), "controlled");
    if (mode) check(files.slice(1), "direct");
  } else check(files);
  if (before) {
    confirmMaterials(before, measure(), { expected, out: values.sbom });
    console.log("MCP_WORKER_SBOM", JSON.stringify({ id: before.id, workers: before.workers, libraries: before.libraries }));
  }
} finally {
  rmSync(bundles, { recursive: true, force: true });
}
