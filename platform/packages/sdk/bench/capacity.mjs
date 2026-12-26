// Closed-window capacity review on the actual independent billion-profile histograms.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { endianness } from "node:os";
import { capacitySurvey } from "@admetos/sdk/capacity";
import { geometry, HOME_BITS } from "@admetos/sdk/geometry";
import { SDK_VERSION } from "@admetos/sdk/app";

const raw = readFileSync(process.argv[2]);
const hashes = JSON.parse(readFileSync(process.argv[3], "utf8")).matches;
const homes = 2 ** HOME_BITS;
assert.equal(endianness(), "LE");
assert.equal(raw.length, 8 * homes);
const population = new Uint32Array(raw.buffer, raw.byteOffset, homes);
const popular = new Uint32Array(raw.buffer, raw.byteOffset + 4 * homes, homes);
const hash = (buf) => createHash("sha256").update(buf).digest("hex");
assert.equal(hash(population), hashes.billionHomes);
const groups = new Uint32Array(4096), subset = new Uint32Array(4096);
const weighted = new Float64Array(4096);
for (let i = 0; i < homes; i++) {
  groups[i >>> 12] += population[i];
  subset[i >>> 12] += popular[i];
  weighted[i >>> 12] += population[i] + 8990 * popular[i];
}
assert.equal(hash(groups), hashes.billionGroups);
assert.equal(hash(subset), hashes.millionGroups);
const root = geometry();
const twelve = geometry({ geometryVersion: 1, revision: 2, depth: 12, splits: [] });

function simulate(current, weight, capacity, maxNewSplits) {
  const expectedUnits = 1_000_000_000 + (weight - 1) * 1_000_000;
  const demand = (i) => population[i] + (weight - 1) * popular[i];
  const s = capacitySurvey(current, { expectedHomes: homes, expectedUnits, capacity, maxNewSplits });
  const start = performance.now();
  for (let i = 0; i < homes; i++) s.add(i, demand(i));
  const plan = s.finish();
  const elapsedMs = Math.round(performance.now() - start);
  assert(plan.stats);
  assert.equal(plan.stats.units, expectedUnits);
  const result = { weight, capacity, maxNewSplits, elapsedMs, startingGroups: current.cellCount, stats: plan.stats, kind: plan.kind };
  if (plan.kind === "review") {
    // Recount every home by routing through the actual proposed layout.
    const next = plan.proposed;
    const load = new Map();
    for (let i = 0; i < homes; i++) {
      const group = next.cell(i);
      load.set(group, (load.get(group) ?? 0) + demand(i));
    }
    assert.equal(load.size, next.cellCount);
    assert.equal(Math.max(...load.values()), plan.stats.peakAfter);
    assert(plan.stats.peakAfter <= capacity);
    assert.equal(next.cellCount - current.cellCount, plan.stats.requiredSplits);
    assert.equal(plan.expectedRevision, current.layout.revision);
    // At depth 12 the given census only ever needs one more level. Count
    // its overloaded groups directly and compare the exact affected prefixes.
    if (weight > 1) {
      const targets = Array.from(weighted, (v, i) => v > capacity ? i.toString(2).padStart(12, "0") : null).filter(Boolean);
      assert.deepEqual(next.layout.splits, targets);
      assert.equal(plan.stats.peakBefore, Math.max(...weighted));
    } else assert.deepEqual(next.layout, twelve.layout);
    return {
      ...result, groups: next.cellCount, base: next.layout.depth, extra: next.layout.splits.length,
      layoutSha256: hash(JSON.stringify(next.layout)),
    };
  }
  assert.equal(plan.kind, "hold");
  assert.equal(plan.reason, "change_limit");
  return { ...result, reason: plan.reason };
}

const small = capacitySurvey(root, { capacity: 8, expectedHomes: 5, expectedUnits: 5, maxNewSplits: 1 });
for (let i = 0; i < 5; i++) small.add(i, 1);
const hot = capacitySurvey(twelve, { capacity: 2_500_000, expectedHomes: 1, expectedUnits: 9_990_000_000, maxNewSplits: 4096 });
hot.add(1, 9_990_000_000);
const controls = { small: small.finish(), hot: hot.finish() };
assert.equal(controls.small.kind, "fits");
assert.equal(controls.hot.reason, "overloaded_home");
const results = [
  simulate(root, 1, 250_000, 4096),
  simulate(twelve, 8991, 2_500_000, 4096),
  simulate(twelve, 8991, 2_500_000, 1),
];
console.log(JSON.stringify({
  experiment: 1, sdk: SDK_VERSION, node: process.version, population: hashes.billionHomes, controls, results,
}, null, 2));
