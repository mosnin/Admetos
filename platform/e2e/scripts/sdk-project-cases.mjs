// Run the installed CLI. No registry, HTTP server or workspace imports are needed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const sha = (input) => createHash("sha256").update(input).digest("hex");
function checkPlan(plan, template) {
  const shared = [".gitignore", "README.md", "manifest.mjs", "package.json", "tsconfig.json",
    "src/contract.ts", "src/server.ts", "src/smoke.ts"];
  const notes = ["agent-demo.mjs", "dev.mjs", "graph-demo.mjs", "inbox-demo.mjs", "owners.mjs",
    "ranges.mjs", "web-demo.mjs", "webhook-demo.mjs", "worker-demo.mjs",
    "src/agent.ts", "src/checks.ts", "src/client.ts", "src/graph.ts", "src/local-web.ts", "src/local.ts",
    "src/mailbox.ts", "src/owner.ts", "src/web.ts", "src/worker.ts"];
  const expected = template === "notes" ? shared.concat(notes) : shared;
  assert.deepEqual(plan.files.map(f => f.path), expected.sort());
  const frame = ["admetos.project.v1", ...plan.files.map(f => [f.path, f.sha256])];
  assert.equal(plan.digest, "sha256:" + sha(JSON.stringify(frame)));
}

const binary = resolve(process.argv[2]);
const packs = resolve(process.argv[3]);
const cwd = mkdtempSync(join(tmpdir(), "admetos-create-"));
const create = args => {
  const child = spawnSync(process.execPath, [binary, ...args], { encoding: "utf8", cwd });
  if (child.error) throw child.error;
  return child;
};
try {
  for (const args of [
    ["--template", "other"], ["--template"], ["--template", "read", "--id", "r"],
    ["--template", "read", "--id", "r".repeat(41)], ["--id", "accounts"], ["--id", "pending-"],
    ["--origin", "http://status.example.org"], ["--origin", "https://status.example.org/jobs"],
    ["--template", "read", "--origin", "https://status.example.org/?id=1"],
    ["--packs", join(cwd, "missing")],
  ]) {
    assert.equal(create(["pending", ...args]).status, 1, args.join(" "));
    assert.deepEqual(readdirSync(cwd), []);
  }
  const result = (args, status = 0) => {
    const output = create(["--json", ...args]);
    assert.equal(output.stderr, "");
    assert.equal(output.status, status);
    const frame = JSON.parse(output.stdout);
    assert.equal(frame.projectVersion, 1);
    assert(!output.stdout.includes(cwd));
    return frame;
  };
  const registry = result(["pending", "--dry-run"]);
  assert.equal(registry.kind, "planned");
  assert.equal(registry.mode, "registry");
  assert.deepEqual(registry.next, [["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund"], ["npm", "test"]]);
  checkPlan(registry, "notes");
  assert.equal(result(["pending", "--portable"], 1).code, "arguments");
  assert.equal(result(["pending", "--id", "accounts"], 1).code, "invalid_id");
  assert.equal(result(["pending", "--origin", "https://test.invalid/notes/.."], 1).code, "invalid_origin");
  assert.equal(result(["pending", "--template", "read", "--expect", registry.digest], 1).code, "changed");
  assert.equal(result(["--version"]).sdkVersion, registry.sdkVersion);
  assert.deepEqual(readdirSync(cwd), []);
  const origin = "https://status.example.org:8443";
  for (const [directory, template, slug] of [
    ["Two Characters", "read", "a1"],
    ["Long Name", "read", "a".repeat(38) + "-2"],
    ["Notebook", "notes", "team-log"],
  ]) {
    const options = [directory, "--template", template, "--id", slug, "--origin", origin, "--packs", packs];
    const plan = result([...options, "--dry-run"]);
    assert.equal(plan.kind, "planned");
    checkPlan(plan, template);
    assert.equal(plan.appId, slug);
    assert.equal(plan.mode, readdirSync(packs).includes("vendor") ? "offline" : "local");
    assert.deepEqual(result([...options, "--expect", plan.digest]), { ...plan, kind:"created" });
    const source = plan.files.map(f => f.path).filter(f => f.startsWith("src/"));
    assert.deepEqual(readdirSync(join(cwd, directory, "src")).sort().map(f => "src/" + f), source);
    for (const f of plan.files) {
      const bytes = readFileSync(join(cwd, directory, f.path));
      assert.equal(bytes.length, f.bytes, f.path);
      assert.equal(sha(bytes), f.sha256, f.path);
    }
    const read = file => readFileSync(join(cwd, directory, file), "utf8");
    const contract = read("src/contract.ts");
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.name, slug);
    assert.equal(pkg.private, true);
    assert(contract.includes(JSON.stringify(slug)) && contract.includes(origin));
    assert(!contract.includes(".example.com"));
    assert(!read("README.md").includes(template === "read" ? "Job Desk" : "Field Notes"));
    assert.equal("dev" in pkg.scripts, template === "notes");
    assert.equal("demo:inbox" in pkg.scripts, template === "notes");
    assert.equal("demo:webhook" in pkg.scripts, template === "notes");
    assert.equal(readdirSync(join(cwd, directory, "src")).includes("mailbox.ts"), template === "notes");
    assert.deepEqual(readdirSync(join(cwd, directory)).sort(), [
      ".gitignore", "README.md", "manifest.mjs", "package.json", "src", "tsconfig.json",
      ...(template === "notes" ? ["agent-demo.mjs", "dev.mjs", "graph-demo.mjs", "inbox-demo.mjs", "owners.mjs", "ranges.mjs",
        "web-demo.mjs", "webhook-demo.mjs", "worker-demo.mjs"] : []),
    ].sort());
    assert.equal(create([directory, "--id", slug]).status, 1);
    assert.equal(read("src/contract.ts"), contract);
  }
  console.log("Checked registry and tarball plans, three reviewed projects and invalid choices");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
