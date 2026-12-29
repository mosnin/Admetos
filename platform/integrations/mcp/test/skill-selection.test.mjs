import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { skillPlan } from "../skill-selection.mjs";
import { readSkillBytes } from "../skill-source.mjs";
import { products, version } from "../render.mjs";

const base = fileURLToPath(new URL("../", import.meta.url));
const hash = input => "sha256:" + createHash("sha256").update(input).digest("hex");
const agent = "admetos-agent-reads", practice = "admetos-practice", ticket = "admetos-ticket-reads";
const shared = ["setup", "discover", "context", "operate", "change", "recover", "workflows"].map(n => "admetos-" + n);
const engineering = ["admetos-mcp-release", "admetos-onboard"];
const app = id => "admetos-app-" + id;
const format = "admetos.skill-selection/v1";

test("reproduces every reviewed selection from source files, independent of requested product order", async () => {
  const sources = new Map();
  for (const [group, names] of [
    ["skills", shared], ["engineering", engineering], ["products", products.map(app)],
    ["agents", [agent]], ["practice", [practice]], ["agents", [ticket]],
  ]) {
    for (const name of names) {
      const path = join(base, group, group === "practice" ? "" : name, "SKILL.md");
      const bytes = readFileSync(path);
      sources.set(name, { name, size: bytes.length, digest: hash(bytes) });
    }
  }
  const ids = new Set();
  const sizes = {};
  async function verify(set, selected, product) {
    const entries = selected.slice().sort().map(name => sources.get(name));
    for (const exact of [false, true]) {
      const expected = [format, version, set, exact, entries.map(row => [row.name, row.size, row.digest])];
      const id = hash(JSON.stringify(expected));
      const { record, files } = await skillPlan({ set, exact, product });
      assert.deepEqual(record, { format, version, set, exact, entries, id });
      assert.equal(files.size, entries.length);
      for (const [name, { bytes }] of files) assert.equal(hash(bytes), sources.get(name).digest);
      assert(!ids.has(id));
      ids.add(id);
      sizes[entries.length] = (sizes[entries.length] ?? 0) + 1;
    }
  }
  await verify("agents", shared);
  await verify("engineering", engineering);
  await verify("governed", [agent]);
  await verify("practice", [practice]);
  await verify("ticketed", [ticket]);
  // Enumerate all current subsets. Bound future CI work as additional
  // product guides arrive and still check each guide and the full set.
  const width = Math.min(products.length, 8);
  const groups = [];
  for (let mask = 1; mask < 2 ** width; mask++) {
    groups.push(products.slice(0, width).filter((_, i) => mask & 2 ** i).reverse());
  }
  if (width < products.length) {
    for (const name of products.slice(width)) groups.push([name]);
    groups.push(products.slice().reverse());
  }
  for (const product of groups) {
    await verify("products", product.map(app), product);
    await verify("all", [...shared, ...engineering, ...product.map(app)], product);
  }
  assert.equal(ids.size, 10 + 4 * groups.length);
  if (process.env.MCP_EVIDENCE) console.log("MCP_SKILL_SELECTIONS " + JSON.stringify({
    format, version, entries: [...sources.values()], products, sizes, count: ids.size, digest: hash(JSON.stringify([...ids])),
  }));
});

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "admetos-selection-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = (...args) => spawnSync(process.execPath, [join(base, "install-skills.mjs"), ...args], { encoding: "utf8" });
  const directory = join(root, "skills");
  return { root, cli, directory };
}

test("installs just the governed or offline role and pins both content and directory policy", t => {
  const { root, directory, cli } = fixture(t);
  for (const [set, name, source] of [
    ["ticketed", ticket, join(base, "agents", ticket)],
    ["governed", agent, join(base, "agents", agent)], ["practice", practice, join(base, "practice")],
  ]) {
    const args = ["--set", set, "--exact"];
    const result = cli(...args, "--plan");
    assert.equal(result.status, 0, result.stderr);
    const { id, entries } = JSON.parse(result.stdout);
    assert.deepEqual(entries.map(row => row.name), [name]);
    assert(!result.stdout.includes(root));
    assert(!result.stdout.includes("description"));
    const dir = join(directory, set);
    const target = ["--out", dir, "--expect", id];
    for (const bad of [
      ["--set", set, ...target],
      [...args, ...target, "--product", "drive"],
      ["--set", "all", "--exact", ...target],
      [...args, ...target, "--expect", id],
      [...args, ...target, "--check"],
      [...args, ...target, "--plan"],
      [...args, "--out", dir, "--expect", "sha256:" + "0".repeat(64)],
    ]) assert.equal(cli(...bad).status, 1);
    assert(!existsSync(dir));
    const installed = cli(...args, ...target);
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(cli(...args, ...target, "--check").status, 0);
    assert.equal(cli(...args, ...target).stdout.trim(), "Verified 1 skill. Added 0.");
    assert.deepEqual(readdirSync(dir), [name]);
    assert.deepEqual(readFileSync(join(dir, name, "SKILL.md")), readFileSync(join(source, "SKILL.md")));
    for (const extra of [join(dir, ".extra"), join(dir, name, "extra.md")]) {
      writeFileSync(extra, "local");
      assert.equal(cli(...args, ...target, "--check").status, 1);
      assert.equal(cli(...args, ...target).status, 1);
      assert.equal(readFileSync(extra, "utf8"), "local");
      rmSync(extra);
    }
    const path = join(dir, name, "SKILL.md");
    writeFileSync(path, "edited");
    assert.equal(cli(...args, ...target, "--check").status, 1);
    assert.equal(cli(...args, ...target).status, 1);
    assert.equal(readFileSync(path, "utf8"), "edited");
  }
});

