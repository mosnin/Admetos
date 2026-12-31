// Closed-interval experiment. The 4,096 reports run sequentially in this process.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { endianness } from "node:os";
import { argumentsHash, canonicalJson } from "@admetos/contracts";
import { SDK_VERSION } from "@admetos/sdk/app";
import { geometry, HOME_BITS, homeOf } from "@admetos/sdk/geometry";
import { capacitySurvey } from "@admetos/sdk/capacity";
import { workloadSurvey } from "@admetos/sdk/layouts";

const hashes = JSON.parse(readFileSync(process.argv[3])).matches;
const raw = readFileSync(process.argv[2]);
const homes = 2 ** HOME_BITS;
assert.equal(endianness(), "LE");
assert.equal(raw.length, homes * 8);
const profiles = new Uint32Array(raw.buffer, raw.byteOffset, homes);
const popular = new Uint32Array(raw.buffer, raw.byteOffset + homes * 4, homes);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
assert.equal(digest(profiles), hashes.billionHomes);
const base = geometry({ geometryVersion: 1, revision: 2, depth: 12, splits: [] });
const width = homes / base.cellCount;
const metric = (name, capacity, expectedUnits) => ({ name, capacity, expectedUnits });
const window = {
  windowVersion: 1, appId: "demo", domain: "simulation", snapshot: "population-weighted-01",
  start: 0, end: 60_000, layout: base.layout, expectedHomes: homes, maxNewSplits: 4096,
  metrics: [metric("profiles", 244_300, 1_000_000_000), metric("activity", 2_500_000, 9_990_000_000)],
};
const load = (h) => profiles[h] + 8990 * popular[h];
const timed = {};
const start = performance.now();
const judge = await workloadSurvey(window);
const root = judge.partition();
const [population, activity] = window.metrics.map((m) =>
  capacitySurvey(base, { ...m, expectedHomes: homes, maxNewSplits: window.maxNewSplits }));
const row = new Float64Array(2);
const a = new Uint32Array(base.cellCount), b = new Uint32Array(base.cellCount);
for (let h = 0; h < homes; h++) {
  a[h >>> 12] += profiles[h];
  b[h >>> 12] += popular[h];
  row[0] = profiles[h]; row[1] = load(h);
  population.add(h, row[0]);
  activity.add(h, row[1]);
  root.add(h, row);
}
assert.equal(digest(a), hashes.billionGroups);
assert.equal(digest(b), hashes.millionGroups);
const full = root.finish();
const both = judge.review([full]);
const single = [population.finish(), activity.finish()];
assert.equal(both.kind, "review");
for (const r of single) assert.equal(r.kind, "review");
const union = new Set(single.flatMap((r) => r.proposed.layout.splits));
assert.equal(both.proposed.layout.depth, base.layout.depth);
assert.deepEqual(both.proposed.layout.splits, [...union].sort());
timed.singleStreamAllThreeMs = Math.round(performance.now() - start);

const reporting = performance.now();
const wire = createHash("sha256");
const collector = judge.collect();
const stack = [];
let bytes = 0, largest = 0;
for (let i = 0; i < base.cellCount; i++) {
  // Deliberately construct a new observer from a serialized description each time.
  const worker = await workloadSurvey(JSON.parse(JSON.stringify(window)));
  const block = worker.partition(i.toString(2).padStart(12, "0"));
  for (let h = i * width; h < (i+1) * width; h++) {
    row[0] = profiles[h]; row[1] = load(h);
    block.add(h, row);
  }
  const raw = canonicalJson(block.finish());
  wire.update(raw + "\n");
  const size = Buffer.byteLength(raw);
  bytes += size;
  largest = Math.max(largest, size);
  let reduced = JSON.parse(raw);
  collector.add(reduced);
  // A separate binary tree revalidates every intermediate aggregate as if remote.
  while (stack.length && stack.at(-1).prefix.length === reduced.prefix.length) {
    reduced = judge.combine(stack.pop(), JSON.parse(JSON.stringify(reduced)));
  }
  stack.push(reduced);
}
assert.deepEqual(stack, [full]);
const distributed = collector.finish();
assert.equal(distributed.kind, "review");
assert.deepEqual(distributed.proposed.layout, both.proposed.layout);
assert.deepEqual(distributed.stats, both.stats);
timed.sequentialReportsAndTwoReductionsMs = Math.round(performance.now() - reporting);

// Send all occupied coordinates through each proposed router, independently of report arithmetic.
const recountStart = performance.now();
function recount(plan, name) {
  const tally = new Map();
  const next = plan.proposed;
  for (let i = 0; i < homes; i++) {
    const key = next.cell(i);
    if (!tally.has(key)) tally.set(key, [0,0]);
    const cell = tally.get(key);
    cell[0] += profiles[i];
    cell[1] += load(i);
  }
  assert.equal(tally.size, next.cellCount);
  const rows = [...tally.values()];
  const peaks = window.metrics.map((_, col) => Math.max(...rows.map((row) => row[col])));
  const violations = window.metrics.map(({capacity}, col) => rows.filter((row) => row[col] > capacity).length);
  return { name, groups: next.cellCount, additional: next.cellCount - base.cellCount, peaks, violations };
}
const plans = [...single, both].map((p, i) => recount(p, ["profiles", "activity", "joint"][i]));
assert(plans[0].violations[1] > 0 && plans[1].violations[0] > 0);
assert.deepEqual(plans[2].violations, [0,0]);
assert.deepEqual(plans[2].peaks, both.stats.metrics.map((m) => m.peakAfter));
timed.recountThreeRoutersMs = Math.round(performance.now() - recountStart);

const small = await workloadSurvey({ ...window, layout: geometry().layout, expectedHomes: 5, snapshot: "five",
  metrics: window.metrics.map((m) => ({ ...m, expectedUnits: 5 })) });
const part = small.partition();
const places = Array.from({ length: 5 }, (_, i) => homeOf("org_example1", "urn:admetos:demo:profile:" + i));
for (const h of places.sort((x,y) => x-y)) part.add(h, [1,1]);
const concentrated = await workloadSurvey({ ...window, expectedHomes: 1, snapshot: "concentrated" });
const hot = concentrated.partition();
hot.add(1, window.metrics.map((m) => m.expectedUnits));
const controls = { small: small.review([part.finish()]), hot: concentrated.review([hot.finish()]) };
assert.equal(controls.small.kind, "fits");
assert.equal(controls.hot.reason, "overloaded_home");
console.log(JSON.stringify({
  experiment: 1, sdk: SDK_VERSION, node: process.version, population: hashes.billionHomes, window,
  windowHash: judge.windowHash, jointStats: both.stats, plans, controls,
  reports: { count: base.cellCount, homesPerReport: width, bytes, largestBytes: largest, orderedLinesSha256: wire.digest("hex"),
    rootHash: await argumentsHash(full), proposedHash: await argumentsHash(both.proposed.layout) },
  timings: timed,
}, null, 2));
