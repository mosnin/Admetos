// Two producers, two reducers, one private v1 window. Synthetic quantities only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { canonicalJson } from "@admetos/contracts";
import { workloadSurvey } from "@admetos/sdk/layouts";

const space = 2 ** 24, max = Number.MAX_SAFE_INTEGER;
let seed = 0x9c6f32b1, refused = 0, total = 0, shards = 0;
function next(n) {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return Math.floor((seed / 2**32) * n);
}

const digest = createHash("sha256");
const results = {}, depths = new Set(), dimensions = new Set();
function out(plan) {
  return plan.kind === "review" ? { ...plan, proposed: plan.proposed.layout } : plan;
}
function rust(input, expected) {
  const response = spawnSync("/workload-check", [], {
    encoding: "utf8", timeout: 90000, maxBuffer: 1024 * 1024,
    input: JSON.stringify(input), stdio: ["pipe", "pipe", "pipe"]
  });
  assert.ifError(response.error);
  assert.equal(response.stderr, "");
  if (!expected) {
    assert.equal(response.status, 1);
    assert.equal(response.stdout, "");
    refused++;
    return;
  }
  assert.equal(response.status, 0);
  const actual = JSON.parse(response.stdout);
  assert.deepEqual(actual, expected);
  assert.equal(response.stdout, canonicalJson(expected) + "\n");
  digest.update(response.stdout);
  return actual;
}

async function verify(rows, capacities, layout, budget, partitions, variant = "") {
  const metrics = capacities.map((capacity, i) => ({ name: "measure_" + i, capacity,
    expectedUnits: rows.reduce((n, [, v]) => n + v[i], 0) }));
  if (variant === "mismeasure") metrics.at(-1).expectedUnits++;
  const window = {
    windowVersion: 1, appId: "field-notes", domain: "edits", snapshot: "demo:" + total,
    start: total, end: total + 1, layout, expectedHomes: rows.length, maxNewSplits: budget, metrics
  };
  const survey = await workloadSurvey(window);
  function observe(prefix) {
    const first = prefix ? parseInt(prefix, 2) * (space >>> prefix.length) : 0;
    const last = first + (space >>> prefix.length);
    const part = survey.partition(prefix);
    for (const [h, v] of rows) if (h >= first && h < last) part.add(h, v);
    return part.finish();
  }
  const root = observe("");
  const reports = partitions.map(observe);
  const whole = out(survey.review([root]));
  const assembled = out(survey.review(reports));
  const payload = { window, rows, reports };
  const fromRust = rust(payload, { hash: survey.windowHash, reports, root,
    whole, native: assembled, received: assembled });
  assert.deepEqual(out(survey.review(fromRust.reports)), assembled);
  assert.deepEqual(out(survey.review([fromRust.root])), whole);
  if (variant !== "tail") assert.deepEqual(whole, assembled);
  depths.add(layout.depth); dimensions.add(capacities.length);
  total++; shards += reports.length;
  const key = assembled.reason ?? assembled.kind;
  results[key] = (results[key] ?? 0) + 1;
  if (total % 8 === 0) {
    const bad = structuredClone(payload);
    bad.reports[0].windowHash = "sha256:" + "0".repeat(64);
    rust(bad);
    assert.throws(() => survey.review(bad.reports));
    const duplicate = { ...payload, reports: [reports[0], ...reports] };
    rust(duplicate);
    assert.throws(() => survey.review(duplicate.reports));
  }
}

const base = { geometryVersion: 1, depth: 0, splits: [], revision: 1 };
const demo = [[0,[4,1]],[space/4,[2,2]],[space/2,[3,8]],[space-1,[1,4]]];
const mix = ["00","010","011","1"];
for (const variant of ["", "mismeasure", "tail"]) {
  await verify(demo, [5,10], base, 3, variant === "tail" ? mix.slice(0,-1) : mix, variant);
}
await verify(demo, [5,10], { ...base, revision: max }, 3, mix);
await verify(demo, [5,10], base, 2, mix);
await verify(demo, [2,10], base, 0, mix);
await verify([], [max], base, 0, [""]);
await verify([[0,[max-1]],[space-1,[1]]], [max-1], base, 1, mix);

for (let i = 0; i < 160; i++) {
  const depth = i % 25, dim = i % 8 + 1;
  const homes = new Set([0, 1, space-1]);
  const count = 4+next(97);
  while (homes.size < count) homes.add(next(i % 3 === 0 ? 256 : space));
  const rows = [...homes].sort((a,b) => a-b).map(h => {
    const v = Array.from({length:dim}, () => next(17));
    if (!v.some(Boolean)) v[0] = 1;
    return [h, v];
  });
  const capacities = Array.from({ length: dim }, () => 1 + next(20 + (i % 3) * 100));
  const splits = new Set();
  for (let j=0; j<3; j++) {
    const bits=rows[next(rows.length)][0].toString(2).padStart(24, "0");
    const end=depth + next(25-depth);
    for (let d=depth; d<end; d++) splits.add(bits.slice(0,d));
  }
  const layout = { ...base, depth, revision: i+1, splits: [...splits].reverse() };
  const parts = [""];
  for (let j=0; j<1+next(24); j++) {
    const k=next(parts.length);
    const prefix=parts[k];
    if (prefix.length < 24) parts.splice(k,1,prefix+"0",prefix+"1");
  }
  if (i % 10 === 0) {
    // An irregular cut down to one indivisible home.
    parts.splice(0,parts.length,"0".repeat(24),...Array.from({length:24},(_,j) => "0".repeat(23-j)+"1"));
  }
  await verify(rows, capacities, layout, i%2 === 0 ? next(30) : 4096, parts);
}
assert.equal(depths.size,25);
assert.equal(dimensions.size,8);
assert.equal(Object.keys(results).length,6);
console.log(JSON.stringify({ total, shards, refused, results, depths:depths.size,
    dimensions:dimensions.size, digest:digest.digest("hex") }));
