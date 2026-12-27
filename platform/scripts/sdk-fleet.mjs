// Compare an installed SDK against direct occupancy enumeration and
// the retained demand histograms. No workload or deployment is started.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

assert(process.argv[2], "Pass the installed Field Notes directory");
const root = resolve(process.argv[2]);
const local = createRequire(join(root, "package.json"));
async function installed(name) {
  const file = local.resolve("@admetos/sdk/" + name);
  assert(file.startsWith(root + sep), "Expected an installed package");
  return import(pathToFileURL(file).href);
}
const { reviewFleet, openFleetGate, planFleetTransition } = await installed("fleet");
const { SDK_VERSION } = await installed("app");
const source = new URL("../docs/sdk/v1/evidence/", import.meta.url);
const base = existsSync(source) ? source : new URL("../architecture/evidence/", import.meta.url);
const load = name => JSON.parse(readFileSync(new URL(name + ".json", base), "utf8"));
const ms = start => Number((performance.now() - start).toFixed(3));
const bits = (i, d) => i.toString(2).padStart(d, "0");
const layout = (depth, splits = [], revision = 1) => ({ geometryVersion: 1, depth, splits, revision });
const profile = (layout, total, perWorkspace, perCell) => ({ layout, limits: { total, perWorkspace, perCell } });
const group = (name, copies, before, after, handoff = "exclusive") => ({ name, copies, before, after, handoff });
const plan = (reference, before, after, budget, groups) => ({
  fleetVersion: 1, appId: "demo", domain: "simulation", reference, expected: { before, after }, budget, groups,
});

// A bit for each of four homes. At one per local cell and total three,
// this enumerates all routed occupancies. Assume independent workspaces.
const homes = ["00", "01", "10", "11"];
const leaves = [[""], ["0", "1"], ["00", "01", "1"], ["0", "10", "11"], homes];
const shapes = [layout(0), layout(1), layout(0, ["0", ""]), layout(1, ["1"]), layout(2)];
const keys = [0, 1, 2, 3, 4];
const allocations = leaves.map(cut => {
  const allowed = [];
  for (let mask = 0; mask < 16; mask++) {
    const row = homes.filter((_, i) => mask & (1 << i));
    if (row.length <= 3 && cut.every(c => row.filter(p => p.startsWith(c)).length <= 1)) allowed.push(row);
  }
  return allowed;
});
function attainable(before, after, overlap, cell) {
  const members = k => allocations[k].map(row => row.filter(p => p.startsWith(cell)).length);
  const a = members(before), b = members(after);
  return new Set(overlap ? a.flatMap(x => b.map(y => x + y)) : [...a, ...b]);
}
function peak(cut, a, b, x, y, mode) {
  const charges = cut.map(c => {
    let count = 0;
    for (const left of attainable(a, x, mode & 1, c)) {
      for (const right of attainable(b, y, mode & 2, c)) count = Math.max(count, left + right);
    }
    return count;
  });
  const n = 2 + (mode & 1) + (mode >> 1);
  const p = Math.max(...charges);
  return [3 * n, 2 * n, p, cut[charges.indexOf(p)], charges.filter(q => q > 3).length];
}
const fields = r => [r.total, r.perWorkspace, r.perCell, r.prefix, r.excessCells];
async function enumerate() {
  const start = performance.now();
  const stream = createHash("sha256");
  const failures = [];
  const member = (i, revision) => profile({ ...shapes[i], revision }, 3, 2, 1);
  const result = { windows: 0, comparisons: 0, excessDuringExclusive: 0, largerMixtures: 0, overlap: 0 };
  for (const c of keys) for (const a of keys) for (const b of keys) for (const x of keys) for (const y of keys) {
    const cut = leaves[c];
    const prior = peak(cut, a, b, a, b, 0), next = peak(cut, x, y, x, y, 0);
    for (let m = 0; m < 4; m++) {
      const handoff = i => m & i ? "overlap" : "exclusive";
      const window = plan("four", 2, 2, profile(shapes[c], 6, 4, 3), [
        group("east", 1, member(a, 1), member(x, 2), handoff(1)),
        group("west", 1, member(b, 1), member(y, 2), handoff(2)),
      ]);
      const review = await reviewFleet(window);
      const active = peak(cut, a, b, x, y, m);
      const record = [fields(review.before), fields(review.rolling), fields(review.after)];
      assert.deepEqual(record, [prior, active, next]);
      assert.equal(review.cells, cut.length);
      assert.equal(review.kind, m || active[4] ? "hold" : "fits");
      if (m) result.overlap++;
      else {
        if (!prior[4] && !next[4] && active[4]) {
          result.excessDuringExclusive++;
          failures.push(window);
        }
        if (active[2] > Math.max(prior[2], next[2])) result.largerMixtures++;
      }
      stream.update(JSON.stringify(record) + "\n");
      result.windows++;
      result.comparisons += cut.length;
    }
  }
  const elapsedMs = ms(start);
  // Post-measurement extension. Leave the measured table and timer unchanged.
  assert.equal(failures.length, 236);
  for (const input of failures) {
    for (const g of input.groups) g.after.layout.revision = 3;
    const bridge = await planFleetTransition(input, { first: "narrow", second: "restore", intermediateRevision: 2 });
    assert.equal(bridge.kind, "staged");
    assert.equal(bridge.first.review.kind, "fits");
    assert.equal(bridge.second.review.kind, "fits");
    assert.deepEqual(bridge.first.window.groups.map(g => g.after), bridge.second.window.groups.map(g => g.before));
    for (const [i, g] of input.groups.entries()) {
      const middle = bridge.first.window.groups[i].after.layout;
      for (const prefix of ["", "0", "1"]) {
        const interior = cut => prefix.length < cut.depth || cut.splits.includes(prefix);
        assert.equal(interior(middle), interior(g.before.layout) && interior(g.after.layout));
      }
    }
  }
  return { ...result, hash: stream.digest("hex"), elapsedMs };
}

