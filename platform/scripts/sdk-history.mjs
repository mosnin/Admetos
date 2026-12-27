// Compare a separately installed SDK with direct cut enumeration and archived
// census counts. All windows and prices below are synthetic, with no deployment.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

assert(process.argv[2], "Pass the path to the installed app");
const root = resolve(process.argv[2]);
const local = createRequire(join(root, "package.json"));
async function installed(part) {
  const path = local.resolve("@admetos/sdk/" + part);
  assert(path.startsWith(root + sep));
  return import(pathToFileURL(path).href);
}
const { SDK_VERSION } = await installed("app");
const { reviewLayoutHistory } = await installed("layouts");
const { geometry } = await installed("geometry");
const source = new URL("../docs/sdk/v1/evidence/", import.meta.url);
const base = existsSync(source) ? source : new URL("../architecture/evidence/", import.meta.url);
const load = name => JSON.parse(readFileSync(new URL(name + ".json", base), "utf8"));
const ms = start => Number((performance.now() - start).toFixed(3));
const price = (cell, split, merge) => ({ cell, split, merge });
const layout = (depth, splits = []) => ({ geometryVersion: 1, revision: 1, depth, splits });
const scope = { appId: "demo", domain: "simulation" };
const intervalMs = 900_000;
function run(initial, required, prices) {
  return reviewLayoutHistory({
    ...scope, intervalMs, start: 0, end: intervalMs * required.length, initial, prices,
    windows: required.map((required, i) => ({
      ...scope, start: i * intervalMs, end: (i + 1) * intervalMs, snapshot: "data-" + i, required,
    })),
  });
}

const policies = ["immediate", "growOnly", "delayed", "hindsight"];
// Index each possible internal node in breadth-first order. Enumerate all
// prefix-closed bit sets. The recurrence compares complete cuts, not gaps.
function small(height, intervals, everyStart) {
  const labels = Array.from({ length: 2 ** height - 1 }, (_, i) => (i + 1).toString(2).slice(1));
  const names = Array.from({ length: 2 ** labels.length }, (_, n) => labels.filter((_, i) => n & (1 << i)));
  const choices = names.flatMap((set, i) => set.every(p => !p || set.includes(p.slice(0, -1))) ? [i] : []);
  const shapes = new Map(choices.map(n => [n, layout(0, names[n])]));
  const count = n => names[n].length;
  const atLeast = new Map(choices.map(mask => [mask, choices.filter(c => !(mask & ~c))]));
  const counts = { height, intervals, everyStart, cuts: choices.length, runs: 0, better: 0, worse: 0, initialNeeded: 0 };
  const width = choices.length;
  for (const p of [price(1, 3, 1), price(1, 2, 3), price(2, 1, 2), price(5, 2, 1)]) {
    const costs = choices.map(a => choices.map(b =>
      p.split * count(b & ~a) + p.merge * count(a & ~b) + p.cell * count(b)));
    const table = new Map(choices.map((a, i) => [a, new Map(choices.map((b, j) => [b, costs[i][j]]))]));
    function search(path, scores) {
      if (path.length === intervals + 1) {
        const initial = path[0], result = run(shapes.get(initial), path.slice(1).map(k => shapes.get(k)), p);
        const best = Math.min(...scores.values());
        const paid = result.delayed.totalCost;
        assert.equal(result.hindsight.totalCost, best);
        assert(paid >= best && paid <= 2 * best + p.split * count(initial));
        counts.initialNeeded += Number(paid > 2 * best);
        counts.better += Number(paid < result.immediate.totalCost);
        counts.worse += Number(paid > result.immediate.totalCost);
        let prior = initial;
        for (let i = 1; i < path.length; i++) {
          const start = Math.max(0, i - Math.ceil((p.split + p.merge) / p.cell) + 1);
          const active = path.slice(start, i + 1).reduce((a, b) => a | b);
          const step = result.delayed.steps[i - 1];
          assert.equal(step.cells, count(active) + 1);
          assert.equal(step.splits, count(active & ~prior));
          assert.equal(step.merges, count(prior & ~active));
          prior = active;
        }
        counts.runs++;
        return;
      }
      for (const required of choices) {
        const next = new Map();
        for (const a of atLeast.get(required)) {
          let least = Infinity;
          for (const [prev, spent] of scores) least = Math.min(least, spent + table.get(prev).get(a));
          next.set(a, least);
        }
        search([...path, required], next);
      }
    }
    const starts = everyStart ? choices : [0];
    for (const a of starts) search([a], new Map([[a, 0]]));
    assert.equal(starts.length, everyStart ? width : 1);
  }
  return counts;
}
const exhaustive = [small(1, 6, true), small(2, 4, true), small(3, 3, false)];

