// Rehearse only the fixed local targets below. No operator file or
// environment credentials are accepted by this command.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_readConfig as config } from "wrangler";
import { apps, ownerApps, policyFixtureOptions, recordApps } from "./stack.mjs";
import { workerMaterials } from "./components.mjs";

const args = process.argv.slice(2);
const records = args[0] === "--records";
const owners = args[0] === "--owners";
const privatePolicy = args[0] === "--private-policy";
if (records || owners || privatePolicy) args.shift();
const store = args[0] === "--store" ? args[1] : undefined;
assert(!args.length || (args.length === 2 && store), "Use [--records|--owners|--private-policy] [--store <local v10 cache>]");
const additional = records ? recordApps : [];
const independent = owners ? ownerApps : [];
const runtime = [...apps, ...additional];
const root = fileURLToPath(new URL("../../", import.meta.url));
const compiler = join(root, "integrations/mcp/target/compile.py");
const wrangler = join(dirname(fileURLToPath(import.meta.resolve("wrangler/package.json"))), "bin/wrangler.js");
const vitest = join(dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))), "vitest.mjs");
const temp = mkdtempSync(join(tmpdir(), "admetos-target-check-"));
const clean = {
  PATH: process.env.PATH, HOME: temp, TMPDIR: temp, CI: "1", NO_COLOR: "1",
  DO_NOT_TRACK: "1", WRANGLER_SEND_METRICS: "false", MCPJAM_TELEMETRY_DISABLED: "1",
};
const hash = data => "sha256:" + createHash("sha256").update(data).digest("hex");
function run(cmd, args, cwd, env = {}, output = false, timeout = 180_000) {
  if (args[0] === wrangler) assert.deepEqual(args.slice(1, 3), ["deploy", "--dry-run"]);
  const p = spawnSync(cmd, args, {
    cwd, env: { ...clean, ...env }, stdio: output ? "inherit" : "pipe", encoding: "utf8", timeout,
  });
  if (p.error) throw p.error;
  if (p.status !== 0) {
    // Inputs are synthetic, generated here and never user-supplied.
    if (!output) console.error(p.stdout, p.stderr);
    throw Error("Target rehearsal failed");
  }
  return p.stdout;
}
const compile = (...args) => JSON.parse(run("python3", ["-I", "-B", "-S", compiler, ...args], root));

function syntheticOwners() {
  // Build only the repository fixture, before an owner snapshot even
  // exists. No file under owner-input is ever supplied to a JS runtime.
  const script = join(root, "integrations/mcp/test/owner_runtime.py");
  const load = value => JSON.parse(run("python3", ["-I", "-B", "-S", script, value], root));
  const manifests = load("--registrations");
  for (const app of ownerApps) {
    const cwd = join(temp, "owner-build", app);
    mkdirSync(cwd, { recursive: true });
    const modules = join(cwd, "node_modules");
    mkdirSync(join(modules, "@admetos"), { recursive: true });
    symlinkSync(join(root, "packages/sdk"), join(modules, "@admetos/sdk"), "dir");
    symlinkSync(join(root, "packages/sdk/node_modules/zod"), join(modules, "zod"), "dir");
    copyFileSync(join(root, "e2e/workerd/owner/worker.mjs"), join(cwd, "index.mjs"));
    writeFileSync(join(cwd, "manifest.json"), JSON.stringify(manifests[app]), { flag: "wx" });
    writeFileSync(join(cwd, "wrangler.toml"), [
      'name = "admetos-rehearsal-mcp-' + app + '"', 'main = "index.mjs"', 'compatibility_date = "2026-12-01"',
      'compatibility_flags = ["nodejs_compat","fetch_redirect_error"]', "workers_dev = false",
      "preview_urls = false", "routes = []",
    ].join("\n"), { flag: "wx" });
    const folder = join(temp, "owner-code", app);
    run(process.execPath, [wrangler, "deploy", "--dry-run", "--env", "", "--outdir", folder], cwd);
    assert.deepEqual(readdirSync(folder).filter(file => /\.m?js$/.test(file)), ["index.js"]);
  }
  return load(temp);
}
let reviewed;

