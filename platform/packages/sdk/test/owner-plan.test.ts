import { expect, it } from "vitest";
import fc from "fast-check";
import { OwnerSplit, replayWriters, type OwnerBinding, type WriterLoad } from "../src/owners.js";

const id = (i: number) => "90000000-0000-4000-8000-" + String(i).padStart(12, "0");
const root: OwnerBinding = { ownerId: id(1), treeId: id(1), ownerVersion: 1,
  geometryVersion: 1, appId: "demo", prefix: "" };
const cuts: OwnerSplit[] = [];
function divide(parent: OwnerBinding, n: number) {
  if (n >= 8) return;
  const child = (side: number) => ({ ...parent, prefix: parent.prefix + side, ownerId: id(2*n + side) });
  const left = child(0), right = child(1);
  cuts.push(OwnerSplit.parse({ splitVersion: 1, parent, left, right,
    recordedAt: "2026-12-26T00:00:00.000Z", counts: { left: 0, right: 0, parent: 0, shared: 0 },
    review: { reference: "subdivide", maxRows: 0, maxSharedRows: 0 } }));
  divide(left,2*n);
  divide(right,2*n+1);
}
divide(root,1);
const index = replayWriters(root,cuts);
const snapshot = "closed";
const limit = Number.MAX_SAFE_INTEGER;
function window(bytes: number[], shared = 0, current = index) {
  const loads = bytes.map((n,i): WriterLoad => ({
    snapshot, ownerId: current.leaves[i]!.ownerId, rows: Number(n>0) + Number(shared>0),
    sharedRows: Number(shared>0), bytes: n + shared, sharedBytes: shared, records: Number(n>0),
    units: 1, agreement: "checked",
  }));
  return { loads, snapshot, targetWriters: 1, maxCopiedBytes: limit, maxUnits: 8, maxRows: 16, maxSharedRows: 1, maxBytes: limit };
}
const weights = [110,100,24,20,14,60,20,20];

it("prices the cheapest legal steps up to a budget, including every repeated copy", () => {
  const request = window(weights,5);
  const units = index.planJoins(request);
  expect(units.steps.map(s => [s.first,s.end,s.counts.targetBytes])).toEqual([
    [6,8,45],[2,4,49],[4,6,79],[4,8,119],[0,2,215],[0,4,259],[0,8,373],
  ]);
  expect(units.savedSharedBytes).toBe(35);
  expect(units.copiedRows).toBe(31);
  expect(units.recordCopies).toBe(24);
  expect(units.copiedBytes).toBe(weights.reduce((a,b) => a+b)*3 + 35);
  expect(units.reason).toBe("target");
  expect(units.nextBytes).toBe(null);
  expect(Object.isFrozen(units.window.loads[0])).toBe(true);
  expect(Object.isFrozen(units.steps[0]?.counts)).toBe(true);
  const partial = index.planJoins({ ...request, maxCopiedBytes: 93 });
  expect(partial).toMatchObject({ after: 7, copiedBytes: 45, nextBytes: 49, reason: "budget", minimumWriters: 1 });
  const chosen = index.planJoins({ ...request, targetWriters: 6, maxCopiedBytes: 94 });
  expect(chosen).toMatchObject({ after: 6, copiedBytes: 94, nextBytes: 79, reason: "target" });
  request.loads.reverse();
  expect(units.window.loads[0]?.ownerId).toBe(id(8));
});

it("takes free actions in dependency order and treats a single writer as complete", () => {
  const free = index.planJoins({ ...window(Array(8).fill(0)), maxCopiedBytes: 0, maxBytes: 0 });
  expect(free.after).toBe(1);
  expect(free.steps.map(s => s.parentId)).toEqual([4,5,6,7,2,3,1].map(id));
  const one = replayWriters(root);
  expect(one.planJoins(window([90],0,one))).toMatchObject({ after: 1, nextBytes: null, reason: "target", steps: [] });
});

