// All legal returns to one writer for up to eight leaves at the same home.
// Insert the n-1 interior boundaries in every possible order, then project
// each distinct split tree onto every subset of retained boundaries.
// node scripts/sdk-range-contraction.mjs <kit>/field-notes [--check REPORT]
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [project, action, report] = process.argv.slice(2);
assert(project && (!action || action === "--check" && report));
const req = createRequire(resolve(project, "package.json"));
const load = name => import(pathToFileURL(req.resolve("@admetos/sdk/" + name)));
const { address } = await load("geometry");
const { replayWriters } = await load("owners");
const local = resolve(import.meta.dirname, "../docs/sdk/v1/evidence");
const folder = existsSync(local) ? local : resolve(import.meta.dirname, "../architecture/evidence");
const sample = JSON.parse(readFileSync(resolve(folder, "ranges-billion-independent.json"), "utf8"));
const { ids, home } = sample.outcomes.mostPopulated;
const keys = ids.slice(0,8).map(id => address("org_example1", "urn:admetos:demo:profile:" + id));
assert(keys.every((key, i) => key.home === home && (!i || key.subject > keys[i-1].subject)));
const recordedAt = "2026-12-01T00:00:00.000Z";
const id = n => "a0000000-0000-4000-8000-" + String(n).padStart(12, "0");
const root = { ownerVersion: 1, geometryVersion: 1, appId: "demo", ownerId: id(1), treeId: id(1), prefix: "" };
const bump = (o,k) => { o[k] = 1 + (o[k] ?? 0); };
const bit = i => 1 << (i - 1);

function* permutations(rest) {
  if (!rest.length) yield [];
  for (const i of rest) for (const tail of permutations(rest.filter(j => j !== i))) yield [i,...tail];
}

function divide(n, order) {
  const first = { lo: 0, hi: n, depth: 0, binding: root };
  const leaves = [first], splits = [], parents = Array(n);
  let serial = 2;
  for (const gap of order) {
    const index = leaves.findIndex(({lo,hi}) => lo < gap && gap < hi);
    const parent = leaves[index];
    function segment(lo,hi) {
      const binding = { ...root, ownerVersion: 2, ownerId: id(serial++), anchorId: root.ownerId,
        lower: lo > 0 ? keys[lo] : null, upper: hi < n ? keys[hi] : null };
      return { lo, hi, binding, depth: parent.depth + 1 };
    }
    const a = segment(parent.lo,gap), b = segment(gap,parent.hi);
    leaves.splice(index, 1, a, b);
    const left = a.hi - a.lo, right = b.hi - b.lo;
    parents[gap] = Object.assign(parent,{ gap, a, b });
    splits.push({ splitVersion: 2, recordedAt, parent: parent.binding, left: a.binding, right: b.binding,
      cut: { at: keys[gap], leftRecords: left, rightRecords: right },
      review: { reference: "split-" + gap, maxRows: n, maxSharedRows: 0 },
      counts: { left, right, parent: left + right, shared: 0 } });
  }
  // A target is a new identity for precisely the extinct span. A higher
  // join consumes these replacements, never the original retired siblings.
  for (const gap of [...order].reverse()) {
    const p = parents[gap];
    const current = child => child.join?.target ?? child.binding;
    const left = gap - p.lo, right = p.hi - gap, target = left + right;
    const ownerId = id(serial++);
    p.join = { joinVersion: 1, recordedAt,
      pair: { parent: p.binding, left: current(p.a), right: current(p.b) },
      target: { ...p.binding, ownerId, ...(p === first ? {treeId:ownerId} : {}) },
      review: { reference: "join-" + gap, maxRows: n, maxSharedRows: 0, maxBytes: n * 64 },
      counts: { left, right, target, shared: 0, sourceBytes: target * 64, sharedBytes: 0, targetBytes: target * 64 } };
  }
  const signature = parents.slice(1).map(({lo,hi}) => [lo,hi]).join("|");
  return { signature, parents, splits, leaves };
}

