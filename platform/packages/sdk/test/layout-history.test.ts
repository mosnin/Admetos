import { expect, it } from "vitest";
import fc from "fast-check";
import { AppId, OperationKey, Slug } from "@admetos/contracts";
import type { PlacementLayout } from "@admetos/contracts/placement";
import { admission, geometry, HOME_BITS } from "../src/geometry.js";
import { reviewFleet } from "../src/fleet.js";
import { layoutJournal, reviewLayoutHistory, workloadSurvey, type LayoutHistoryInput, type LayoutPrices } from "../src/layouts.js";
import { memoryStore } from "../src/storage.js";

const scope = { appId: "demo", domain: "production" };
const layout = (depth = 0, splits: string[] = []): PlacementLayout => ({ geometryVersion: 1, revision: 1, depth, splits });
const base = layout(), divided = layout(1);
function history(required: PlacementLayout[], initial = base, prices = { cell: 1, split: 3, merge: 1 }): LayoutHistoryInput {
  return {
    ...scope, start: 2, end: 2 + required.length * 10, intervalMs: 10, initial, prices,
    windows: required.map((cut, i) => ({ ...scope, snapshot: "capture-" + i, start: 2 + i * 10, end: 12 + i * 10, required: cut })),
  };
}

it("uses only prior demand for delayed decisions and accounts for the actual tail", () => {
  const report = reviewLayoutHistory(history([divided, base, base, divided, base, base, base, base, base]));
  const sizes = (scenario: typeof report.immediate) => scenario.steps.map((step) => step.cells);
  expect(sizes(report.immediate)).toEqual([2, 1, 1, 2, 1, 1, 1, 1, 1]);
  expect(sizes(report.growOnly)).toEqual(new Array(9).fill(2));
  expect(sizes(report.delayed)).toEqual([2, 2, 2, 2, 2, 2, 2, 1, 1]);
  expect(sizes(report.hindsight)).toEqual([2, 2, 2, 2, 1, 1, 1, 1, 1]);
  expect(report.immediate.totalCost).toBe(10);
  expect(report.growOnly.totalCost).toBe(12);
  expect(report.delayed.totalCost).toBe(11);
  expect(report.hindsight.totalCost).toBe(8);
  expect(report.delayed.final).toEqual({ kind: "exact", extraCells: 0, shape: { depth: 0, splits: [] } });
  expect(Object.isFrozen(report.delayed.final.shape.splits)).toBe(true);
  const idle = reviewLayoutHistory(history([base, base, base, base], divided));
  expect(idle.delayed.totalCost).toBe(4);
  expect(idle.hindsight.totalCost).toBe(1);
  expect(idle.delayed.totalCost).toBeGreaterThan(2 * idle.hindsight.totalCost);
  const tie = reviewLayoutHistory(history([base, base, base, base, divided], divided));
  expect(sizes(tie.hindsight)).toEqual([1, 1, 1, 1, 2]);
  expect(sizes(tie.delayed)).toEqual([2, 2, 2, 1, 2]);
});

// Distinct complete prefix cuts over eight leaves as plain bit sets of internal nodes.
const keys = ["", "0", "1", "00", "01", "10", "11"];
const bits = Array.from({ length: 128 }, (_, mask) => keys.filter((_, i) => mask & (1 << i)));
const cuts = bits.flatMap((included, mask) =>
  included.every((p) => !p || included.includes(p.slice(0, -1))) ? [mask] : []);
const count = (mask: number) => bits[mask]!.length;
function cut(mask: number, depth = 0) {
  while ((mask & ((1 << (2 ** depth - 1)) - 1)) !== (1 << (2 ** depth - 1)) - 1) depth--;
  return layout(depth, bits[mask]!.filter((prefix) => prefix.length >= depth));
}
function minimum(start: number, required: number[], prices: LayoutPrices) {
  let before = new Map([[start, 0]]);
  for (const floor of required) {
    const after = new Map<number, number>();
    for (const candidate of cuts) {
      if (floor & ~candidate) continue;
      let best = Infinity;
      for (const [old, spent] of before) {
        const cost = spent + count(candidate & ~old) * prices.split + count(old & ~candidate) * prices.merge;
        best = Math.min(cost, best);
      }
      after.set(candidate, best + prices.cell * count(candidate));
    }
    before = after;
  }
  return Math.min(...before.values());
}

