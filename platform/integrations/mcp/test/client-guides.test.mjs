import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { link, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyGuideSet } from "../private-guides.mjs";
import { example } from "./client-guide-fixture.mjs";
import { build, render, version } from "../build.mjs";
import { collect, readClientGuides } from "../client-guides.mjs";

const tools = fileURLToPath(new URL("../", import.meta.url));
const site = { base: "https://gateway.example/tools", issuer: "https://accounts.example", workspace: "lakes", surface: "core" };
const sum = data => "sha256:" + createHash("sha256").update(data).digest("hex");
const body = data => JSON.stringify(data) + "\n";
const profiles = ["portable", "chatgpt", "claude", "cursor", "grok-cli", "grok-build", "gemini"];
const run = (tool, ...args) => spawnSync(tool.endsWith("py") ? "python3" : process.execPath,
  [...(tool.endsWith("py") ? ["-B"] : []), join(tools, tool), ...args], { encoding: "utf8", timeout: 30_000 });
const flags = options => Object.entries(options).flatMap(([key, value]) => ["--" + key, value]);
const directory = async t => {
  const path = await mkdtemp(join(tmpdir(), "private-client-"));
  t.after(() => rm(path, { force: true, recursive: true }));
  return path;
};

async function publish(source, app, data = body(example(app))) {
  await writeFile(join(source, app + ".guide.json"), data);
  return app + "=" + sum(data);
}

test("selects a reproducible private subset and verifies all seven plugin ZIPs and the full kit", async t => {
  const source = await directory(t);
  const guide = [await publish(source, "tasks"), await publish(source, "notes")];
  await publish(source, "hidden");
  const a = await collect({ ...site, source, guide });
  const b = await collect({ ...site, source, guide: [...guide].reverse() });
  assert.deepEqual(a, b);
  const path = join(source, "selected.json");
  const args = [...flags(site), "--source", source, ...guide.flatMap(p => ["--guide", p]), "--out", path];
  const cli = run("client-guides.mjs", ...args);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).expected, a.expected);
  assert.deepEqual(await readFile(path), a.bytes);
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o077, 0);
  assert.equal(run("client-guides.mjs", ...args).status, 1);
  const user = { ...site, product: "drive", guides: path, "expect-guides": a.expected };
  const out = join(source, "private"), zip = join(source, "zips");
  const built = run("build.mjs", ...flags(user), "--out", out);
  assert.equal(built.status, 0, built.stderr);
  const reference = await render({ ...site, product: ["drive"] });
  for (const path of ["http/guides.json", "http/workflows.json", "http/mcp.json", "chatgpt/mcp.json",
    "stdio/bridge.mjs", "xai/tool.mjs", "portable/plugin.json"]) {
    assert.equal(await readFile(join(out, path), "utf8"), reference.get(path));
  }
  const inventory = JSON.parse(await readFile(join(out, "inventory.json")));
  assert.equal(inventory.privateGuides, a.expected);
  assert.deepEqual(inventory.skills.slice(-3), ["admetos-app-drive", "admetos-app-notes", "admetos-app-tasks"]);
  assert(!JSON.stringify(inventory).includes("hidden"));
  const index = JSON.parse(await readFile(join(out, "http/private-guides.json")));
  assert.deepEqual(index.skills.map(s => s.app), ["notes", "tasks"]);
  assert.equal(index.expected, a.expected);
  assert.equal(index.server, site.base + "/lakes");
  for (const dir of [...profiles, "http"]) {
    for (const entry of index.skills) {
      const text = await readFile(join(out, dir, entry.file), "utf8");
      assert.equal(text, example(entry.app).text);
      assert.equal(sum(text), entry.digest);
    }
  }
  assert.equal(run("pack.py", out, zip, "--kit").status, 0);
  for (const client of [...profiles, "kit"]) {
    const file = join(zip, "admetos-" + client + "-" + version + ".zip");
    const result = run("verify.py", file, "--client", client, ...flags(user));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).sha256, createHash("sha256").update(await readFile(file)).digest("hex"));
    if (client === "portable") {
      assert.equal(run("verify.py", file, "--client", client, ...flags(site), "--product", "drive").status, 1);
      assert.equal(run("verify.py", file, "--client", client, ...flags({ ...user, workspace: "other" })).status, 2);
      for (const duplicate of ["--workspace", "--guides", "--expect-guides"]) {
        assert.equal(run("verify.py", file, "--client", client, duplicate, "wrong", ...flags(user)).status, 2);
        assert.equal(run("build.mjs", "--out", out + "-dup", duplicate, "wrong", ...flags(user)).status, 1);
      }
    }
  }
});

