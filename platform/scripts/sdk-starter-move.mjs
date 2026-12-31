// Run either the archived kit or its replacement in a fresh, offline Linux directory.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const source = resolve(process.argv[2]), control = process.argv[3] === "--control";
const scratch = mkdtempSync(join(tmpdir(), "admetos starter "));
const kit = join(scratch, "First location"), other = join(scratch, "A separate checkout");
const node = process.execPath;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const read = (base, file) => readFileSync(join(base, file));
const json = (base, file) => JSON.parse(read(base, file));
function files(base, skipBuild = false) {
  const rows = [];
  function visit(dir) {
    for (const f of readdirSync(join(base, dir), {withFileTypes: true})) {
      const name = dir ? dir + "/" + f.name : f.name;
      if (skipBuild && ["node_modules", "dist", ".admetos"].includes(name)) continue;
      if (f.isDirectory()) visit(name);
      else {
        assert(f.isFile());
        const body = read(base, name);
        rows.push({path: name, bytes: body.length, sha256: digest(body)});
      }
    }
  }
  visit("");
  return rows.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
let n = 0;
function run(cwd, [binary, ...args], expectFailure = false) {
  const cache = join(scratch, "empty " + ++n);
  assert(!existsSync(cache));
  const result = spawnSync(binary, args, {
    cwd, timeout: 180_000, encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: scratch, LANG: "C.UTF-8", CI: "true",
      npm_config_cache: cache, npm_config_audit: "false", npm_config_fund: "false",
      npm_config_offline: "true", npm_config_update_notifier: "false" },
  });
  if (result.error) throw result.error;
  const detail = [result.stdout, result.stderr].join("\n").trim();
  if (expectFailure) {
    assert.notEqual(result.status, 0, detail);
    return detail;
  }
  assert.equal(result.status, 0, detail);
  return result.stdout;
}
const install = method => ["npm", method, "--offline", "--ignore-scripts", "--no-audit", "--no-fund"];
const smoke = (base, template) => {
  const text = run(base, ["npm", "test"]);
  assert(text.includes(template === "read" ? "A person and an enrolled agent" : "One saved note, one receipt"));
  const output = read(base, "dist/admetos-app.json");
  return { manifest: digest(output), contract: digest(read(base, ".admetos/contract.v1.json")),
    tools: JSON.parse(output).mcp.tools.map(item => item.name) };
};

function exercise(template) {
  const app = template === "read" ? "weather-status" : "team-log";
  const destination = template === "read" ? "Weather board" : "Work journal";
  const origin = "https://" + app + ".example.org:8443";
  const project = join(kit, destination);
  const args = [destination, "--template", template, "--id", app, "--origin", origin];
  let plan;
  if (control) {
    const binary = join(kit, "job-desk/node_modules/@admetos/conformance/dist/create.js");
    run(kit, [node, binary, ...args, "--packs", "packs"]);
  } else {
    const creator = [node, join(kit, "create.mjs"), ...args, "--json"];
    plan = JSON.parse(run(kit, [...creator, "--dry-run"]));
    assert(!existsSync(project));
    assert.equal(plan.projectVersion, 1);
    assert.equal(plan.kind, "planned");
    assert.equal(plan.appId, app);
    assert.equal(plan.origin, origin);
    assert.equal(plan.template, template);
    assert.equal(plan.mode, "portable");
    assert.deepEqual(plan.next, [install("ci"), ["npm", "test"]]);
    // A different absolute source and destination give the same plan.
    const again = JSON.parse(run(other, [node, join(source, "create.mjs"), ...args, "--json", "--dry-run"]));
    assert.deepEqual(again, plan);
    assert(!existsSync(join(other, destination)));
    const created = JSON.parse(run(kit, [...creator, "--expect", plan.digest]));
    assert.deepEqual(created, { ...plan, kind: "created" });
  }
  const entries = files(project);
  if (plan) {
    assert.deepEqual(plan.files, entries);
    const inputs = ["admetos.project.v1", ...entries.map(f => [f.path, f.sha256])];
    assert.equal(plan.digest, "sha256:" + digest(JSON.stringify(inputs)));
  }
  run(project, install(control ? "install" : "ci"));
  const initial = smoke(project, template);
  const moved = join(other, destination);
  mkdirSync(moved);
  for (const { path } of files(project, true)) {
    cpSync(join(project, path), join(moved, path));
  }
  if (plan) {
    assert.deepEqual(files(moved), entries);
    assert(!existsSync(join(other, "packs")));
  }
  const lock = json(moved, "package-lock.json");
  assert.equal(lock.name, app);
  const dependencies = Object.values(lock.packages).filter(item => item.resolved);
  assert.equal(dependencies.length, 6);
  assert(dependencies.every(item => item.resolved.startsWith(control ? "file:../packs/" : "file:vendor/") &&
    item.integrity.startsWith("sha512-")));
  const beforeMove = { template, app, generated: entries.length, bytes: entries.reduce((n,f)=>n+f.bytes,0),
    original: initial, dependencies: dependencies.length };
  if (control) {
    const failure = run(moved, install("ci"), true);
    assert.match(failure, /ENOENT/);
    assert.match(failure, /packs/);
    return { ...beforeMove, moved: "missing relative packages" };
  }
  run(moved, install("ci"));
  const restored = smoke(moved, template);
  assert.deepEqual(restored, initial);
  if (template === "notes" && existsSync(join(moved, "webhook-demo.mjs"))) {
    const messages = run(moved, [node, "webhook-demo.mjs"]);
    assert(messages.includes("The first signed event arrived before the reply."));
    assert(messages.includes("The subscription is retired."));
    beforeMove.webhook = "activated and retired";
  }
  const installed = join(moved, "node_modules/@admetos/conformance/dist/create.js");
  const viaPackage = JSON.parse(run(other, [node, installed, "another", ...args.slice(1),
    "--packs", join(kit, "packs"), "--portable", "--dry-run", "--json"]));
  assert.deepEqual(viaPackage, plan);
  assert(!existsSync(join(other, "another")));
  assert.deepEqual(files(moved, true), entries);
  return { ...beforeMove, moved: "identical", restored, plan: plan.digest,
    vendorBytes: entries.filter(file => file.path.startsWith("vendor/")).reduce((n,f)=>n+f.bytes,0) };
}

try {
  // Copy only distributed sources. Personal projects and local builds stay put.
  const inventory = read(source, "SHA256SUMS").toString("utf8");
  const published = inventory.trimEnd().split("\n").map(line => {
    assert.match(line, /^[0-9a-f]{64}  [A-Za-z0-9@_+.-]+(?:\/[A-Za-z0-9@_+.-]+)*$/);
    const path = line.slice(66);
    assert(path.split("/").every(part => part !== "." && part !== ".."));
    return path;
  });
  for (const path of ["SHA256SUMS", ...published]) {
    const entry = join(source, path);
    assert(lstatSync(entry).isFile());
    cpSync(entry, join(kit, path));
  }
  mkdirSync(other);
  run(kit, [node, "verify.mjs"]);
  const sample = join(kit, "job-desk");
  assert(!existsSync(join(sample, "node_modules")));
  assert.equal(existsSync(join(kit, "create.mjs")), !control);
  if (control) run(sample, install("ci"));
  const rows = ["read", "notes"].map(exercise);
  run(kit, [node, "verify.mjs"]);
  assert.equal(existsSync(join(sample, "node_modules")), control);
  console.log(JSON.stringify({ experiment: 1, node: process.version, platform: process.platform,
    installedSample: control, rows }, null, 2));
} finally {
  rmSync(scratch, {force: true, recursive: true});
}