const prices = price(1, 5, 3);
const binary = (i, n) => i.toString(2).padStart(n, "0");
const { population, popular } = load("workload-ranges");
const measured = load("workload-joint");
assert.equal(population.length, 8192);
assert.equal(popular.length, 8192);
const sum = list => list.reduce((a, b) => a + b, 0);
assert.equal(sum(population), 1_000_000_000);
assert.equal(sum(popular), 1_000_000);
function demand(offset, weight) {
  const splits = [];
  for (let i = 0; i < 4096; i++) {
    let profiles = 0, work = 0;
    for (const j of [2*i, 2*i+1]) {
      const busy = popular[(j + 2*offset) % 8192];
      const effort = population[j] + weight * busy;
      assert(population[j] <= 244_300 && busy <= population[j] && effort <= 2_500_000);
      profiles += population[j];
      work += effort;
    }
    // At depth 11 the two profile counts alone always exceed the ceiling.
    assert(profiles > 244_300 / 2);
    if (profiles > 244_300 || work > 2_500_000) splits.push(binary(i, 12));
  }
  return layout(12, splits);
}
const quiet = demand(0, 0), normal = demand(0, 8990);
assert.equal(normal.splits.length, measured.jointStats.requiredSplits);
const sequence = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const series = {
  steady: sequence(96, () => normal),
  alternating: sequence(96, i => i % 2 ? quiet : normal),
  rotating: sequence(96, i => demand((257 * i) % 4096, 8990)),
  short: sequence(96, i => i === 3 ? normal : quiet),
  gap: sequence(96, i => i % 9 ? quiet : normal),
  expansion: sequence(96, i => i < 8 || i >= 72 ? layout(0) : normal),
};

// At this size we can explicitly enumerate every internal node, even those
// implicit in a complete level. Use a two-state dynamic program per node.
function expand(frame) {
  const keys = new Set(frame.splits);
  for (let k = 1; k < 2 ** frame.depth; k++) keys.add(k.toString(2).slice(1));
  return keys;
}
function independently(initial, demands, compared) {
  const sets = [initial, ...demands].map(expand), nodes = new Set();
  for (const frame of sets) for (const key of frame) nodes.add(key);
  let optimum = 0;
  for (const key of nodes) {
    let closed = sets[0].has(key) ? Infinity : 0;
    let open = closed ? 0 : Infinity;
    for (let i = 1; i < sets.length; i++) {
      const on = Math.min(closed + prices.split, open) + prices.cell;
      const off = sets[i].has(key) ? Infinity : Math.min(open + prices.merge, closed);
      open = on;
      closed = off;
    }
    optimum += Math.min(open, closed);
  }
  assert.equal(compared.hindsight.totalCost, optimum);
  for (const [rule, span] of [["immediate", 1], ["growOnly", Infinity], ["delayed", 8]]) {
    const output = compared[rule];
    let previous = sets[0], cost = 0;
    for (let t = 1; t < sets.length; t++) {
      const current = span === Infinity ? new Set(previous) : new Set();
      const begin = span === Infinity ? t : Math.max(0, t - span + 1);
      for (let s = begin; s <= t; s++) for (const key of sets[s]) current.add(key);
      let added = 0, retired = 0;
      for (const key of current) added += Number(!previous.has(key));
      for (const key of previous) retired += Number(!current.has(key));
      const step = output.steps[t-1];
      assert.equal(step.cells, current.size + 1);
      assert.equal(step.splits, added);
      assert.equal(step.merges, retired);
      cost += current.size * prices.cell + added * prices.split + retired * prices.merge;
      previous = current;
    }
    assert.equal(cost, output.totalCost);
    assert.equal(output.final.kind, "exact");
    assert.deepEqual(expand(output.final.shape), previous);
  }
  assert(compared.delayed.totalCost <= 2 * optimum + prices.split * sets[0].size);
}
function summary(review) {
  return Object.fromEntries(policies.map(key => {
    const { steps, final, ...stats } = review[key];
    const tested = geometry({ ...final.shape, geometryVersion: 1, revision: 2 });
    const finalCells = steps.at(-1).cells;
    assert.equal(tested.cellCount, finalCells + final.extraCells);
    return [key, { ...stats, finalCells, finalDepth: final.shape.depth, extraCells: final.extraCells }];
  }));
}
const replays = {};
for (const [name, demands] of Object.entries(series)) {
  const initial = layout(name === "expansion" ? 0 : 12);
  const start = performance.now();
  const report = run(initial, demands, prices);
  const elapsed = ms(start);
  independently(initial, demands, report);
  replays[name] = { intervals: demands.length, initialCells: report.initialCells,
    explicit: sum(demands.map(row => row.splits.length)), ms: elapsed, policies: summary(report) };
}
const independent = run(layout(14), [layout(14, sequence(4096, i => binary(i, 14))),
  layout(14, sequence(4096, i => binary(i + 8192, 14)))], prices);
assert.equal(independent.delayed.unencodableIntervals, 1);
assert.equal(independent.delayed.final.extraCells, 8192);
assert.equal(independent.delayed.final.shape.depth, 15);

// Every eighth window requires all 2^24 leaves. Hindsight keeps the seven
// intervening spare intervals and releases the last seven after the final wave.
const maximum = sequence(4096, i => layout(i % 8 ? 0 : 24));
const started = performance.now();
const all = run(layout(0), maximum, prices);
const full = { intervals: maximum.length, ms: ms(started), policies: summary(all) };
const nodes = 2 ** 24 - 1;
assert.equal(all.immediate.totalCost, nodes * 512 * 9);
assert.equal(all.growOnly.totalCost, nodes * (4096 + 5));
assert.equal(all.delayed.totalCost, all.growOnly.totalCost);
assert.equal(all.hindsight.totalCost, nodes * (4096 - 7 + 5 + 3));
assert.equal(all.hindsight.unencodableIntervals, 0);
assert.equal(all.hindsight.final.shape.depth, 0);
console.log(JSON.stringify({ experiment: 1, sdk: SDK_VERSION, node: process.version, exhaustive,
  source: measured.population, prices, intervalMs, quiet: quiet.splits.length, busy: normal.splits.length,
  replays, overflow: summary(independent), full }, null, 2));