test("requires the same approved product subset and rejects extra files before adding any skills", t => {
  const { directory, cli } = fixture(t);
  const plan = ["--set", "products", "--exact"];
  const pair = ["--product", "drive", "--product", "candor"];
  const result = cli(...plan, ...pair, "--plan");
  assert.equal(result.status, 0);
  const { id } = JSON.parse(result.stdout);
  const dest = ["--out", directory, "--expect", id];
  for (const change of [[], pair.slice(0, 2), [...pair, "--product", "billing"], [...pair, "--set", "all"]]) {
    assert.equal(cli(...plan, ...dest, ...change).status, 1);
    assert.equal(existsSync(directory), false);
  }
  mkdirSync(directory, { mode: 0o700 });
  writeFileSync(join(directory, "private.txt"), "leave alone");
  assert.equal(cli(...plan, ...pair, ...dest).status, 1);
  assert.deepEqual(readdirSync(directory), ["private.txt"]);
  rmSync(join(directory, "private.txt"));
  const approved = cli(...plan, ...pair.slice(2), ...pair.slice(0, 2), ...dest);
  assert.equal(approved.status, 0, approved.stderr);
  assert.equal(cli(...plan, ...pair, ...dest, "--check").status, 0);
  assert.deepEqual(readdirSync(directory).sort(), [app("candor"), app("drive")]);
});

test("bounds file reads and checks links and write permissions in exact mode", async t => {
  const { root, directory, cli } = fixture(t);
  const large = join(root, "large");
  writeFileSync(large, Buffer.alloc(16385));
  await assert.rejects(readSkillBytes(large));
  await assert.rejects(readSkillBytes(root));
  if (process.platform === "win32") return;
  const args = ["--set", "governed", "--exact", "--out", directory];
  assert.equal(cli(...args).status, 0);
  const path = join(directory, agent, "SKILL.md");
  const recheck = () => cli(...args, "--check").status;
  for (const file of [directory, join(directory, agent), path]) {
    chmodSync(file, file === path ? 0o620 : 0o720);
    assert.equal(recheck(), 1);
    chmodSync(file, file === path ? 0o600 : 0o700);
    assert.equal(recheck(), 0);
  }
  const alternate = join(root, "alias");
  linkSync(path, alternate);
  assert.equal(recheck(), 1);
  rmSync(alternate);
  assert.equal(recheck(), 0);
  symlinkSync(directory, alternate);
  assert.equal(cli("--set", "practice", "--exact", "--out", join(alternate, "nested")).status, 1);
  assert(!existsSync(join(directory, "nested")));
  assert.equal(recheck(), 0);
});

test("checks all combinations of stale review, unexpected files, changed content and missing skills", t => {
  const { directory, cli } = fixture(t);
  const args = ["--set", "engineering", "--exact"];
  const { id } = JSON.parse(cli(...args, "--plan").stdout);
  const accepted = [];
  for (let mask = 0; mask < 32; mask++) {
    const dir = join(directory, String(mask));
    const one = join(dir, engineering[0]);
    const two = join(dir, engineering[1]);
    mkdirSync(one, { recursive: true, mode: 0o700 });
    if (mask & 2) writeFileSync(join(dir, "extra"), "unexpected");
    if (mask & 4) writeFileSync(join(one, "extra"), "unexpected");
    const original = name => readFileSync(join(base, "engineering", name, "SKILL.md"));
    writeFileSync(join(one, "SKILL.md"), mask & 8 ? "changed" : original(engineering[0]), { mode: 0o600 });
    if (!(mask & 16)) {
      mkdirSync(two, { mode: 0o700 });
      writeFileSync(join(two, "SKILL.md"), original(engineering[1]), { mode: 0o600 });
    }
    const result = cli(...args, "--check", "--out", dir, "--expect", mask & 1 ? "sha256:" + "0".repeat(64) : id);
    assert.equal(result.status, mask ? 1 : 0);
    if (!result.status) accepted.push(mask);
    if (mask & 16) assert(!existsSync(two));
  }
  if (process.env.MCP_EVIDENCE) console.log("MCP_SKILL_INSTALL_GATES " + JSON.stringify({ masks: 32, accepted }));
});