function measure(n) {
  const gaps = Array.from({length:n-1},(_,i) => i+1);
  const shapes = new Map(), byCut = new Map(), rounds = {}, options = {};
  const minmax = () => {
    let min = Infinity, max = -Infinity;
    return { add(value) { min = Math.min(value,min); max = Math.max(value,max); }, range() { return [min,max]; } };
  };
  const unit = minmax(), weighted = minmax();
  let orders = 0, frontiers = 0, adjacent = 0, siblings = 0;
  for (const order of permutations(gaps)) {
    const tree = divide(n,order);
    if (!shapes.has(tree.signature)) shapes.set(tree.signature,{tree,orders:0});
    shapes.get(tree.signature).orders++;
    orders++;
  }
  for (const { tree, orders: expected } of shapes.values()) {
    const { parents, splits, leaves } = tree;
    bump(rounds, Math.max(...leaves.map(a => a.depth)));
    unit.add(leaves.reduce((v,a) => v + a.depth,0));
    weighted.add(leaves.reduce((v,a,i) => v + (1 << i) * a.depth,0));
    const limit = 1 << (n-1);
    const ways = Array(limit).fill(0);
    ways[0] = 1;
    for (let mask = 0; mask < limit; mask++) {
      const present = g => (mask & bit(g)) !== 0;
      const kept = gaps.filter(present);
      const gone = gaps.filter(g => !present(g));
      const inside = g => kept.filter(k => parents[g].lo < k && k < parents[g].hi);
      if (gone.some(g => inside(g).length)) continue;
      const choices = kept.filter(g => inside(g).length === 1);
      const order = [...splits,...gone.flatMap(g => [parents[g].join,parents[g].join])].reverse();
      const live = replayWriters(root,order);
      // No implementation traversal here. Find each visible interval by
      // matching endpoints and look up every key, including each pivot.
      const ends = [0,...kept,n];
      const expected = ends.slice(1).map((hi,i) => {
        const lo = ends[i];
        if (lo + 1 === hi) return leaves[lo].binding;
        return parents.find(p => p?.lo === lo && p.hi === hi).join.target;
      });
      assert.deepEqual(live.leaves,expected);
      assert.deepEqual(live.pairs,choices.map(g => parents[g].join.pair));
      assert.deepEqual(live.partition.boundaries,kept.map(g => keys[g]));
      for (let i=0; i<n; i++) assert.deepEqual(live.locate(keys[i]),expected[kept.filter(k => k<=i).length]);
      if (!byCut.has(mask)) byCut.set(mask,new Set());
      byCut.get(mask).add(choices.join(","));
      frontiers++;
      adjacent += kept.length;
      siblings += choices.length;
      bump(options, choices.length);
      for (const g of choices) ways[mask] += ways[mask ^ bit(g)];
      assert(ways[mask] > 0);
    }
    // Independently count contraction sequences through the installed API.
    assert.equal(ways.at(-1),expected);
  }
  assert.equal(byCut.size,1 << (n-1));
  return { n, trees: shapes.size, orders, frontiers, adjacent, siblings,
    ambiguous_cuts: [...byCut.values()].filter(set => set.size > 1).length, visible_cuts: byCut.size,
    interruptions: n-1, options, independent_rounds: rounds, unit_copies: unit.range(),
    power_of_two_copies: weighted.range() };
}

const grid = Array.from({length:7},(_,i) => measure(i+2));
const totals = Object.fromEntries(["trees","orders","frontiers","adjacent","siblings"].map(k =>
  [k,grid.reduce((n,r) => n+r[k],0)]));
assert.deepEqual([totals.trees, totals.orders], [625,5913]);
const outcomes = {home, grid, totals};
if (action) {
  assert.deepEqual(outcomes,JSON.parse(readFileSync(report,"utf8")).outcomes);
  console.log("Checked all 625 contraction trees and 5,913 orders at one home.");
} else console.log(JSON.stringify({experiment:1,node:process.version,outcomes},null,2));
