import { expect, it } from "vitest";
import fc from "fast-check";
import { WorkloadReport, WorkloadWindow, workloadSurvey, type WorkloadOptions, type WorkloadSurvey } from "../src/layouts.js";
import { geometry, HOME_BITS, type Geometry } from "../src/geometry.js";
import { capacitySurvey } from "../src/capacity.js";
import fixtures from "../../../docs/sdk/v1/interop.json";

type Row = [number, ...number[]];
const space = 2 ** HOME_BITS;
const mid = space / 2;
const position = (h: number) => h.toString(2).padStart(HOME_BITS, "0");

function options(g: Geometry, rows: Row[], caps: number[]): WorkloadOptions {
  return {
    windowVersion: 1, appId: "demo", domain: "production", snapshot: "source-004", start: 10, end: 20, layout: g.layout,
    expectedHomes: rows.length, maxNewSplits: 4096,
    metrics: caps.map((capacity, i) => ({
      name: "resource_" + i, capacity, expectedUnits: rows.reduce((n, r) => n + r[i+1]!, 0),
    })),
  };
}

function fragment(survey: WorkloadSurvey, rows: Row[], prefix = "") {
  const part = survey.partition(prefix);
  for (const [home, ...quantities] of rows) if (position(home).startsWith(prefix)) part.add(home, quantities);
  return part.finish();
}

function peaks(g: Geometry, rows: Row[], dimensions: number) {
  const counts = new Map<string, number[]>();
  for (const [home, ...quantities] of rows) {
    const cell = g.cell(home);
    const previous = counts.get(cell) ?? Array(dimensions).fill(0);
    counts.set(cell, quantities.map((n, i) => n + previous[i]!));
  }
  return Array.from({ length: dimensions }, (_, i) => Math.max(0, ...[...counts.values()].map((v) => v[i]!)));
}

it("reproduces the joint wire study across independent workers and a held application revision", async () => {
  const fixture = (name: string) => fixtures.contracts.find((row) => row.name === name)!.value;
  const window = WorkloadWindow.parse(fixture("joint demand interval"));
  const a = await workloadSurvey(window);
  const b = await workloadSurvey(structuredClone(window));
  const rows: Row[] = [[0, 4, 1], [mid, 4, 2]];
  const root = fragment(a, rows);
  expect(root).toEqual(fixture("two complete demand columns"));
  expect(a.combine(fragment(a, rows, "0"), fragment(b, rows, "1"))).toEqual(root);
  expect(a.review([root])).toMatchObject({
    kind: "review", expectedRevision: 8,
    proposed: { layout: { depth: 1, splits: [], revision: 9 } },
    stats: { metrics: [{ peakBefore: 8, peakAfter: 4 }, { peakBefore: 3, peakAfter: 2 }] },
  });
  expect(window.layout.revision).toBe(8);
  expect(Object.isFrozen(root.peakAfter)).toBe(true);
});

it("compares joint peaks and the minimum cut with every binary partition of eight homes", async () => {
  type Interval = [number, number];
  const cuts = (a: number, b: number): Interval[][] => {
    if (a + 1 === b) return [[[a, b]]];
    const m = (a+b)/2;
    return [[[a, b]], ...cuts(a, m).flatMap((x) => cuts(m, b).map((y) => [...x, ...y]))];
  };
  const choices = cuts(0, 8).sort((x, y) => x.length - y.length);
  expect(choices).toHaveLength(26);
  const original = geometry({ geometryVersion: 1, depth: HOME_BITS - 3, revision: 9, splits: [] });
  const cache = new Map<number, WorkloadSurvey>();
  const histogram = Array(9).fill(0);
  for (let pattern = 0; pattern < 4 ** 8; pattern++) {
    const x = [0], y = [0], rows: Row[] = [];
    for (let i = 0; i < 8; i++) {
      const digit = (pattern >>> (2*i)) & 3;
      const a = [0,2,0,1][digit]!, b = [0,0,2,1][digit]!;
      x.push(x[i]! + a);
      y.push(y[i]! + b);
      if (a || b) rows.push([64 + i, a, b]);
    }
    const id = (rows.length * 17 + x[8]!) * 17 + y[8]!;
    if (!cache.has(id)) cache.set(id, await workloadSurvey(options(original, rows, [4, 4])));
    const survey = cache.get(id)!;
    const best = choices.find((cut) => cut.every(([i, j]) => x[j]!-x[i]! <= 4 && y[j]!-y[i]! <= 4))!;
    const result = survey.review([fragment(survey, rows)]);
    if (result.kind === "hold") throw new Error("unexpected hold " + pattern);
    const g = result.kind === "review" ? result.proposed : original;
    const stats = result.stats;
    if (stats.requiredSplits !== best.length-1 || g.cellCount !== original.cellCount+best.length-1 ||
        stats.metrics[0]!.peakBefore !== x[8] || stats.metrics[1]!.peakBefore !== y[8] ||
        stats.metrics[0]!.peakAfter !== Math.max(...best.map(([i, j]) => x[j]!-x[i]!)) ||
        stats.metrics[1]!.peakAfter !== Math.max(...best.map(([i, j]) => y[j]!-y[i]!)) ||
        best.some(([i,j]) => g.cell(i+64) !== g.cell(j+63) || g.cell(i+64).length !== HOME_BITS - Math.log2(j-i))) {
      throw new Error("wrong joint refinement at " + pattern);
    }
    histogram[best.length]++;
  }
  expect(histogram.slice(1)).toEqual([2671, 23573, 30456, 8836, 0, 0, 0, 0]);
}, 45_000);

