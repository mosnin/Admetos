// Run the installed CLI. No registry, HTTP server or workspace imports are needed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
  const origin = "https://status.example.org:8443";
  for (const [directory, template, slug] of [
    ["Two Characters", "read", "a1"],
    ["Long Name", "read", "a".repeat(38) + "-2"],
    ["Notebook", "notes", "team-log"],
  ]) {
    const result = create([directory, "--template", template, "--id", slug, "--origin", origin, "--packs", packs]);
    assert.equal(result.status, 0, result.stderr);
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
    assert.equal(readdirSync(join(cwd, directory, "src")).includes("mailbox.ts"), template === "notes");
    assert.deepEqual(readdirSync(join(cwd, directory)).sort(), [
      ".gitignore", "README.md", "manifest.mjs", "package.json", "src", "tsconfig.json",
      ...(template === "notes" ? ["agent-demo.mjs", "dev.mjs", "graph-demo.mjs", "inbox-demo.mjs", "owners.mjs", "ranges.mjs",
        "web-demo.mjs", "worker-demo.mjs"] : []),
    ].sort());
    assert.equal(create([directory, "--id", slug]).status, 1);
    assert.equal(read("src/contract.ts"), contract);
  }
  console.log("Checked three custom starter applications and ten invalid choices");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
