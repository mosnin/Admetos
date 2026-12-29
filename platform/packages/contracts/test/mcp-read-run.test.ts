import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  mcpReadRunCosts, planMcpReadGroups, planMcpReadRuns, scheduleMcpReadGroups, type McpReadRunLimits,
} from "../src/index.js";
import { namesFor, remainders } from "./read-plan-oracle.js";
import { groupOracle, score } from "./read-group-oracle.js";

const wide = { maxParallelGroups: 2, maxInFlightReads: 5, maxMixedGroups: 32 };
const conflicts = [6, 1, 1, 1, 1, 1, 1];
const rows = (sizes: number[], limits: McpReadRunLimits) => mcpReadRunCosts(sizes, limits)
  .map(p => [p.requests, p.productListings, p.mixedGroups, p.waveCount, p.peakGroups, p.peakReads]);

it("keeps both listing and mixing choices at the same request count", () => {
  expect(rows(conflicts, wide)).toEqual([[4,8,2,4,1,3], [5,8,3,3,2,5], [5,9,2,3,2,5]]);
  expect(rows(conflicts, { ...wide, maxWaves: 3, maxMixedGroups: 2 })).toEqual([[5,9,2,3,2,5]]);
  expect(rows(conflicts, { ...wide, maxWaves: 3, maxProductListings: 8 })).toEqual([[5,8,3,3,2,5]]);
  expect(rows(conflicts, { ...wide, maxWaves: 3, maxProductListings: 8, maxMixedGroups: 2 })).toEqual([]);
});

it("supports hard peak limits and strictly faster wave counts at the price of more requests", () => {
  expect(rows([12], { maxParallelGroups: 2, maxInFlightReads: 4 })).toEqual([[4,4,0,4,1,3],[6,6,0,3,2,4]]);
  expect(rows([12], { maxInFlightReads: 2 })).toEqual([[6,6,0,6,1,2]]);
  expect(rows([11], { maxInFlightReads: 2 })).toEqual([]);
  expect(rows([12], { maxParallelGroups: 3, maxInFlightReads: 6 })).toEqual([[4,4,0,2,2,6]]);
  expect(rows([2, 2, 2], {})).toEqual([[3,3,0,3,1,2]]);
  expect(rows([1, 1], {})).toEqual([]);
  expect(rows([1, 1], { maxMixedGroups: 1 })).toEqual([[1,2,1,1,1,2]]);
  expect(rows([2], { maxReads: 1 })).toEqual([]);
  expect(rows([2], { maxWaves: 0 })).toEqual([]);
});

it("never silently accepts invalid bounds", () => {
  let invoked = false;
  const bad = { get maxWaves() { invoked = true; return 1; } };
  for (const limits of [bad, { maxInFlightReads: { valueOf: () => { invoked = true; return 4; } } }, { maxParallelGroups: 4 },
    { maxReads: undefined }, { maxInFlightReads: 1 }, { maxRequests: NaN }, { maxWaves: 1.1 }, { maxMixedGroups: -1 },
    { maxWaves: "1" }, { maxListings: 2 }, null, [], { [Symbol()]: 1 }, Object.create({})]) {
    expect(() => mcpReadRunCosts([1,1], limits as never)).toThrow(TypeError);
    expect(() => planMcpReadRuns(namesFor([2]), limits as never)).toThrow(TypeError);
  }
  for (const sizes of [null, {}, [], [1], [2,0], [64,1], [1.5,2], Array(13).fill(1), [,2],
    Object.defineProperty([1,2], 0, { get() { invoked = true; return 2; } })]) {
    expect(() => mcpReadRunCosts(sizes as number[])).toThrow(TypeError);
  }
  expect(invoked).toBe(false);
});

it("matches a first-group recurrence then separate wave scheduling across all small app remainders", () => {
  const oracle = groupOracle(true);
  const digest = createHash("sha256");
  let cases = 0, options = 0, ties = 0, faster = 0;
  for (const sizes of remainders()) {
    const names = namesFor(sizes);
    const total = names.length;
    if (total < 2) continue;
    const settings = cases % 24;
    const limits = { maxParallelGroups: Math.floor(settings / 8) + 1, maxInFlightReads: settings % 8 + 2, maxMixedGroups: 32 };
    const possible = oracle(sizes).flatMap(n => {
      const requests = Math.floor(n / 10_000);
      const shape = Array.from({ length: requests }, (_, j) => j < total - 2 * requests ? 3 : 2);
      const result = scheduleMcpReadGroups(shape, {
        maxParallelGroups: limits.maxParallelGroups, maxInFlightReads: limits.maxInFlightReads,
      });
      if (!result) return [];
      return [{ requests, productListings: Math.floor(n / 100) % 100, mixedGroups: n % 100,
        waveCount: result.waves.length, peakGroups: result.peakGroups, peakReads: result.peakReads }];
    });
    const expected = possible.filter(a => !possible.some(b => b !== a && b.requests <= a.requests &&
      b.productListings <= a.productListings && b.mixedGroups <= a.mixedGroups && b.waveCount <= a.waveCount));
    assert.deepEqual(mcpReadRunCosts(sizes, limits), expected, sizes.join(","));
    const choices = planMcpReadRuns([...names].reverse(), limits);
    assert.deepEqual(choices.map(({ groups: _, waves: _w, ...cost }) => cost), expected);
    const basic = planMcpReadGroups(names);
    if (cases % 39 === 0) assert.deepEqual(choices, planMcpReadRuns(names, limits));
    for (const [i, choice] of choices.entries()) {
      const peer = basic.find(p => p.requests === choice.requests && p.productListings === choice.productListings &&
        p.mixedGroups === choice.mixedGroups);
      if (peer) assert.deepEqual(choice.groups, peer.groups);
      if (i && choice.requests === choices[i-1]!.requests) ties++;
      if (choice.waveCount < choices[0]!.waveCount) faster++;
      assert.deepEqual(choice.groups.flatMap(g => g.names).sort(), [...names].sort());
      const apps = choice.groups.map(g => new Set(g.names.map(name => name.split("_")[0])).size);
      assert.equal(choice.productListings, apps.reduce((a,b) => a+b, 0));
      assert.equal(choice.mixedGroups, apps.filter(n => n > 1).length);
      assert.deepEqual(choice.waves.flatMap(w => w.groups).sort((a,b) => a-b), choice.groups.map((_,i) => i));
      for (const w of choice.waves) {
        assert.equal(w.reads, w.groups.reduce((n,g) => n + choice.groups[g]!.names.length, 0));
        assert.ok(w.reads <= limits.maxInFlightReads && w.groups.length <= limits.maxParallelGroups);
      }
    }
    digest.update(sizes.join(",") + "=" + choices.map(c =>
      [score(c.requests,c.productListings,c.mixedGroups), c.waveCount,c.peakGroups,c.peakReads].join("/")).join(",") + "\n");
    options += choices.length;
    cases++;
  }
  expect(cases).toBe(6186);
  if (process.env.MCP_JOINT_AUDIT === "1") {
    console.log("MCP_JOINT_RUNS " + JSON.stringify({ cases, options, ties, faster, digest: digest.digest("hex") }));
  }
}, 60_000);