it("merges arbitrary complete cuts including empty ranges and preserves the measured peaks", async () => {
  const g = geometry().split("").split("0").split("01");
  const coverage = ["000", "001", "01", "10", "1100", "1101", "111"];
  await fc.assert(fc.asyncProperty(
    fc.uniqueArray(fc.tuple(fc.integer({ min: 0, max: space-1 }), fc.integer({ min: 1, max: 6 }),
      fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 8 })), { selector: (row) => row[0], maxLength: 100 }),
    async (rows) => {
      rows.sort((a,b) => a[0]-b[0]);
      const survey = await workloadSurvey(options(g, rows, [10, 9, 8]));
      const root = fragment(survey, rows);
      const parts = coverage.map((p) => JSON.parse(JSON.stringify(fragment(survey, rows, p))) as WorkloadReport);
      const [a,b,c,d,e,f,h] = parts as [WorkloadReport, WorkloadReport, WorkloadReport,
        WorkloadReport, WorkloadReport, WorkloadReport, WorkloadReport];
      const { combine } = survey;
      const merged = combine(combine(combine(a,b),c), combine(d, combine(combine(e,f),h)));
      expect(merged).toEqual(root);
      const plan = survey.review(parts);
      if (plan.kind === "hold") throw new Error(plan.reason);
      const next = plan.kind === "fits" ? g : plan.proposed;
      expect(peaks(g, rows, 3)).toEqual(root.peakBefore);
      expect(peaks(next, rows, 3)).toEqual(root.peakAfter);
      expect(next.cellCount).toEqual(g.cellCount + root.requiredSplits);
      for (const [home] of rows) expect(next.cell(home).startsWith(g.cell(home))).toBe(true);
    }), { numRuns: 200, seed: 20261226 });
}, 20_000);

it("agrees with the original scalar planner including terminal homes and over-budget cases", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 8 }), { maxLength: 75 }),
    fc.integer({ min: 0, max: 120 }), fc.integer({ min: 1, max: 12 }), async (weights, budget, cap) => {
      const rows = weights.map((v,i): Row => [i * 80123, v]).filter((r) => r[1]! > 0);
      const g = geometry().split("").split("1");
      const input = { ...options(g, rows, [cap]), maxNewSplits: budget };
      const one = capacitySurvey(g, { capacity: cap, expectedUnits: input.metrics[0]!.expectedUnits,
        maxNewSplits: budget, expectedHomes: input.expectedHomes });
      for (const row of rows) one.add(row[0], row[1]!);
      const expected = one.finish();
      const many = await workloadSurvey(input);
      const observed = many.review(["0", "1"].map((p) => fragment(many, rows, p)));
      expect(observed.kind).toBe(expected.kind);
      if (expected.kind === "hold") expect(observed).toMatchObject({ reason: expected.reason });
      if (expected.kind === "review" && observed.kind === "review") expect(observed.proposed.layout).toEqual(expected.proposed.layout);
      if (!("stats" in observed) || !("stats" in expected)) throw new Error("incomplete");
      const { metrics, ...stats } = observed.stats;
      expect({ ...stats, ...metrics[0] }).toMatchObject(expected.stats);
    }), { seed: 1177, numRuns: 250 });
});

it("detects a triple over limit and uses two independent constraints without adding the units", async () => {
  const rows: Row[] = [[1, 2, 0], [mid, 2, 0], [space-1, 2, 0]];
  for (const excluded of [0,1,2,-1]) {
    const selected = rows.filter((_, i) => i !== excluded);
    const survey = await workloadSurvey(options(geometry(), selected, [4,4]));
    expect(survey.review([fragment(survey, selected)]).kind).toBe(excluded < 0 ? "review" : "fits");
  }
});