function overlay(paused) {
  const record = reviewed ? structuredClone(reviewed) : compile("--template");
  if (records) {
    assert.deepEqual(record.recordServices.workers.map(w => w.app), recordApps);
    for (const worker of record.recordServices.workers) worker.enabled = !paused || worker.app !== recordApps.at(-1);
  } else if (owners) {
    assert.deepEqual(record.ownerServices.workers.map(w => w.app), ownerApps);
    for (const worker of record.ownerServices.workers) worker.enabled = !paused || worker.app !== "projects";
  } else {
    // The rehearsal requires all fixed tickets to be reserved together.
    // Keep the generic deployment template on its safer separate default.
    record.gateway.groupGrants = "private-reads";
    record.origins.mcp += "/tools/mcp";
    record.links.billingClients = ["connections", "drive"];
    record.links.eventPublishers = ["billing", "cards", "connections", "drive", "messaging"];
  }
  if (privatePolicy) {
    // These fixed digests exercise record wiring only. The target stays
    // synthetic even when a real, isolated offline build is requested.
    record.gateway.policyTransport = {
      entrypoint: "McpPolicy",
      releaseId: hash(readFileSync(join(root, "e2e/workerd/private-policy.ts"))),
      conformanceId: hash("local rehearsal only"),
    };
  }
  if (paused) record.suspended = ["drive"];
  const name = paused ? "paused" : "full";
  const path = join(temp, name + ".json");
  const dir = join(temp, name);
  writeFileSync(path, JSON.stringify(record), { flag: "wx", mode: 0o600 });
  const args = ["--input", path];
  if (owners) args.push("--owner-input", join(temp, "owner-input"));
  const plan = compile(...args, "--plan");
  assert.equal(plan.tier, "rehearsal");
  assert.equal(plan.approved, false);
  const extra = additional.length + independent.length - Number((records || owners) && paused);
  assert.equal(plan.activeProducts, (paused ? 7 : 8) + extra);
  assert.equal(plan.activeTools, (paused ? 104 : 125) + extra + Number(owners));
  if (records) assert.equal(plan.suspendedRecords, Number(paused));
  if (owners) assert.equal(plan.suspendedOwners, Number(paused));
  args.push("--expect", plan.id);
  compile(...args, "--render", dir);
  const reproduced = compile(...args, "--check", dir);
  assert.equal(reproduced.reproduced, true);
  const receipt = JSON.parse(readFileSync(join(dir, "target-review.json")));
  const names = [...runtime, "web", "edge"].sort();
  assert.deepEqual(readdirSync(join(dir, "apps")).sort(), [...names, ...independent].sort());
  for (const app of independent) {
    const folder = join(dir, "apps", app);
    assert.deepEqual(readdirSync(folder).sort(), ["admetos.app.json", "owner-binding.json"]);
    const material = JSON.parse(readFileSync(join(folder, "owner-binding.json")));
    assert.equal(material.files["worker.mjs"].id, hash(readFileSync(join(temp, "owner-code", app, "index.js"))));
  }
  // Exercise the actual bundled version of Wrangler's parser, including
  // services outside the eleven Workers started in the local harness.
  for (const app of names) {
    const cfg = config({ config: join(dir, "apps", app, "wrangler.toml") });
    assert.equal(cfg.name, "admetos-rehearsal-" + app);
    assert.equal(cfg.account_id, record.accountId);
    assert.equal(cfg.workers_dev, false);
    assert.equal(cfg.preview_urls, false);
    for (const key of plan.externalBindings[app] || []) assert(!Object.hasOwn(cfg.vars, key));
    if (record.links.billingClients.includes(app)) assert.equal(cfg.vars.BILLING_URL, record.origins.billing);
    if (record.links.eventPublishers.includes(app)) assert.equal(cfg.vars.EVENTS_URL, record.origins.events);
    if (apps.includes(app)) assert.equal(cfg.d1_databases[0].database_id, record.databaseIds[app]);
    if (additional.includes(app)) {
      const worker = record.recordServices.workers.find(w => w.app === app);
      assert.equal(cfg.d1_databases[0].database_id, worker.databaseId);
      assert.equal(cfg.vars.PUBLIC_URL, worker.origin);
      assert.deepEqual(cfg.routes, []);
    }
    if (app === "collab") assert.equal(cfg.services.find(s => s.binding === "DRIVE").service, "admetos-rehearsal-drive");
    if (app === "mcp") {
      assert.equal(cfg.vars.PUBLIC_ORIGIN, record.origins.mcp);
      assert.equal(cfg.vars.MCP_GROUP_GRANTS, "private-reads");
      if (privatePolicy) {
        assert.equal(cfg.vars.MCP_POLICY_TRANSPORT, "service");
        assert.equal(cfg.vars.POLICY_URL, "https://policy.admetos.invalid");
        const ports = cfg.services.filter(row => row.binding === "MCP_POLICY");
        assert.equal(ports.length, 1);
        assert.equal(ports[0].service, "admetos-rehearsal-policy");
        assert.equal(ports[0].entrypoint, "McpPolicy");
      }
      if (records) for (const { app, enabled } of record.recordServices.workers) {
        assert.equal(cfg.services.some(s => s.service === record.namespace + "-" + app), enabled);
      }
      if (owners) for (const { app, enabled } of record.ownerServices.workers) {
        assert.equal(cfg.services.some(s => s.service === record.namespace + "-mcp-" + app), enabled);
      }
      assert.equal(cfg.services.some(s => s.binding === "MCP_PRODUCT_DRIVE"), !paused);
    }
  }
  return { dir, id: plan.id, outputs: receipt.outputs };
}