it("keeps agreement boundaries and step ceilings, including two shared input copies", () => {
  const w = window(weights,5);
  const block = w.loads.map((load,i) => i === 0 ? { ...load, agreement: null } :
    i === 2 ? { ...load, agreement: "new" } : load);
  expect(index.planJoins({ ...w, loads: block })).toMatchObject({ after: 5, minimumWriters: 5, reason: "constraints" });
  expect(index.planJoins({ ...w, maxRows: 3 }).after).toBe(8);
  expect(index.planJoins({ ...w, maxRows: 4 }).after).toBe(4);
  expect(index.planJoins({ ...w, maxBytes: 49 }).after).toBe(8);
  expect(index.planJoins({ ...w, maxBytes: 50 }).after).toBe(7);
  expect(index.planJoins({ ...w, maxUnits: 4 }).after).toBe(2);
  expect(index.planJoins({ ...w, maxSharedRows: 0 }).after).toBe(8);
  expect(() => index.planJoins({ ...w, maxUnits: 0 })).toThrow(/load ceiling/);
});

it("rejects a stale, duplicated or incomplete inventory and unsupported fields", () => {
  const w = window(weights,5);
  const wrong = (part: Partial<WriterLoad>) => [{...w.loads[0]!, ...part}, ...w.loads.slice(1)];
  for (const loads of [w.loads.slice(1), [...w.loads].reverse(), wrong({ ownerId: id(9) }),
    wrong({ records: 2 }), wrong({ units: -1 }), wrong({ units: 0.1 }), wrong({ bytes: 0 }),
    wrong({ sharedBytes: 4 }), wrong({ sharedBytes: 0 }), wrong({ snapshot: "prior" }), wrong({ agreement: "" })]) {
    expect(() => index.planJoins({ ...w, loads })).toThrow();
  }
  for (const other of [{ targetWriters: 9 }, { targetWriters: 0 }, { maxCopiedBytes: Infinity },
    { maxRows: -1 }, { maxSharedRows: 9 }, { price: "elapsed" }]) {
    expect(() => index.planJoins({ ...w, ...other })).toThrow();
  }
});

it("makes ceiling comparisons before addition at safe integer boundaries", () => {
  const w = window([limit,0,limit-1,1,limit,1,1,1]);
  const fit = index.planJoins(w);
  expect(fit.minimumWriters).toBe(5);
  expect(fit.copiedBytes).toBe(2);
  expect(fit.nextBytes).toBe(limit);
  expect(fit.reason).toBe("budget");
  const two = replayWriters(root,cuts.slice(0,1));
  expect(two.planJoins(window([limit-1,1],0,two)).copiedBytes).toBe(limit);
  expect(two.planJoins(window([limit,1],0,two)).steps).toHaveLength(0);
});

// All closed subsets of the 7 internal nodes, priced independently by depth.
it("matches the least-cost feasible cut over arbitrary byte sizes, thresholds and empty leaves", () => {
  const subsets: number[][] = [];
  for (let bits=0; bits<128; bits++) {
    const has = (i: number) => (bits & (1 << (i-1))) !== 0;
    const nodes = [1,2,3,4,5,6,7].filter(has);
    if (nodes.every(i => i>=4 || (has(2*i) && has(2*i+1)))) subsets.push(nodes);
  }
  fc.assert(fc.property(fc.array(fc.integer({min:0,max:200}),{minLength:8,maxLength:8}),
    fc.nat(50),fc.integer({min:1,max:8}),fc.nat(1500),fc.nat(500), (values,shared,maxUnits,maxCopiedBytes,maxBytes) => {
      const lowest = Array(8).fill(Infinity);
      for (const subset of subsets) {
        let total = 0;
        for (const node of subset) {
          const width = 8 / (2 ** Math.floor(Math.log2(node)));
          const start = (node*width) % 8;
          const bytes = values.slice(start,start+width).reduce((s,n)=>s+n,shared);
          if (width > maxUnits || bytes + shared > maxBytes) total = Infinity;
          total += bytes;
        }
        lowest[subset.length] = Math.min(lowest[subset.length],total);
      }
      const result = index.planJoins({ ...window(values,shared),maxUnits,maxBytes,maxCopiedBytes });
      const supported = lowest.filter(n=>n<=maxCopiedBytes).length-1;
      expect(result.after).toBe(8-supported);
      expect(result.copiedBytes).toBe(lowest[supported]);
      expect(result.minimumWriters).toBe(9-lowest.filter(Number.isFinite).length);
    }), { numRuns: 400, seed: 891763 });
});