test("pins every file before parsing and keeps the guide set bound to the exact target", async t => {
  const source = await directory(t);
  const item = await publish(source, "notes");
  const approved = await collect({ ...site, source, guide: [item] });
  const guides = join(source, "set.json");
  const options = { ...site, guides, "expect-guides": approved.expected };
  await writeFile(guides, approved.bytes);
  const out = join(source, "invalid-output");
  for (const patch of [
    { issuer: "https://issuer.example" }, { base: "https://gateway.example" }, { workspace: "elsewhere" }, { surface: "all" },
    { guides: undefined }, { "expect-guides": undefined }, { "expect-guides": sum("wrong") },
  ]) {
    await assert.rejects(build({ ...options, ...patch, out }), /private guide files/);
    await assert.rejects(stat(out), { code: "ENOENT" });
  }
  for (const entries of [[], [item, item], [item.replace("notes", "other")], ["notes=" + sum("other")],
    ["notes=123"], [item + "=again"], ["n=" + sum("bad")], ["../notes=" + sum("bad")]]) {
    await assert.rejects(collect({ ...site, source, guide: entries }), /private guide files/);
  }
  const changed = JSON.parse(approved.bytes);
  changed.files[0].text += "Wrong revision.\n";
  for (const data of [
    body(changed), Buffer.from([255, 0]), Buffer.alloc(512 * 1024 + 1),
    body({ ...JSON.parse(approved.bytes), extra: true }), approved.bytes.toString().replace("{", '{"format":false,'),
    body({ ...JSON.parse(approved.bytes), files: [] }),
    body({ ...JSON.parse(approved.bytes), files: Array(2).fill(JSON.parse(approved.bytes).files[0]) }),
  ]) {
    await writeFile(guides, data);
    await assert.rejects(readClientGuides({ ...options, "expect-guides": sum(data) }), /private guide files/);
  }
  const from = join(source, "notes.guide.json");
  const other = join(source, "copy");
  await link(from, other);
  await assert.rejects(collect({ ...site, source, guide:[item] }));
  await unlink(other);
  await symlink(from, other);
  await assert.rejects(readClientGuides({ ...options, guides: other, "expect-guides": sum(body(example("notes"))) }));
  await unlink(other);
  await unlink(from);
  await writeFile(other, body(example("notes")));
  await symlink(other, from);
  await assert.rejects(collect({ ...site, source, guide:[item] }));
});

test("rejects non-canonical releases, shadowing, edited evidence and any failed member of a bounded set", async t => {
  const source = await directory(t);
  const data = body(example("notes"));
  const good = await publish(source, "first");
  const stale = [];
  for (const change of [
    f => { f.text = f.text.trimEnd(); }, f => { f.record.callsChecked = true; }, f => { f.record.approved = true; },
    f => { f.record.guide.reviewId = sum("bad"); }, f => { f.record.registeredBinding = sum("prior"); },
    f => { f.record.listingDigest = sum("prior"); }, f => { f.record.pairs = 5; },
    f => { f.record.probes = 0; }, f => { f.record.guide.size += 1; }, f => { f.record.guide.mode = "other"; },
    f => { f.record.tools = 3; }, f => { f.record.guide.extra = "extra"; }, f => { f.record.discoveryDigest = "missing"; },
    f => { f.source = "secret"; }, f => { f.format = "unknown"; },
  ]) {
    const saved = JSON.parse(data);
    change(saved);
    stale.push(body(saved));
  }
  for (const raw of [data + "\n", data.replace("{", '{"record":null,'), "invalid", Buffer.alloc(41 * 1024), ...stale]) {
    const item = await publish(source, "notes", raw);
    await assert.rejects(collect({ ...site, source, guide: [good, item] }), /private guide files/);
  }
  for (const app of ["drive", "admetos", "x--y", "Reserved", "test_0", "x".repeat(41)]) {
    const item = await publish(source, app);
    await assert.rejects(collect({ ...site, source, guide: [item] }));
  }
  const items = await Promise.all(Array.from({length:13}, (_, i) => publish(source, "team" + i)));
  assert.equal((await collect({ ...site, source, guide: items.slice(1) })).apps, 12);
  await assert.rejects(collect({ ...site, source, guide: items }));
});
test("verifies every nonempty 12-product subset and every combination of six independent mismatches", async () => {
  const { workspace, base, issuer, surface } = site;
  const address = { url:base + "/" + workspace, workspace, issuer, surface };
  const available = Array.from({length:12}, (_, i) => {
    const { record, text } = example("team" + String(i).padStart(2, "0"));
    return { record, text };
  });
  const encode = files => Buffer.from(body({ format:"admetos.client-guides/v1", address, files }));
  const trace = createHash("sha256");
  const counts = new Array(13).fill(0);
  for (let mask = 1; mask < (1 << available.length); mask++) {
    const inputs = available.filter((_, i) => mask & (1 << i));
    const bytes = encode(inputs);
    const expected = sum(bytes);
    const result = await verifyGuideSet(site, { bytes, expected });
    assert.deepEqual(result.address, address);
    assert.deepEqual(result.files, inputs);
    counts[result.files.length]++;
    trace.update(result.expected + "\n");
  }

  const bytes = encode(available);
  const expected = sum(bytes);
  const accepted = [];
  for (let mask = 0; mask < 64; mask++) {
    const options = { workspace:mask & 1 ? "other" : workspace, issuer:mask & 2 ? "https://other.example" : issuer,
      base:mask & 4 ? "https://mcp.example" : base, surface:mask & 8 ? "all" : surface };
    const selected = { expected:mask & 16 ? sum("other") : expected, bytes:mask & 32 ? encode(available.slice(1)) : bytes };
    try {
      await verifyGuideSet(options, selected);
      accepted.push(mask);
    } catch (e) { assert.match(e.message, /private guide files/); }
  }
  assert.deepEqual(accepted, [0]);
  const pending = verifyGuideSet(site, { bytes, expected });
  bytes.fill(0);
  assert.deepEqual((await pending).files, available);
  for (const files of [[], [...available].reverse(), [available[0], available[0]], [...available, available[0]]]) {
    const raw = encode(files);
    await assert.rejects(verifyGuideSet(site, { bytes:raw, expected:sum(raw) }));
  }
  const report = { accepted, counts, trace:trace.digest("hex") };
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_CLIENT_GUIDES " + JSON.stringify(report));
});