it("matches all-cut dynamic programming and direct sliding unions, independent of uniform-level spelling", () => {
  expect(cuts).toHaveLength(26);
  const demand = fc.constantFrom(...cuts), price = fc.integer({ min: 1, max: 20 });
  fc.assert(fc.property(demand, fc.array(demand, { minLength: 1, maxLength: 12 }),
    fc.record({ cell: price, split: price, merge: price }), fc.integer({ min: 0, max: 3 }),
    (initial, samples, prices, depth) => {
      const input = history(samples.map((value, i) => cut(value, (i + depth) % 4)), cut(initial, depth), prices);
      const result = reviewLayoutHistory(input);
      const cost = minimum(initial, samples, prices);
      expect(result.hindsight.totalCost).toBe(cost);
      expect(result.delayed.totalCost).toBeLessThanOrEqual(2 * cost + count(initial) * prices.split);
      const all = [initial, ...samples];
      for (const [name, keep] of [
        ["immediate", 1], ["growOnly", Infinity], ["delayed", Math.ceil((prices.split + prices.merge) / prices.cell)],
      ] as const) {
        let prev = initial;
        for (let i = 1; i < all.length; i++) {
          const wanted = all.slice(Math.max(0, i - keep + 1), i + 1).reduce((a, b) => a | b);
          const step = result[name].steps[i - 1]!;
          expect([step.cells, step.splits, step.merges, step.exceptions]).toEqual([
            1 + count(wanted), count(wanted & ~prev), count(prev & ~wanted), cut(wanted, 3).splits.length,
          ]);
          prev = wanted;
        }
        const final = cut(prev, 3);
        expect(result[name].final.shape).toEqual({ depth: final.depth, splits: [...final.splits].sort() });
      }
      const prefix = reviewLayoutHistory(history(input.windows.slice(0, 2).map((w) => w.required), input.initial, prices));
      expect(result.delayed.steps.slice(0, 2)).toEqual(prefix.delayed.steps);
    }), { numRuns: 384, seed: 274093 });
});

it("distinguishes the theoretical schedule from a larger encodable terminal cut", () => {
  const sparse = (start: number, n: number) => layout(14, Array.from({ length: n },
    (_, i) => (start + i).toString(2).padStart(14, "0")));
  const west = sparse(0, 4096), east = sparse(8192, 1);
  const retained = reviewLayoutHistory(history([west, east])).delayed;
  expect(retained.unencodableIntervals).toBe(1);
  expect(retained.steps[1]).toMatchObject({ exceptions: 4097, cells: 20_481 });
  expect(retained.final).toEqual({ kind: "refined", extraCells: 12_287, shape: { depth: 15, splits: [] } });
  const partial = layout(14, [...east.splits, east.splits[0]! + "1"]);
  const stillDeep = reviewLayoutHistory(history([west, partial])).delayed.final;
  expect(stillDeep.shape).toEqual({ depth: 15, splits: [east.splits[0]! + "1"] });
  const canonical = reviewLayoutHistory(history([layout(0, ["0", "", "1"]), layout(2)]));
  expect(canonical.immediate.steps[1]).toMatchObject({ merges: 0, splits: 0, exceptions: 0 });
  expect(canonical.delayed.final.shape).toEqual({ depth: 2, splits: [] });
});

it("checks full depth without materializing possible homes or counting every level as an exception", () => {
  const all = layout(HOME_BITS);
  const n = 4096, cells = 2 ** HOME_BITS;
  const result = reviewLayoutHistory(history(Array.from({ length: n }, (_, i) => i % 2 ? base : all)));
  expect(result.growOnly.extraCellIntervals).toBe(n * (cells - 1));
  expect(result.immediate).toMatchObject({ splits: (cells - 1) * n / 2, merges: (cells - 1) * n / 2 });
  expect(result.delayed.unencodableIntervals).toBe(0);
  expect(result.delayed.final.shape).toEqual({ depth: HOME_BITS, splits: [] });
  expect(result.hindsight.final.shape).toEqual({ depth: 0, splits: [] });
});

