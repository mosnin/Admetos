import { describe, expect, it } from "vitest";
import { address, homeOf } from "../src/geometry.js";
import {
  rangeDirectory, rangeSurvey, type HomeLoad, type RangeBoundary, type RangeLoad,
  type RangePartition, type RangePlan, type RangeSample, type RecordLoad,
} from "../src/ranges.js";

const subject = (row: number, orgId = "org_example1") => address(orgId, "urn:admetos:demo:profile:" + row);
const colliding = [136335, 165658, 29029].map(id => subject(id));
const sameHome = colliding[0]!.home;
const cross = [subject(200573, "org_水"), subject(200486, "org_💡")];
const two = [subject(195558), subject(200003, "org_水")];
const prefix = (home: number) => home.toString(2).padStart(24, "0");
const partition = (boundaries: RangeBoundary[], prefix = ""): RangePartition =>
  ({ rangeVersion: 1, appId: "demo", prefix, boundaries });
const scope = (records: number, units = records, prefix = ""): RangeSample =>
  ({ appId: "demo", domain: "primary", snapshot: "closed.1", prefix, records, units });

function groups(rows: readonly RecordLoad[]) {
  const homes: HomeLoad[] = [];
  for (const { home, units } of rows) {
    const last = homes.at(-1);
    if (home !== last?.home) homes.push({ home, units, records: 1 });
    else homes[homes.length - 1] = { home, units: last.units + units, records: last.records + 1 };
  }
  return homes;
}

/** Independent direct search, including rank zero and the end. */
function direct(rows: readonly RangeLoad[], n: number) {
  let total = 0n;
  const weights = [0n];
  const records = [0];
  for (const row of rows) {
    weights.push(total += BigInt(row.units));
    records.push(records.at(-1)! + row.records);
  }
  const chosen = [0];
  let err = 0n;
  for (let j = 1; j < n; j++) {
    let best = 0, bestError = total * BigInt(n);
    for (let k = 0; k <= rows.length; k++) {
      const delta = weights[k]! * BigInt(n) - total * BigInt(j);
      const distance = delta < 0n ? -delta : delta;
      if (distance < bestError) { best = k; bestError = distance; }
    }
    if (bestError > err) err = bestError;
    if (chosen.at(-1) !== best) chosen.push(best);
  }
  if (chosen.at(-1) !== rows.length) chosen.push(rows.length);
  const loads = chosen.slice(1).map((b, i) => {
    const a = chosen[i]!;
    return { records: records[b]! - records[a]!, units: Number(weights[b]! - weights[a]!) };
  });
  return { loads, peak: Math.max(...loads.map(l => l.units)), maximumError: Number((err + BigInt(n - 1)) / BigInt(n)) };
}

function verify(plan: RangePlan, items: readonly RangeLoad[], rows: readonly RecordLoad[]) {
  const ref = direct(items, plan.requested);
  expect(plan).toMatchObject(ref);
  const d = rangeDirectory(JSON.parse(JSON.stringify(plan.partition)));
  const loads = Array.from({ length: d.size }, () => ({ records: 0, units: 0 }));
  for (const row of rows) {
    const item = loads[d.locate(row)]!;
    item.records++;
    item.units += row.units;
  }
  expect(loads).toEqual(ref.loads);
  expect(plan.peakLowerBound).toBeLessThanOrEqual(ref.peak);
  const total = BigInt(plan.sample.units), k = BigInt(plan.requested);
  expect((BigInt(ref.peak) - BigInt(Math.max(...items.map(l => l.units)))) * k <= total).toBe(true);
}