const rows = [];
async function check(window) {
  const bytes = Buffer.byteLength(JSON.stringify(window));
  const start = performance.now();
  const review = await reviewFleet(window);
  rows.push({ name: window.reference, bytes, elapsedMs: ms(start), review });
  return review;
}

const single = profile(layout(0), 8, 3, 2);
const small = plan("single", 0, 1, single, [group("front", 1, null, single)]);
const localReview = await check(small);
const gate = await openFleetGate(small, {
  appId: "demo", domain: "simulation", group: "front", index: 0, side: "after", windowHash: localReview.windowHash,
});
const auth = gate.prepare(), body = gate.prepare(), routed = gate.prepare();
assert(body.identify("one") && routed.identify("one"));
assert(routed.enter("urn:admetos:demo:profile:0").ok);
const states = [gate.stats()];
gate.retire();
assert.equal(gate.prepare(), undefined);
for (const slot of [routed, body, auth]) {
  states.push(gate.stats());
  slot.release();
}
states.push(gate.stats());
assert.deepEqual(states.map(s => s.phase), ["live", "draining", "draining", "draining", "retired"]);

const { population, popular } = load("workload-ranges");
const sides = [[], []];
for (let i = 0; i < 4096; i++) {
  const size = population[2*i] + population[2*i+1], busy = popular[2*i] + popular[2*i+1];
  if (size > 244_300 || size + 8990 * busy > 2_500_000) sides[i >> 11].push(bits(i, 12));
}
assert.equal(sides[0].length + sides[1].length, 2405);
const member = (splits, rev) => profile(layout(12, splits, rev), 128, 32, 1);
const budget = profile(layout(12), 524_288, 131_072, 6144);
for (const name of ["exclusive", "overlap", "first", "second"]) {
  const groups = sides.map((part, i) => group(i ? "west" : "east", 2048,
    name === "second" ? member([], 2) : member(part, 1),
    name === "first" ? member([], 2) : member(sides[1-i], 3),
    name === "overlap" ? "overlap" : "exclusive"));
  const config = plan(name, 4096, 4096, budget, groups);
  const review = await check(config);
  if (name === "exclusive" || name === "overlap") {
    const bridge = await planFleetTransition(config, { first: "first", second: "second", intermediateRevision: 2 });
    if (name === "exclusive") {
      assert.equal(bridge.kind, "staged");
      assert.equal(bridge.first.review.rolling.perCell, 6144);
      assert.equal(bridge.second.review.rolling.perCell, 6144);
    } else assert.equal(bridge.reason, "overlap");
  }
  assert.deepEqual(review.before.exceeded, []);
  assert.deepEqual(review.after.exceeded, []);
  assert.equal(review.kind, name === "first" || name === "second" ? "fits" : "hold");
}

// One million potential positions, identical within the group. These
// maxima are deliberate arithmetic boundaries, not deployed capacities.
const huge = profile(layout(24, [], 2), 1e9, 1e9, 1e9);
const extreme = await check(plan("million", 1e6, 1e6, profile(layout(24), 2e15, 2e15, 2e15 - 1), [
  group("max", 1e6, profile(layout(0), 1e9, 1e9, 1e9), huge, "overlap"),
]));
assert.equal(extreme.rolling.excessCells, 2 ** 24);
const block = (k, revision) => profile(layout(16, Array.from({ length: 4096 }, (_, i) => bits(4096*k+i, 16)), revision), 4, 2, 1);
const wide = plan("sparse", 8, 8, profile(layout(16), 32, 16, 8), Array.from({ length: 8 }, (_, i) =>
  group("pair-" + i, 1, block(2*i, 1), block(2*i+1, 2))));
const limit = await check(wide);
assert.equal(limit.rolling.excessCells, 65_536);
const over = structuredClone(wide);
over.groups.push(group("another", 1, profile(layout(1, ["0"]), 1, 1, 1), null));
over.expected.before++;
await assert.rejects(reviewFleet(over), /Too many explicit splits/);
const finite = await enumerate();
console.log(JSON.stringify({
  experiment: 1, node: process.version, sdk: SDK_VERSION, finite, states, groups: sides.map(row => row.length),
  rows, processMaxRssKiB: process.resourceUsage().maxRSS,
}, null, 2));
