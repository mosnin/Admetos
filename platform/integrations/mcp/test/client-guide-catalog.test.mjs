import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { link, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { catalogGuides } from "../client-guide-catalog.mjs";
import { collect } from "../client-guides.mjs";
import { verifyGuideSet } from "../private-guides.mjs";
import { example } from "./client-guide-fixture.mjs";

const site = { base: "https://gateway.example/tools", issuer: "https://accounts.example", workspace: "lakes", surface: "all" };
const sum = data => "sha256:" + createHash("sha256").update(data).digest("hex");
const body = data => JSON.stringify(data) + "\n";
const tools = fileURLToPath(new URL("../", import.meta.url));
const failure = /^Error: Check the selected address, independent fingerprints and private guide files\.$/;
const file = (root, app) => join(root, app + ".guide.json");
const id = i => "private" + String(i).padStart(2, "0");

async function fixture(t, n = 3) {
  const source = await realpath(await mkdtemp(join(tmpdir(), "catalog-")));
  t.after(() => rm(source, { force: true, recursive: true }));
  const guide = [], products = [];
  for (let i = 0; i < n; i++) {
    const app = id(i);
    const raw = example(app, n === 3 ? i + 1 : 1);
    const { registeredBinding, listingDigest, tools } = raw.record;
    products.push({ app, releaseId: sum(app), registeredBinding, listingDigest, tools });
    const bytes = body(raw);
    await writeFile(file(source, app), bytes);
    guide.push(app + "=" + sum(bytes));
  }
  const verified = {
    format: "admetos.mcp-guide-targets/v1", proposalId: sum("proposal"), candidateDigest: sum("candidate"),
    products, runtimeChecked: false, approved: false, applied: false,
  };
  const targets = join(source, "targets.json");
  await writeFile(targets, body(verified));
  const review = { ...site, source, guide, targets, "expect-targets": sum(body(verified)) };
  const catalog = join(source, "catalog.json");
  const prepare = async (select = [id(0)]) => {
    const { bytes, expected } = await catalogGuides(review);
    await writeFile(catalog, bytes);
    return { ...site, source, catalog, "expect-catalog": expected, select };
  };
  return { source, guide, verified, review, prepare, catalog };
}

test("binds up to 64 releases and projects exactly the selected files, in stable order and without sibling reads", async t => {
  for (const n of [1, 12, 13, 24, 25, 60, 61, 64]) {
    const { source, guide, verified, review, prepare } = await fixture(t, n);
    const a = await catalogGuides(review);
    const b = await catalogGuides({ ...review, guide: guide.toReversed() });
    assert.deepEqual(a, b);
    assert.equal(a.expected, sum(a.bytes));
    assert.equal(a.apps, n);
    assert.ok(a.bytes.length <= 65536);
    const { products, ...meta } = JSON.parse(a.bytes);
    assert.equal(meta.targetsDigest, sum(body(verified)));
    assert.equal(meta.proposalId, verified.proposalId);
    assert.equal(meta.candidateDigest, verified.candidateDigest);
    assert.equal(meta.approved, false);
    assert.deepEqual(products, verified.products.map((row, i) => ({
      ...row, fileDigest: guide[i].split("=")[1], reviewId: example(row.app, 1).record.guide.reviewId,
    })));
    assert.doesNotMatch(a.bytes.toString(), /Café|instructions|discoveryDigest|guide\.json/);
    const select = verified.products.map(row => row.app).reverse().slice(0, 12);
    const subset = await prepare(select);
    for (const { app } of products) if (!select.includes(app)) await rm(file(source, app));
    const direct = await collect({ ...site, source, guide: guide.slice(-12) });
    const projected = await collect(subset);
    assert.deepEqual(projected, direct);
    assert.deepEqual(projected, await collect({ ...subset, select: select.toReversed() }));
    assert.deepEqual((await verifyGuideSet(site, projected)).files.map(r => r.record.app), select.toReversed());
    for (const { app } of products) if (!select.includes(app)) assert.ok(!projected.bytes.includes(app));
    for (const tag of [meta.targetsDigest, meta.proposalId, meta.candidateDigest, a.expected]) assert.ok(!projected.bytes.includes(tag));
    if (n > 12) {
      await assert.rejects(collect({ ...subset, select: [...select, id(0)] }), failure);
      await assert.rejects(collect({ ...subset, select: [id(0)] }), failure);
    }
  }
});

test("requires exact independent pins for a whole checked deployment and matching guide evidence", async t => {
  const { source, guide, verified, review } = await fixture(t);
  const { targets } = review;
  const one = guide.slice(0, 1);
  const reject = async options => assert.rejects(catalogGuides({ ...review, ...options }), failure);
  for (const pins of [undefined, [], one, [guide[0], ...guide], [guide[0], guide[0], guide[2]],
    [...guide, "adjacent=" + sum("extra")], [id(0) + "=" + sum("stale"), ...guide.slice(1)]]) await reject({ guide: pins });
  for (const patch of [{ "expect-targets": undefined }, { "expect-targets": sum("different") },
    { profile: "tickets" }, { base: "" }, { workspace: "" }, { issuer: "" }, { surface: "" }]) await reject(patch);
  for (const change of [
    data => { data.format += ".1"; }, data => { data.candidateDigest = ""; }, data => { data.proposalId = 1; },
    data => { data.applied = true; }, data => { data.runtimeChecked = true; }, data => { data.approved = true; },
    data => { data.products.reverse(); }, data => { data.products.pop(); }, data => { data.products = []; },
    ({ products: p }) => { p[1].app = p[0].app; }, ({ products: p }) => { p[1].releaseId = p[0].releaseId; },
    ({ products: p }) => { p[1].registeredBinding = sum("new"); }, ({ products: p }) => { p[1].listingDigest = sum("new"); },
    ({ products: p }) => { p[1].tools = 1; }, ({ products: p }) => { p[1].fileDigest = sum("extra"); },
    data => { data.text = "untrusted"; }, data => { data.products[1].tools = 0; },
  ]) {
    const data = structuredClone(verified);
    change(data);
    const text = body(data);
    await writeFile(targets, text);
    await reject({ "expect-targets": sum(text) });
  }
  for (const data of [JSON.stringify(verified), body(verified).replace("{", '{"applied":false,'),
    body(verified) + "\n", " ".repeat(65537), "\uFEFF" + body(verified)]) {
    await writeFile(targets, data);
    await reject({ "expect-targets": sum(data) });
  }
  await writeFile(targets, body(verified));
  const raw = example(id(0), 1);
  raw.record.pairs = 2;
  await writeFile(file(source, id(0)), body(raw));
  await reject({ guide: [id(0) + "=" + sum(body(raw)), ...guide.slice(1)] });
  await assert.rejects(catalogGuides((await fixture(t, 65)).review), failure);
  const over = await fixture(t, 64);
  over.verified.products[0].tools = 2;
  over.guide[0] = id(0) + "=" + sum(body(example(id(0), 2)));
  await writeFile(file(over.source, id(0)), body(example(id(0), 2)));
  await writeFile(over.review.targets, body(over.verified));
  await assert.rejects(catalogGuides({ ...over.review, "expect-targets": sum(body(over.verified)) }), failure);
});

test("binds a private catalog to the address, exact bytes, selected releases and review ids", async t => {
  const { source, guide, catalog, prepare } = await fixture(t);
  const selected = await prepare();
  const reject = async changes => assert.rejects(collect({ ...selected, ...changes }), failure);
  for (const changes of [{ surface: "core" }, { workspace: "other" }, { issuer: "https://accounts2.example" },
    { base: "https://gateway2.example" }, { profile: "tickets" }, { catalog: undefined },
    { "expect-catalog": undefined }, { "expect-catalog": sum("changed") }, { guide }, { guide: [] },
    ...[[], undefined, ["missing"], [id(0), id(0)], ["../other"], ["admetos"], ["drive"]].map(select => ({ select }))]) {
    await reject(changes);
  }
  const extra = join(source, "link.json");
  await symlink(catalog, extra);
  await reject({ catalog: extra });
  await rm(extra);
  await link(catalog, extra);
  await reject({});
  await rm(extra);
  const saved = await readFile(catalog);
  for (const [key, value] of [
    ["reviewId", sum("unrelated")], ["fileDigest", sum("unrelated")], ["listingDigest", sum("unrelated")],
    ["registeredBinding", sum("unrelated")], ["tools", 2], ["releaseId", "missing"], ["extra", true],
  ]) {
    const changed = JSON.parse(saved);
    changed.products[0][key] = value;
    await writeFile(catalog, body(changed));
    await reject({});
    await reject({ "expect-catalog": sum(body(changed)) });
  }
  await writeFile(catalog, saved);
  const changed = example(id(0), 1);
  changed.record.discoveryDigest = sum("republished");
  await writeFile(file(source, id(0)), body(changed));
  await reject({});
  await collect({ ...selected, select: [id(1)] });
});

test("operates offline from both CLIs, protects operator files and prints only counts and digests", async t => {
  const { source, review, catalog } = await fixture(t);
  const path = join(source, "guides.json");
  const invoke = (tool, options, ...extra) => spawnSync(process.execPath, [join(tools, tool + ".mjs"),
    ...Object.entries(options).flatMap(([k, v]) => [v].flat().flatMap(s => ["--" + k, s])), ...extra],
    { encoding: "utf8", timeout: 30_000 });
  const generate = (...args) => invoke("client-guide-catalog", { ...review, out: catalog }, ...args);
  const created = generate();
  assert.equal(created.status, 0, created.stderr);
  const expected = sum(await readFile(catalog));
  assert.deepEqual(JSON.parse(created.stdout), { format: "admetos.client-guide-catalog/v1", apps: 3, expected, approved: false });
  const options = { ...site, source, catalog, "expect-catalog": expected, select: [id(2), id(0)], out: path };
  const install = (...args) => invoke("client-guides", options, ...args);
  const success = install();
  assert.equal(success.status, 0, success.stderr);
  const guides = await readFile(path);
  assert.equal(JSON.parse(success.stdout).expected, sum(guides));
  assert.deepEqual(guides, (await collect({ ...site, source, guide: [review.guide[0], review.guide[2]] })).bytes);
  if (process.platform !== "win32") {
    for (const name of [catalog, path]) assert.equal((await stat(name)).mode & 0o077, 0);
  }
  const via = join(source, "via");
  await symlink(source, via, "dir");
  for (const blocked of [generate(), install(), generate("--source", source), install("--select", id(0)),
    generate("--expect-targets", review["expect-targets"]), install("--guide", review.guide[0]),
    invoke("client-guide-catalog", { ...review, out: join(via, "other.json") }),
    invoke("client-guides", { ...options, out: join(via, "other.json") })]) {
    assert.equal(blocked.status, 1);
    assert.equal(blocked.stdout, "");
    for (const text of [source, id(0), expected, review["expect-targets"]]) assert.ok(!blocked.stderr.includes(text));
  }
  await assert.rejects(stat(join(source, "other.json")), { code: "ENOENT" });
  assert.equal(sum(await readFile(catalog)), expected);
  assert.deepEqual(await readFile(path), guides);
});

if (process.env.MCP_GUIDE_MATRIX === "1") {
  test("checks every singleton, every pair and every wrapped window through twelve products at maximum size", async t => {
    const n = 64;
    const { prepare } = await fixture(t, n);
    const opts = await prepare();
    const indices = Array.from({ length: n }, (_, i) => i);
    const files = indices.map(i => {
      const { record, text } = example(id(i), 1);
      return { record, text };
    });
    const address = { url: site.base + "/lakes/all", workspace: site.workspace, issuer: site.issuer, surface: site.surface };
    const observations = [];
    async function check(chosen) {
      const result = await collect({ ...opts, select: chosen.map(id).reverse() });
      const rows = chosen.toSorted((a, b) => a - b);
      const content = body({ format: "admetos.client-guides/v1", address, files: rows.map(i => files[i]) });
      assert.deepEqual(result.bytes, Buffer.from(content));
      assert.equal(result.expected, sum(content));
      observations.push([rows, result.expected, result.bytes.length]);
    }
    for (const i of indices) {
      await check([i]);
      for (let j = i + 1; j < n; j++) await check([i, j]);
      for (let k = 3; k <= 12; k++) await check(indices.slice(0, k).map(j => (i + j) % n));
    }
    assert.equal(observations.length, 2720);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_GUIDE_PROJECTIONS", JSON.stringify({
      apps: n, catalog: opts["expect-catalog"], checks: observations.length,
      bytes: observations.reduce((s, [, , size]) => s + size, 0), transcript: sum(body(observations)),
    }));
  });
}