function copyWorktree(dir) {
  // Add trusted source after verification. No .env, dev vars, local D1,
  // remote control files, Vite plugins or user-supplied code are copied.
  copyFileSync(join(root, "tsconfig.base.json"), join(dir, "tsconfig.base.json"));
  for (const app of apps) {
    const from = join(root, "apps", app);
    const to = join(dir, "apps", app);
    for (const file of ["src", "package.json", "tsconfig.json", "migrations", "public"]) {
      if (existsSync(join(from, file))) cpSync(join(from, file), join(to, file), { recursive: true, errorOnExist: true, force: false });
    }
    symlinkSync(join(from, "node_modules"), join(to, "node_modules"), "dir");
  }
  cpSync(join(root, "packages/collab/migrations"), join(dir, "packages/collab/migrations"), { recursive: true });
  if (records) symlinkSync(join(root, "packages/sdk"), join(dir, "packages/sdk"), "dir");
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
}

try {
  if (owners) reviewed = syntheticOwners();
  if (records) reviewed = JSON.parse(run("python3", ["-I", "-B", "-S",
    join(root, "integrations/mcp/test/target_records.py")], root));
  const active = overlay(false), suspended = overlay(true);
  const diff = JSON.parse(run("python3", ["-I", "-B", "-S", join(dirname(compiler), "compare.py"),
    "--mode", "rollout", "--before", active.dir, "--before-id", active.id,
    "--after", suspended.dir, "--after-id", suspended.id], root));
  assert(diff.ok && diff.manualReviewRequired && !diff.approved && diff.sameAccount && diff.sameSource);
  assert.equal(diff.removedOrPaused, records || owners ? 2 : 1);
  assert.equal(diff.newlyEnabled, 0);
  assert.equal(diff.changed.workerBindings, 1);
  assert.equal(diff.changed.productAuthority, 0);
  // Only service binding/config changed. Both scenarios run the same
  // dry-run Worker bytes against fresh, disjoint local databases.
  assert.deepEqual(Object.keys(active.outputs).filter(p => active.outputs[p] !== suspended.outputs[p]), ["apps/mcp/wrangler.toml"]);
  const bundles = join(temp, "bundles");
  let measured;
  if (store) {
    measured = JSON.parse(run("python3", ["-I", "-B", "-S", join(root, "integrations/mcp/test/target_bundle.py"),
      temp, store, active.id], root, {}, false, 960_000));
    assert.equal(measured.targetId, active.id);
    assert.equal(measured.products.length, 8 + additional.length + independent.length);
    assert.equal(measured.tier, "rehearsal");
    writeFileSync(join(temp, "subject.json"), JSON.stringify(measured), { flag: "wx", mode: 0o600 });
  } else mkdirSync(bundles);
  if (privatePolicy) run(process.execPath, [wrangler, ...policyFixtureOptions(bundles)], join(root, "e2e"));
  copyWorktree(active.dir);
  copyWorktree(suspended.dir);
  const output = {};
  for (const app of independent) {
    const folder = join(bundles, app);
    mkdirSync(folder);
    copyFileSync(join(temp, "owner-code", app, "index.js"), join(folder, "index.js"));
    output[app] = hash(readFileSync(join(folder, "index.js")));
  }
  for (const app of runtime) {
    const cwd = join(active.dir, "apps", app);
    const folder = join(bundles, app);
    if (!measured) run(process.execPath, [wrangler, "deploy", "--dry-run", "--env", "", "--outdir", folder], cwd);
    const js = readdirSync(folder).filter(s => s.endsWith(".js"));
    assert.equal(js.length, 1);
    output[app] = hash(readFileSync(join(folder, js[0])));
  }
  function verifyInventory() {
    if (!measured) return;
    const inventory = readFileSync(join(temp, "inventory.json"), "utf8");
    const result = workerMaterials({
      platform: join(temp, "workspace"), bundles, apps: [...runtime, "edge", "web"], targetId: active.id,
      compiler: JSON.parse(readFileSync(join(temp, "workspace/e2e/node_modules/wrangler/package.json"))).version,
    });
    if (privatePolicy) {
      const bom = JSON.parse(inventory);
      assert.deepEqual(bom.services.map(s => s["bom-ref"]), ["service:policy"]);
      assert(bom.dependencies.find(d => d.ref === "worker:mcp").dependsOn.includes("service:policy"));
    }
    assert.equal(result.id, measured.buildId);
    assert(result.json === inventory);
    assert.equal(result.workers, 13 + additional.length);
  }
  verifyInventory();
  run(process.execPath, [vitest, "run", "test/mcp-target-workers.test.ts",
    ...(measured ? ["test/mcp-target-evidence.test.ts"] : []), "--reporter=verbose", "--silent=false"], join(root, "e2e"),
    { MCP_TARGET_REHEARSAL: temp, ...(privatePolicy ? { MCP_LOCAL_POLICY: "direct" } : {}), ...(records ? { MCP_TARGET_RECORDS: "1" } : {}),
      ...(owners ? { MCP_TARGET_OWNERS: "1" } : {}), ...(measured ? { MCP_TARGET_MATERIALS: "1" } : {}) }, true);
  verifyInventory();
  for (const { dir, outputs } of [active, suspended]) {
    for (const [path, expected] of Object.entries(outputs)) assert.equal(hash(readFileSync(join(dir, path))), expected);
  }
  console.log("MCP_TARGETS", JSON.stringify({
    configurations: 13 + additional.length, workers: runtime.length + independent.length,
    ...(privatePolicy ? { privatePolicyFixture: true } : {}),
    ...(owners ? { independent: independent.length } : {}), full: active.id, paused: suspended.id,
    bundles: hash(JSON.stringify(output)), measured: measured?.buildId, approved: false, deployed: false,
  }));
} finally {
  rmSync(temp, { force: true, recursive: true });
}
