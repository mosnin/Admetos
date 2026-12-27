import { expect, it } from "vitest";
import fc from "fast-check";
import { address } from "../src/geometry.js";
import { indexRangePages, type RangePageSource } from "../src/range-pages.js";
import {
  minimizeRangePeak, indexRangeLoads, planRangeGrowth, type GrowthWindow, type RangeSample,
  type PeakReview, type GrowthReview, type WeightRun,
} from "../src/ranges.js";

function sample(xs: number[]): RangeSample {
  return { appId: "demo", domain: "signals", snapshot: "closed", prefix: "",
           records: xs.length, units: xs.reduce((a,b) => a+b, 0) };
}
function runs(xs: number[]) {
  return xs.map(weight => ({ records: 1, weight }));
}
const basic = (xs: number[], pageSize = 2, cachePages = 0): RangePageSource => ({
  pageSize, cachePages, read: (i, n) => xs.slice(i,i+n),
});

it("reuses a run observation across budgets without consuming it twice", () => {
  const xs = [3,3,1,1,1,4,5,5,5,5];
  const s = sample(xs);
  const values = runs(xs);
  let count = 0;
  function* once() { for (const row of values) { count++; yield row; } }
  const index = indexRangeLoads(s, once());
  values[0]!.weight = 40;
  expect(index).toMatchObject({ sample: s, runs: 4, largest: 5 });
  expect(Object.isFrozen(index)).toBe(true);
  for (const k of [1, 3, 2, 10, 10]) {
    expect(projection(index.minimizePeak(k))).toEqual(projection(minimizeRangePeak(s, k, runs(xs))));
  }
  expect(count).toBe(xs.length);
  expect(() => index.minimizePeak(0)).toThrow(RangeError);
  expect(() => index.minimizePeak(65537)).toThrow(RangeError);
});

function projection(review: PeakReview | GrowthReview) {
  const { bind: _, ...visible } = review;
  return visible;
}

it("has identical decisions, prices and witnesses at mixed page and cache sizes", () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: 1, max: 23 }), { minLength: 2, maxLength: 70 }),
    fc.nat(), fc.nat(), fc.nat(), fc.nat(), fc.nat(),
    (xs, size, cache, a, b, c) => {
      const s = sample(xs);
      const split = a % xs.length;
      const k = 2 + b % xs.length;
      const window: GrowthWindow = {
        current: { appId: "demo", rangeVersion: 1, prefix: "", boundaries: [{ home: 12345 }] },
        occupancy: [xs.slice(0, split), xs.slice(split)].map(list => ({
          records: list.length, units: list.reduce((x,y) => x+y, 0),
        })),
        maxPositions: k, maxAffectedRecords: c % (xs.length+1),
      };
      const pageSize = 2**(size%6);
      const page = indexRangePages(s, basic(xs,pageSize,cache%4));
      const one = runs(xs);
      const merged: WeightRun[] = [];
      for (const weight of xs) {
        const old = merged.at(-1);
        if (old?.weight === weight) merged[merged.length-1] = { weight, records: old.records+1 };
        else merged.push({ weight, records: 1 });
      }
      const index = indexRangeLoads(s,merged);
      expect(page.largest).toBe(Math.max(...xs));
      expect(page.runs).toBe(merged.length);
      const free = projection(minimizeRangePeak(s,k,one));
      expect(projection(index.minimizePeak(k))).toEqual(free);
      expect(projection(page.minimizePeak(k))).toEqual(free);
      const fixed = projection(planRangeGrowth(s,window,one));
      expect(projection(index.planGrowth(window))).toEqual(fixed);
      expect(projection(page.planGrowth(window))).toEqual(fixed);
      const stats = page.stats();
      expect(stats.pages).toBe(Math.ceil(xs.length/pageSize));
      expect(stats.directoryBytes).toBe(stats.pages*40+8);
      expect(stats.cachedBytes).toBeLessThanOrEqual(stats.cacheLimitBytes);
      expect(stats.cachedPages).toBeLessThanOrEqual(cache%4);
    }), { numRuns: 400, seed: 41427 });
});

it("checks exact order on reread, discards invalid indexes and keeps verified pages private", () => {
  const xs = [1,2,3,4,5,6,7];
  const s = sample(xs);
  const index = indexRangePages(s,basic(xs, 4));
  const correct = projection(index.minimizePeak(3));
  expect(index.stats()).toMatchObject({ hits: 0, failed: false, cachedBytes: 0 });
  xs[0] = 2;
  xs[1] = 1;
  expect(() => index.minimizePeak(3)).toThrow("Weight page changed");
  expect(index.stats()).toMatchObject({ failed: true, cachedPages: 0 });
  xs[0] = 1;
  xs[1] = 2;
  expect(() => index.minimizePeak(3)).toThrow("index unavailable");
  const cached = indexRangePages(s,basic(xs, 4, 2));
  expect(projection(cached.minimizePeak(3))).toEqual(correct);
  expect(cached.stats()).toMatchObject({ cachedPages: 2, cachedBytes: 56, rereads: 2 });
  // Cached original values remain tied to this observation, even during later changes outside it.
  xs.fill(0);
  expect(projection(cached.minimizePeak(3))).toEqual(correct);
  expect(cached.stats().hits).toBeGreaterThan(0);
});

it("checks a closed page before use, while preserving exact totals and the final partial page", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const xs = [max-9, 2, 2, 2, 3];
  const s = sample(xs);
  for (const width of [1, 2, 4, 8, 65536]) {
    const page = indexRangePages(s, basic(xs,width,1));
    for (const k of [1,2,3,4,5]) {
      expect(projection(page.minimizePeak(k))).toEqual(projection(minimizeRangePeak(s,k,runs(xs))));
    }
  }
  expect(() => indexRangePages(s,basic([...xs.slice(0,4),4]))).toThrow();
  expect(() => indexRangePages(s,basic([...xs.slice(0,4),2]))).toThrow();
  expect(() => indexRangePages(s,basic(xs.slice(0,3)))).toThrow();
  for (const value of [NaN,0,-1,1.5,max+1]) {
    expect(() => indexRangePages(s,basic([value,...xs.slice(1)]))).toThrow();
  }
  let reads = 0;
  const read = () => { reads++; return xs; };
  for (const pageSize of [3, 2.5, 0, 131072, 2**32+1]) {
    expect(() => indexRangePages(s,{pageSize,read})).toThrow(RangeError);
  }
  for (const cachePages of [-1, 8193, 0.1, 65]) {
    expect(() => indexRangePages(s,{cachePages,pageSize:65536,read})).toThrow(RangeError);
  }
  expect(() => indexRangePages({ ...s,records:2**20+1 },{pageSize:1,read})).toThrow(RangeError);
  expect(reads).toBe(0);
});

it("needs no more page access to bind a reviewed cut, including after an I/O failure", () => {
  const xs = [1,1,1,1];
  const s = sample(xs);
  let live = true;
  const index = indexRangePages(s,{ ...basic(xs), read(i,n) {
    if (!live) throw new Error("offline");
    return xs.slice(i,i+n);
  } });
  const review = index.minimizePeak(2);
  live = false;
  expect(() => index.minimizePeak(3)).toThrow("offline");
  expect(index.stats().failed).toBe(true);
  const point = (i: number) => ({ ...address("org_example1","urn:admetos:demo:profile:"+i), units: 1 });
  const previous = point(136335), next = point(165658);
  expect(review.bind(s,[{rank:2,unitsBefore:2,previous,next}]).boundaries)
    .toEqual([{home:next.home,orgId:next.orgId,subject:next.subject}]);
});