describe("private record order within unchanged homes", () => {
  it("distinguishes exact keys and routes equality to the new position", () => {
    expect(colliding.map(r => r.home)).toEqual([8010548, 8010548, 8010548]);
    expect(cross.map(r => r.home)).toEqual([16488735, 16488735]);
    expect(two.map(r => r.home)).toEqual([7701496, 7701496]);
    const boundaries = [two[1]!, { home: sameHome }, colliding[1]!, colliding[2]!, cross[1]!];
    const d = rangeDirectory(partition(boundaries));
    expect([...two, ...colliding, ...cross].map(d.locate)).toEqual([0, 1, 2, 3, 4, 4, 5]);
    boundaries.reverse();
    expect(colliding.map(d.locate)).toEqual([2, 3, 4]);
    expect(Object.isFrozen(d.partition.boundaries)).toBe(true);
    expect(d.partition.boundaries.every(b => Object.isFrozen(b))).toBe(true);
    const only = rangeDirectory(partition([colliding[1]!], prefix(sameHome)));
    expect(colliding.map(only.locate)).toEqual([0, 1, 1]); // third key absent from the partition
    expect(() => only.locate(two[0]!)).toThrow();
    expect(() => d.locate({ ...two[0]!, home: sameHome })).toThrow();
    expect(() => d.locate(address("org", "urn:admetos:other:profile:1"))).toThrow();
  });

  it("checks the entire partition before serving a point", () => {
    const p = colliding[1]!;
    for (const input of [
      null, {}, { ...partition([]), rangeVersion: 2 }, { ...partition([]), extra: true },
      { ...partition([]), appId: "..." }, partition([], "01x"), partition([], "0".repeat(25)),
      partition([{ home: 0 }]), partition([{ home: 2 ** 24 }]), partition([p, p]),
      partition([p, { home: p.home }]), partition([p], "1"), partition([{ home: sameHome }], prefix(sameHome)),
      partition([{ ...p, home: 2 }]), partition([address("ab", "urn:admetos:other:profile:1")]),
      { ...partition([]), boundaries: new Array(65_536) }, partition(new Array(1)),
      { ...partition([]), boundaries: [{ home: 2, subject: null }] },
      { ...partition([]), boundaries: [{ home: 2, orgId: "org" }] },
    ]) expect(() => rangeDirectory(input as RangePartition)).toThrow();
  });

  it("separates a whole hot home but retains a single record as an indivisible load", () => {
    const sample = scope(3, 3, prefix(sameHome));
    const survey = rangeSurvey(sample, 3, [{ home: sameHome, records: 3, units: 3 }]);
    expect(survey.whole.loads).toEqual([{ records: 3, units: 3 }]);
    const exact = survey.refine(sample, colliding.map(p => ({ ...p, units: 1 })));
    expect(exact.peak).toBe(1);
    expect(exact.partition.boundaries).toEqual(colliding.slice(1));
    const one = scope(1, Number.MAX_SAFE_INTEGER);
    const large = rangeSurvey(one, 9, [{ home: sameHome, records: 1, units: one.units }]);
    expect(large.detail).toEqual([]);
    expect(large.refine(one, [])).toMatchObject({ loads: [{ units: one.units, records: 1 }], peakLowerBound: one.units });
    expect(() => rangeSurvey(one, 65_537, [])).toThrow();
  });

  it("matches a search over every cut rank, including ties, counts larger than the population and large integer targets", () => {
    const points = [...two, ...colliding, ...cross];
    let seed = 113;
    const next = () => seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    for (let round = 0; round < 360; round++) {
      const rows = points.slice(0, 1 + next() % points.length).map(point => ({
        ...point, units: round % 5 === 0 ? 1 : 1 + next() % 30,
      }));
      if (round % 7 === 0) rows[0]!.units = Number.MAX_SAFE_INTEGER - rows.slice(1).reduce((n,r) => n + r.units, 0);
      const sample = scope(rows.length, rows.reduce((a,r) => a + r.units, 0));
      const k = next() % 12 + 1;
      const homes = groups(rows);
      const survey = rangeSurvey(sample, k, homes);
      const needed = new Set(survey.detail.map(h => h.home));
      const exact = survey.refine(sample, rows.filter(r => needed.has(r.home)));
      verify(survey.whole, homes, rows);
      verify(exact, rows.map(({ units }) => ({ records: 1, units })), rows);
      expect(exact.maximumError).toBeLessThanOrEqual(survey.whole.maximumError);
    }
  });

  it("requires a consistent closed interval and a complete, uniquely ordered second pass", () => {
    const rows = colliding.map(p => ({ ...p, units: 1 }));
    const sample = scope(3), homes = groups(rows);
    const survey = rangeSurvey(sample, 2, homes);
    expect(survey.detail).toEqual(homes);
    for (const patch of [{ domain: "other" }, { prefix: "0" }, { snapshot: "closed.2" }, { appId: "other" },
                         { records: 2 }, { units: 5 }, { extra: true }]) {
      expect(() => survey.refine({ ...sample, ...patch }, rows)).toThrow();
    }
    for (const bad of [[], rows.slice(0, 2), [...rows, rows[0]!], rows.slice().reverse(),
      [rows[0]!, rows[0]!, rows[2]!], [{ ...rows[0]!, units: 2 }, ...rows.slice(1)],
      [{ ...rows[0]!, subject: two[0]!.subject }, ...rows.slice(1)], [{ ...rows[0]!, units: NaN }]]) {
      expect(() => survey.refine(sample, bad)).toThrow();
    }
    expect(survey.refine(sample, rows).partition.boundaries).toEqual([colliding[1]]);
    for (const bad of [[], [...homes, ...homes], [{ ...homes[0]!, units: 2 }], [{ ...homes[0]!, home: -1 }],
      [{ ...homes[0]!, home: 0.5 }], [{ ...homes[0]!, home: 2 ** 24 }], [{ ...homes[0]!, records: 0 }]]) {
      expect(() => rangeSurvey(sample, 2, bad)).toThrow();
    }
    expect(() => rangeSurvey(scope(0), 1, [])).toThrow();
    expect(() => rangeSurvey(scope(1, Number.MAX_SAFE_INTEGER + 1), 1, [])).toThrow();
    expect(() => rangeSurvey(scope(1), 0, [])).toThrow();
    expect(() => rangeSurvey(scope(1), 2, [{ home: 0, records: 1, units: Infinity }])).toThrow();
    expect(() => rangeSurvey(scope(3, 3, "1"), 2, homes)).toThrow();
  });

  it("keeps unknown addresses routable without a retained population", () => {
    const d = rangeDirectory(partition([{ home: 1 }, { home: 2 ** 23 }, { home: 2 ** 24 - 1 }]));
    for (let i = 0; i < 5000; i++) {
      const p = subject(i, "new org");
      const home = homeOf("new org", p.subject);
      expect(d.locate(p)).toBe(home === 0 ? 0 : home < 2 ** 23 ? 1 : home < 2 ** 24 - 1 ? 2 : 3);
    }
  });
});
