import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { scheduleMcpReadGroups } from "../src/index.js";

describe("waves of approved groups", () => {
  it("preserves serial order, places a bound on concurrent reads and never splits a group", () => {
    expect(scheduleMcpReadGroups([3, 2, 3])).toEqual({
      peakGroups: 1, peakReads: 3, waves: [
        { groups: [0], reads: 3 }, { groups: [1], reads: 2 }, { groups: [2], reads: 3 },
      ],
    });
    expect(scheduleMcpReadGroups([3, 2, 3], { maxInFlightReads: 2 })).toBeUndefined();
    expect(scheduleMcpReadGroups([3, 3, 2, 2], { maxParallelGroups: 2, maxInFlightReads: 5 }))
      .toMatchObject({ peakGroups: 2, peakReads: 5, waves: [{ reads: 5 }, { reads: 5 }] });
    expect(scheduleMcpReadGroups([3, 3, 3], { maxParallelGroups: 3, maxInFlightReads: 5 })?.waves).toHaveLength(3);
    expect(scheduleMcpReadGroups([3, 3, 3, 3], { maxParallelGroups: 3 }))
      .toMatchObject({ peakGroups: 2, peakReads: 6, waves: [{ reads: 6 }, { reads: 6 }] });
  });

  it("rejects malformed or impossible sizes and unknown limits before consulting accessors", () => {
    let calls = 0;
    const sparse: number[] = new Array(2);
    const getter = Object.defineProperty([2], "0", { get() { calls++; return 3; } });
    const options = { get maxParallelGroups() { calls++; return 1; } };
    for (const bad of [[], [1], [0], [4], [2, 2.5], [NaN], Array(22).fill(3), sparse, getter]) {
      expect(() => scheduleMcpReadGroups(bad)).toThrow(TypeError);
    }
    for (const bad of [{ maxParallelGroups: 4 }, { maxParallelGroups: 0 }, { maxInFlightReads: 10 },
      { maxInFlightReads: 1 }, { maxInFlightReads: 2.5 }, options, { typo: 1 }, null, [], { [Symbol()]: 1 }]) {
      expect(() => scheduleMcpReadGroups([2], bad as object)).toThrow(TypeError);
    }
    expect(calls).toBe(0);
  });
});

// Independent shortest path over all allowable single-wave shapes, then
// tighten both limits independently. No use of the balanced construction.
const memo = new Map<number, number>();
function steps(p: number, t: number, groups: number, reads: number): number {
  if (!p && !t) return 0;
  const key = ((p * 32 + t) * 4 + groups) * 10 + reads;
  if (memo.has(key)) return memo.get(key)!;
  let best = Infinity;
  for (let i = 0; i <= Math.min(p, groups); i++) for (let j = 0; j <= Math.min(t, groups - i); j++) {
    if (!(i + j) || 2 * i + 3 * j > reads) continue;
    best = Math.min(best, 1 + steps(p - i, t - j, groups, reads));
  }
  memo.set(key, best);
  return best;
}
it("attains minimum waves, peak reads and peak groups for every supported shape under every pair of limits", () => {
  const digest = createHash("sha256");
  let cases = 0, impossible = 0, schedules = 0, strict = 0;
  for (let pairs = 0; pairs <= 32; pairs++) for (let triples = 0; 2 * pairs + 3 * triples <= 64; triples++) {
    if (!(pairs + triples)) continue;
    const sizes = [...Array<number>(pairs).fill(2), ...Array<number>(triples).fill(3)];
    for (let g = 1; g <= 3; g++) for (let r = 2; r <= 9; r++) {
      const waves = steps(pairs, triples, g, r);
      let peak = r, count = g;
      while (peak > 2 && steps(pairs, triples, g, peak - 1) === waves) peak--;
      while (count > 1 && steps(pairs, triples, count - 1, peak) === waves) count--;
      cases++;
      if (!Number.isFinite(waves)) impossible++;
      else if (waves > Math.max(Math.ceil(sizes.length / g), Math.ceil((2 * pairs + 3 * triples) / r))) strict++;
      for (const input of [sizes, [...sizes].reverse(), sizes.slice(triples).concat(sizes.slice(0, triples))]) {
        const plan = scheduleMcpReadGroups(input, { maxParallelGroups: g, maxInFlightReads: r });
        if (waves === Infinity) {
          if (plan !== undefined) throw Error("Expected no solution");
          continue;
        }
        schedules++;
        if (!plan || plan.waves.length !== waves || plan.peakReads !== peak || plan.peakGroups !== count ||
            Math.max(...plan.waves.map(w => w.reads)) !== peak ||
            Math.max(...plan.waves.map(w => w.groups.length)) !== count ||
            plan.waves.some(w => !w.groups.length || w.groups.reduce((s, j) => s + input[j]!, 0) !== w.reads) ||
            plan.waves.flatMap(w => w.groups).sort((a, b) => a - b).some((x, j) => x !== j) ||
            plan.waves.reduce((s, w) => s + w.groups.length, 0) !== input.length) {
          throw Error("Invalid schedule " + [pairs, triples, g, r].join("/"));
        }
      }
      digest.update([pairs, triples, g, r, ...(Number.isFinite(waves) ? [waves, peak, count] : [0, 0, 0])].join(",") + "\n");
    }
  }
  expect(strict).toBeGreaterThan(0);
  if (process.env.MCP_WAVE_AUDIT === "1") console.log("MCP_READ_WAVES " + JSON.stringify({
    cases, impossible, schedules, strict, digest: digest.digest("hex"),
  }));
});
