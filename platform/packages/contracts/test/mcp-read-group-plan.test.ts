import assert from "node:assert/strict";
import { expect, it } from "vitest";
import { mcpReadGroupBudget, mcpReadGroupCosts, planMcpReadGroups } from "../src/index.js";
import { namesFor, remainders } from "./read-plan-oracle.js";
import { groupOracle, score } from "./read-group-oracle.js";

const costs = (sizes: number[]) => planMcpReadGroups(namesFor(sizes)).map(p => [p.requests, p.productListings, p.mixedGroups]);

it("includes exactly the nondominated requests, listings and mixed groups", () => {
  expect(costs([2, 2, 2])).toEqual([[2, 4, 2], [3, 3, 0]]);
  expect(costs([4, 4, 4])).toEqual([[4, 6, 1], [6, 6, 0]]);
  expect(costs([2, 3])).toEqual([[2, 2, 0]]);
  expect(costs([3, 1])).toEqual([[2, 3, 1]]);
  expect(costs([4, 1, 1, 1])).toEqual([[3, 5, 1]]);
  expect(costs([64])).toEqual([[22, 22, 0]]);
  expect(costs([53, ...Array<number>(11).fill(1)])).toEqual([[22, 29, 4]]);
  expect(costs(Array<number>(12).fill(2))).toEqual([[8, 16, 8], [9, 15, 6], [10, 14, 4], [11, 13, 2], [12, 12, 0]]);
});

it("matches every assignment frontier on all 2–60 read multisets with 1–5 reads per app", () => {
  const oracle = groupOracle();
  const values: number[][] = [];
  let count = 0;
  for (const sizes of remainders()) {
    const names = namesFor(sizes);
    if (names.length < 2) continue;
    const plans = planMcpReadGroups(names);
    const observed = plans.map(plan => {
      let mixed = 0, listings = 0;
      for (const { names: group } of plan.groups) {
        assert.ok(group.length === 2 || group.length === 3);
        const n = new Set(group.map(name => name.split("_")[0])).size;
        if (n > 1) mixed++;
        listings += n;
      }
      assert.equal(plan.requests, plan.groups.length);
      assert.equal(listings, plan.productListings);
      assert.equal(mixed, plan.mixedGroups);
      assert.deepEqual(plan.groups.flatMap(g => g.names).sort(), [...names].sort());
      return score(plan.requests, listings, mixed);
    });
    assert.deepEqual(observed, oracle(sizes));
    assert.deepEqual(mcpReadGroupCosts([...sizes].reverse()), plans.map(({ groups: _, ...cost }) => cost));
    values.push(observed);
    if (++count % 13 === 0) assert.deepEqual(planMcpReadGroups([...names].reverse()), plans);
  }
  expect(count).toBe(6186);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_GROUP_PLANS " + JSON.stringify({ values }));
}, 30_000);

it("keeps hard limits and only returns feasible choices", () => {
  const names = namesFor(Array<number>(12).fill(2));
  const plans = planMcpReadGroups(names);
  for (let maxRequests = 7; maxRequests <= 13; maxRequests++) {
    for (let maxProductListings = 11; maxProductListings <= 17; maxProductListings++) {
      for (let maxMixedGroups = 0; maxMixedGroups <= 9; maxMixedGroups++) {
        const limits = { maxRequests, maxProductListings, maxMixedGroups };
        const expected = plans.filter(p => p.requests <= maxRequests && p.productListings <= maxProductListings &&
          p.mixedGroups <= maxMixedGroups);
        assert.deepEqual(planMcpReadGroups(names, limits), expected);
        assert.deepEqual(mcpReadGroupCosts(Array(12).fill(2), limits), expected.map(({ groups: _, ...cost }) => cost));
      }
    }
  }
  expect(planMcpReadGroups(namesFor([4, 1]), { maxMixedGroups: 0 })).toEqual([]);
  expect(planMcpReadGroups(namesFor([2]), { maxRequests: 0 })).toEqual([]);
  expect(planMcpReadGroups(namesFor([2]), { maxProductListings: 0 })).toEqual([]);
});

it("rejects invalid or silently misspelled budgets before considering even a valid plan", () => {
  const names = namesFor([3, 3]);
  const getter = { get maxRequests() { throw Error("must not run"); } };
  for (const bad of [null, 1, [], true, new Date(), { maxCalls: 1 }, { maxMixedGroups: undefined }, { maxRequests: 1.5 },
    { maxRequests: "3" }, { maxRequests: Infinity }, { maxMixedGroups: -1 }, { maxProductListings: NaN },
    Object.create({ maxMixedGroups: 0 }), { [Symbol("unexpected")]: 3 }, getter]) {
    expect(() => planMcpReadGroups(names, bad as never)).toThrow(TypeError);
  }
  for (const selection of [[], names.slice(0, 1), [names[0], names[0]], namesFor([65]), namesFor(Array(13).fill(1)),
    [names[0], "adm_private"], [names[0], "aa_adm_secret"], ["aa.read", names[0]], ["admetos_read", names[0]]]) {
    expect(() => planMcpReadGroups(selection as string[])).toThrow(TypeError);
  }
  for (const sizes of [null, "2", [], [1], [0, 3], [2, 1.5], ["2"], [-3, 5], [32, 33], [Infinity], [NaN],
    Array(2), [2, undefined], Array(13).fill(1)]) {
    expect(() => mcpReadGroupCosts(sizes as number[])).toThrow(TypeError);
  }
});

it("has an attaining witness at every valid budget and rejects other counts", () => {
  let count = 0;
  for (let n = 2; n <= 64; n++) {
    for (let p = 1; p <= Math.min(n, 12); p++) {
      const bound = mcpReadGroupBudget(n, p);
      const worst = planMcpReadGroups(namesFor([n - p + 1, ...Array<number>(p - 1).fill(1)]))[0]!;
      assert.equal(bound.requests, worst.requests);
      assert.equal(bound.maxProductListings, worst.productListings);
      count++;
    }
  }
  expect(count).toBe(701);
  expect(mcpReadGroupBudget(64, 12)).toEqual({ requests: 22, maxProductListings: 29 });
  expect(mcpReadGroupBudget(64, 2)).toEqual({ requests: 22, maxProductListings: 23 });
  for (const [n, p] of [[0, 1], [1, 1], [2, 0], [2, 3], [65, 12], [64, 13], [4, 1.5], [3.1, 1],
    [NaN, 2], [Infinity, 1], [3, "1"]] as const) {
    expect(() => mcpReadGroupBudget(n, p as number)).toThrow(TypeError);
  }
});
