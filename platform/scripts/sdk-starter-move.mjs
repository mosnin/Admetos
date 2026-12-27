// Run either the archived kit or its replacement in a fresh, offline Linux directory.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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
  const binary = join(kit, "job-desk/node_modules/@admetos/conformance/dist/create.js");
  run(kit, [node, binary, ...args, "--packs", "packs"]);
  const entries = files(project);
  run(project, install(control ? "install" : "ci"));
  const initial = smoke(project, template);
  const moved = join(other, destination);
  mkdirSync(moved);
  for (const { path } of files(project, true)) {
    cpSync(join(project, path), join(moved, path));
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
  return { ...beforeMove, moved: "identical" };
}

try {
  cpSync(source, kit, {recursive: true});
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
