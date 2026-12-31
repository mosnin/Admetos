import { expect, it } from "vitest";
import fc from "fast-check";
import { capacitySurvey } from "../src/capacity.js";
import { geometry, HOME_BITS, type Geometry } from "../src/geometry.js";

type Row = [number, number];
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function survey(g: Geometry, rows: Row[], capacity: number, maxNewSplits = 4096) {
  const s = capacitySurvey(g, { capacity, expectedHomes: rows.length, expectedUnits: sum(rows.map((r) => r[1])), maxNewSplits });
  for (const row of rows) s.add(...row);
  return s.finish();
}

function peak(g: Geometry, rows: Row[]) {
  const map = new Map<string, number>();
  for (const [h, units] of rows) map.set(g.cell(h), (map.get(g.cell(h)) ?? 0) + units);
  return Math.max(0, ...map.values());
}

it("finds the smallest partition among all 26 cuts of eight homes for every ternary load vector", () => {
  type Leaf = [number, number];
  function partitions(lo: number, hi: number): Leaf[][] {
    const single: Leaf[][] = [[[lo, hi]]];
    if (hi - lo === 1) return single;
    const mid = (lo + hi) / 2;
    const a = partitions(lo, mid), b = partitions(mid, hi);
    return single.concat(a.flatMap((x) => b.map((y) => [...x, ...y])));
  }
  const all = partitions(0, 8).sort((a, b) => a.length - b.length);
  expect(all.length).toBe(26);
  const original = geometry({ geometryVersion: 1, depth: HOME_BITS - 3, revision: 5, splits: [] });
  let checked = 0;
  for (let i = 0; i < 3 ** 8; i++) {
    const demand = Array.from({ length: 8 }, (_, j) => Math.floor(i / 3 ** j) % 3);
    const rows = demand.map((v, i): Row => [64 + i, v]).filter((r) => r[1] > 0);
    const best = all.find((cut) => cut.every(([a, b]) => sum(demand.slice(a, b)) <= 2))!;
    const plan = survey(original, rows, 2);
    if (plan.kind === "hold") throw new Error("unexpected hold");
    const next = plan.kind === "fits" ? original : plan.proposed;
    if (next.cellCount - original.cellCount !== best.length - 1 ||
        peak(next, rows) !== plan.stats.peakAfter || plan.stats.peakAfter > 2 ||
        plan.stats.peakBefore !== sum(demand) || original.cell(63) !== next.cell(63) ||
        original.cell(72) !== next.cell(72)) throw new Error("wrong cut for " + demand);
    checked++;
  }
  expect(checked).toBe(6561);
}, 30_000);

it("refines a nonuniform cut without changing unrelated groups or the original layout", () => {
  const g = geometry().split("").split("0").split("01");
  fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 2 ** HOME_BITS - 1 }), { maxLength: 80 }), (homes) => {
    const rows = homes.sort((a, b) => a - b).map((h, i): Row => [h, (i % 5) + 1]);
    const plan = survey(g, rows, 7);
    if (plan.kind === "hold") throw new Error(plan.reason);
    const next = plan.kind === "fits" ? g : plan.proposed;
    expect(plan.stats.peakBefore).toBe(peak(g, rows));
    expect(plan.stats.peakAfter).toBe(peak(next, rows));
    expect(plan.stats.peakAfter).toBeLessThanOrEqual(7);
    expect(next.cellCount).toBe(g.cellCount + plan.stats.requiredSplits);
    expect(g.layout.revision).toBe(4);
    for (const h of homes) {
      expect(next.cell(h).startsWith(g.cell(h))).toBe(true);
      if (next.cell(h).length === g.cell(h).length) continue;
      const parent = next.cell(h).slice(0, -1);
      expect(sum(rows.filter(([k]) => next.cell(k).startsWith(parent)).map(([, v]) => v))).toBeGreaterThan(7);
    }
  }), { numRuns: 250, seed: 20261226 });
});

it("collapses uniform levels and includes the original revision for the adoption check", () => {
  const plan = survey(geometry(), [[0, 5], [2 ** 22, 4], [2 ** 23, 4], [2 ** 24 - 1, 3]], 5);
  expect(plan).toMatchObject({
    kind: "review", expectedRevision: 1, proposed: { layout: { depth: 2, revision: 2, splits: [] } },
    stats: { requiredSplits: 3, peakBefore: 16, peakAfter: 5 },
  });
  expect(survey(geometry(), [], 10)).toMatchObject({ kind: "fits", stats: { units: 0, peakAfter: 0 } });
  expect(survey(geometry(), [[0, 5]], 5)).toMatchObject({ kind: "fits" });
});

it("never advises partial moves on incomplete, impossible, over-budget or malformed evidence", () => {
  const g = geometry();
  expect(survey(g, [[1, 2], [2, 10]], 5)).toMatchObject({ kind: "hold", reason: "overloaded_home", stats: { examples: [2] } });
  expect(survey(g, [[0, 1], [1, 1]], 1, 1)).toMatchObject({ kind: "hold", reason: "change_limit", stats: { requiredSplits: 24 } });
  const make = () => capacitySurvey(g, { capacity: 10, maxNewSplits: 1, expectedHomes: 2, expectedUnits: 11 });
  const s = make();
  s.add(10, 10);
  expect(s.finish()).toMatchObject({ kind: "hold", reason: "incomplete" });
  expect(() => s.finish()).toThrow(/closed/);
  for (const bad of [[10, 1], [9, 1], [2 ** 24, 1], [11, -1], [11, 0], [11, 0.5], [11, Number.MAX_SAFE_INTEGER]] as Row[]) {
    const broken = make();
    broken.add(10, 10);
    expect(() => broken.add(...bad)).toThrow(RangeError);
    expect(() => broken.finish()).toThrow(/closed/);
  }
});