it("requires exact scope and coverage and refuses unsafe arithmetic", () => {
  const input = history([divided, base]), [first, second] = input.windows;
  const replace = (delta: object) => ({ ...input, windows: [first, { ...second, ...delta }] });
  for (const sample of [
    null, {}, { ...input, initial: { ...base, revision: 0 } }, { ...input, prices: { cell: 1, split: -1, merge: 1 } },
    { ...input, intervalMs: 0 }, { ...input, intervalMs: 0.5 }, { ...input, end: input.end + 1 },
    { ...input, windows: [first] }, { ...input, windows: [second, first] }, replace({ snapshot: first!.snapshot }),
    replace({ start: 13 }), replace({ end: 24 }), replace({ required: { kind: "hold" } }),
    replace({ required: layout(0, ["11"]) }), replace({ required: undefined }), replace({ snapshot: " " }),
    replace({ appId: "other" }), replace({ domain: "different" }), history(new Array(4097).fill(base)),
  ]) expect(() => reviewLayoutHistory(sample as LayoutHistoryInput)).toThrow();
  expect(() => reviewLayoutHistory(history([divided], base,
    { cell: 1, split: Number.MAX_SAFE_INTEGER, merge: 1 }))).toThrow(/integer range/);
  const large = reviewLayoutHistory(history([base], divided, { cell: 1, split: Number.MAX_SAFE_INTEGER, merge: 2 }));
  expect(large.delayed.totalCost).toBe(1);
});

it("keeps demand, authorized installation, active tickets and fleet pressure separate", async () => {
  const workload = await workloadSurvey({
    ...scope, windowVersion: 1, snapshot: "reading-a", start: 2, end: 12, layout: base,
    expectedHomes: 2, metrics: [{ name: "writes", capacity: 1, expectedUnits: 2 }], maxNewSplits: 10,
  });
  const part = workload.partition("");
  part.add(1, [1]);
  part.add(1 << 23, [1]);
  const decision = workload.review([part.finish()]);
  if (decision.kind !== "review") throw new Error("Expected two leaves");
  const input = history([decision.proposed.layout, base]);
  const result = reviewLayoutHistory(input);
  expect(result.delayed.final.shape).toEqual({ depth: 1, splits: [] });
  const journal = layoutJournal({ store: memoryStore(), ...scope });
  const limits = { total: 8, perWorkspace: 3, perCell: 2 };
  const gate = admission(limits);
  journal.record(0, base, "initial");
  const next = geometry({ geometryVersion: 1, revision: 2, ...result.delayed.final.shape });
  const review = await reviewFleet({
    ...scope, fleetVersion: 1, reference: "replay-budget", expected: { before: 1, after: 1 },
    budget: { layout: base, limits },
    groups: [{ name: "ingress", copies: 1, handoff: "exclusive",
      before: { layout: base, limits }, after: { layout: next.layout, limits } }],
  });
  expect(review.kind).toBe("hold");
  expect(journal.read()?.layout.revision).toBe(1);
  // This example host has separately obtained a larger reviewed reservation.
  const expanded = await reviewFleet({
    ...scope, fleetVersion: 1, reference: "new-budget", expected: { before: 1, after: 1 },
    budget: { layout: base, limits: { ...limits, perCell: 4 } },
    groups: [{ name: "ingress", copies: 1, handoff: "exclusive",
      before: { layout: base, limits }, after: { layout: next.layout, limits } }],
  });
  expect(expanded.kind).toBe("fits");
  const open = gate.enter("company", "urn:admetos:demo:profile:1");
  if (!open.ok) throw new Error("Expected an active ticket");
  try {
    expect(journal.record(1, next.layout, "capacity-review").kind).toEqual("recorded");
    expect(gate.regroup(1, geometry(journal.read()!.layout))).toMatchObject({ kind: "applied", active: 1 });
    expect(open.route.revision).toBe(1);
  } finally {
    open.release();
  }
  expect(gate.stats().active).toBe(0);
});

it("uses the application, rollout domain and snapshot grammar without loading a schema bundle", () => {
  const baseInput = history([base]);
  const row = baseInput.windows[0]!;
  const spellings = [null, true, false, 0, 123, {}, ["demo"], "", "a", "0", "a-", "a0", "X_Y",
    "prod-1", "prod\n", "prod.1:release_123", "Δ", "a".repeat(40), "a".repeat(41), "z".repeat(200), "z".repeat(201)];
  for (const value of spellings) {
    for (const [field, matcher] of [["appId", AppId], ["domain", Slug], ["snapshot", OperationKey]] as const) {
      const attempt = () => reviewLayoutHistory({
        ...baseInput, [field]: value, windows: [{ ...row, [field]: value }],
      } as LayoutHistoryInput);
      if (matcher.safeParse(value).success) expect(attempt).not.toThrow();
      else expect(attempt).toThrow();
    }
  }
});