it("requires an exact cover even when two ranges have equal totals or one is empty", async () => {
  const rows: Row[] = [[0, 1], [mid, 1]];
  const survey = await workloadSurvey(options(geometry(), rows, [2]));
  const l = fragment(survey, rows, "0"), r = fragment(survey, rows, "1");
  for (const bad of [[r,l], [l,l], [l,r,r], [l,fragment(survey, rows, "11")],
    [fragment(survey, rows, "00"),l]]) expect(() => survey.review(bad)).toThrow(RangeError);
  expect(() => survey.combine(r,l)).toThrow(RangeError);
  expect(() => survey.combine(l,fragment(survey, rows, "10"))).toThrow(RangeError);
  const collector = survey.collect();
  collector.add(l);
  expect(() => collector.add(l)).toThrow();
  expect(() => collector.finish()).toThrow(/closed/);
  expect(survey.review([l])).toMatchObject({ kind: "hold", reason: "incomplete", homes: 1, units: [1] });
  const leftOnly = await workloadSurvey(options(geometry(), [rows[0]!], [2]));
  expect(leftOnly.review([fragment(leftOnly, rows, "0")])).toMatchObject({ reason: "incomplete" });
  expect(leftOnly.review([fragment(leftOnly, rows, "0"), fragment(leftOnly, [], "1")]).kind).toBe("fits");
  expect(survey.review([fragment(survey, [[0, 1], [1, 2]])])).toMatchObject({ reason: "incomplete" });
  const empty = await workloadSurvey(options(geometry(), [], [1]));
  expect(empty.review([])).toMatchObject({ reason: "incomplete" });
  expect(empty.review([empty.partition().finish()]).kind).toBe("fits");
});

it("rejects a foreign survey or incompatible reports and binds the normalized layout", async () => {
  const rows: Row[] = [[0, 3, 1], [mid, 3, 2]];
  const g = geometry().split("").split("1").split("0");
  const opts = options(g, rows, [3,4]);
  const s = await workloadSurvey(opts);
  const other = await workloadSurvey({ ...opts, layout: { ...g.layout, splits: [...g.layout.splits].reverse() } });
  expect(s.windowHash).toBe(other.windowHash);
  const root = fragment(s, rows);
  for (const change of [{ start: 1 }, { end: 21 }, { domain: "staging" }, { appId: "notes" }, { snapshot: "different" },
    { layout: { ...g.layout, revision: 7 } }, { metrics: [...opts.metrics].reverse() }, { maxNewSplits: 4 }]) {
    const variant = await workloadSurvey({ ...opts, ...change });
    expect(() => variant.review([root])).toThrow();
  }
  const few = await workloadSurvey(options(geometry(), rows, [3,4]));
  const a = fragment(few, rows);
  for (const change of [{ units: [6] }, { peakAfter: [1,2] }, { splits: null }, { splits: ["1"] },
    { examples: [0], overloadedHomes: 1 }, { peakBefore: [4,3] }, { splits: [""], requiredSplits: 3 }]) {
    expect(() => few.review([{ ...a, ...change }])).toThrow();
  }
  expect(() => s.review([{ ...root, requiredSplits: 1, splits: [""] }])).toThrow();
});

it("bounds diagnostics, stops on arithmetic or row errors and never suggests a partial application", async () => {
  const rows: Row[] = Array.from({ length: 15 }, (_, i) => [i, 10, 0]);
  const s = await workloadSurvey(options(geometry(), rows, [5,1]));
  const r = fragment(s, rows);
  expect(r.examples).toEqual([0,1,2,3,4,5,6,7]);
  expect(s.review([r])).toMatchObject({ kind: "hold", reason: "overloaded_home", stats: { overloadedHomes: 15 } });
  const finite = await workloadSurvey({ ...options(geometry(), rows, [10,1]), maxNewSplits: 1 });
  const cut = fragment(finite, rows);
  expect(cut.splits).toBeNull();
  expect(finite.review([cut])).toMatchObject({ kind: "hold", reason: "change_limit" });
  const exhausted = await workloadSurvey({ ...options(geometry(), rows, [10,1]),
    layout: { ...geometry().layout, revision: Number.MAX_SAFE_INTEGER } });
  expect(exhausted.review([fragment(exhausted, rows)])).toMatchObject({ kind: "hold", reason: "layout_limit" });
  for (const [h, ...q] of [[0,1,1], [1,1,1], [2,1], [2,0,0], [2,-1,5], [2,1.5,1], [mid,1,1],
    [3, Number.MAX_SAFE_INTEGER, 1]] as Row[]) {
    const part = s.partition("0");
    part.add(1, [1,1]);
    expect(() => { part.add(h,q); part.finish(); }).toThrow();
    expect(() => part.finish()).toThrow(/closed/);
  }
  const a = fragment(s, [[0, Number.MAX_SAFE_INTEGER, 0]], "0");
  const b = fragment(s, [[mid, 1, 0]], "1");
  expect(() => s.combine(a,b)).toThrow(/safe integer/);
  const terminal = s.partition(position(space-1));
  terminal.add(space-1, [1,2]);
  expect(WorkloadReport.parse(terminal.finish())).toMatchObject({ homes: 1, overloadedHomes: 1, requiredSplits: 0 });
  expect(() => terminal.finish()).toThrow(/closed/);
  expect(() => s.partition("2")).toThrow();
});
