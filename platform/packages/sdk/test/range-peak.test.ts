import { describe, expect, it } from "vitest";
import { address } from "../src/geometry.js";
import { minimizeRangePeak, rangeDirectory, type RangeSample, type RecordLoad, type WeightRun } from "../src/ranges.js";

const scope = (records: number, units = records): RangeSample =>
  ({ appId: "demo", domain: "private", prefix: "", snapshot: "version-1", units, records });
const loads = (values: number[]) => values.map(weight => ({ records: 1, weight }));
function solve(values: number[], k: number) {
  return minimizeRangePeak(scope(values.length, values.reduce((a,b)=>a+b)), k, loads(values));
}
const row = (id: number, units: number): RecordLoad =>
  ({ ...address("org_example1", "urn:admetos:demo:profile:"+id), units });

function search(weights: number[], k: number) {
  let best = Infinity, positions = Infinity;
  for (let mask = 0; mask < 2**(weights.length - 1); mask++) {
    const totals: number[] = [0];
    for (let i = 0; i < weights.length; i++) {
      if (i && (mask & 1 << (i-1))) totals.push(0);
      totals[totals.length-1]! += weights[i]!;
    }
    if (totals.length > k) continue;
    const peak = Math.max(...totals);
    if (peak < best || peak === best && totals.length < positions) { best = peak; positions = totals.length; }
  }
  return { peak: best, positions };
}

describe("minimizeRangePeak", () => {
  it("keeps the distinction between closest ranks and smallest peak", () => {
    expect(solve([2,3,3,2],3).loads.map(l=>l.units)).toEqual([5,5]);
    expect(solve([4,4,1],3).loads.map(l=>l.units)).toEqual([4,4,1]);
    expect(solve([4,1,3,3,2],4).loads.map(l=>l.units)).toEqual([4,4,3,2]);
    expect(solve([5,2,3,4,1],3).loads.map(l=>l.units)).toEqual([5,5,5]);
    expect(solve([5,2,4,3,1],3).peak).toBeGreaterThan(5);
    expect(solve([5],10)).toMatchObject({
      peak: 5, loads: [{ records: 1, units: 5 }],
      rejected: { limit: 4, positions: 0, covered: { records: 0, units: 0 }, nextWeight: 5 },
    });
  });

  it("agrees with every ordered cut and a separate prefix simulation for one less unit", () => {
    let state = 73;
    const word = () => state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    for (let i=0; i<400; i++) {
      const values = Array.from({ length: 1 + word()%9 }, () => 1 + word()%7);
      if (i % 10 === 0) values[0] = Number.MAX_SAFE_INTEGER - values.slice(1).reduce((a,b) => a+b,0);
      const k = 1 + word()%10;
      const plan = solve(values,k);
      expect({ peak: plan.peak, positions: plan.loads.length }).toEqual(search(values,k));
      for (const limit of [plan.peak,plan.peak-1]) {
        let index = 0, units = 0;
        const loads = [];
        while (index < values.length && loads.length < k && values[index]! <= limit) {
          let sum = 0, records = 0;
          while (index < values.length && values[index]! <= limit - sum) {
            sum += values[index++]!;
            records++;
          }
          units += sum;
          loads.push({ records, units: sum });
        }
        if (limit === plan.peak) expect(loads).toEqual(plan.loads);
        else expect(plan.rejected).toEqual({
          limit, positions: loads.length, covered: { records:index, units }, nextWeight:values[index],
        });
      }
    }
  });

  it("does not expand equal runs or round a large rank or weight", () => {
    const n = Number.MAX_SAFE_INTEGER;
    const plan = minimizeRangePeak(scope(n), 2, [{ records: n-30, weight: 1 }, { records:30, weight:1 }]);
    expect(plan.peak).toBe(2**52);
    expect(plan.runs).toBe(1);
    expect(plan.boundaries[0]).toEqual({ rank:2**52, unitsBefore:2**52, previousWeight:1, nextWeight:1 });
    const small = minimizeRangePeak(scope(1_000_000_001),4096,[{records:1_000_000_001,weight:1}]);
    expect(small.peak).toBe(244141);
    expect(small.loads).toHaveLength(4096);
    expect(small.rejected.covered.records).toBe(244140 * 4096);
    const big = minimizeRangePeak(scope(3,n), 2, [{ records:2,weight:2**51 }, { records:1,weight:2**52-1 }]);
    expect(big.peak).toBe(2**52);
    expect(() => minimizeRangePeak(scope(2,n), 2, [{ records:2,weight:2**52 }])).toThrow();
  });

  it("binds sampled neighbors to a verified private partition", () => {
    const rows = [row(195558, 2), row(136335, 2), row(165658, 3), row(29029, 1)];
    const plan = solve(rows.map(r=>r.units),4);
    const evidence = plan.boundaries.map(({ rank,unitsBefore }) =>
      ({ rank,unitsBefore,previous:rows[rank-1]!,next:rows[rank]! }));
    const output = plan.bind(plan.sample,evidence);
    const map = rangeDirectory(output);
    expect(rows.map(map.locate)).toEqual([0,1,2,3]);
    expect(output.boundaries[0]).toEqual({ home: rows[1]!.home });
    expect(Object.isFrozen(output.boundaries[1])).toBe(true);
    expect(Object.isFrozen(plan.rejected.covered)).toBe(true);
    expect(() => plan.bind({ ...plan.sample, snapshot:"other" },evidence)).toThrow();
    const bad = rows[0]!;
    const first = evidence[0]!;
    const midway = { ...evidence[1]!, previous: bad };
    for (const input of [[], [...evidence,first], evidence.slice(1), [first,first], [first,midway,...evidence.slice(2)]]) {
      expect(() => plan.bind(plan.sample,input)).toThrow();
    }
    for (const patch of [
      { rank: 999 }, { unitsBefore: 1 }, { previous:first.next, next:first.previous },
      { previous:{...bad, home:100} }, { next:{...first.next,units:4} },
      { previous:{...address("org","urn:admetos:other:profile:9"),units:2} },
    ]) expect(() => plan.bind(plan.sample,[{ ...first,...patch }, ...evidence.slice(1)])).toThrow();
  });

  it("refuses malformed, incomplete and excessive sequences", () => {
    for (const input of [[], loads([1]), loads([1,0]), loads([1,3]), loads([2,NaN]),
      [{ records:0,weight:2 }], [{ records:2,weight:1.2 }], [{ records:3,weight:1 }]]) {
      expect(() => minimizeRangePeak(scope(2),2,input)).toThrow();
    }
    const stream = function* (): Iterable<WeightRun> {
      const run = { records:1,weight:1 };
      for (;;) yield run;
    };
    expect(() => minimizeRangePeak(scope(2**21+1), 4, stream())).toThrow(/excessive/);
    for (const k of [0,1.01,65537,Infinity]) expect(() => solve([1,1],k)).toThrow();
  });
});
