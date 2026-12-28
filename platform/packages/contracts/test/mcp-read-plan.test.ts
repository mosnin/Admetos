import assert from "node:assert/strict";
import { expect, it } from "vitest";
import { McpReadNames, mcpReadPlanBudget, planMcpReadChecks } from "../src/index.js";
import { assignmentOracle, listings, namesFor, remainders } from "./read-plan-oracle.js";

function check(sizes: number[], optimum: number) {
  const names = namesFor(sizes);
  const { groups, productListings, components } = planMcpReadChecks(names);
  assert.equal(groups.length, Math.ceil(names.length / 6));
  assert.equal(productListings, optimum, sizes.join(","));
  assert.equal(listings(groups), optimum);
  assert.equal(sizes.length + groups.length - components, optimum);
  assert.deepEqual(groups.flatMap(g => g.reads).sort(), names.sort());
  for (const g of groups) {
    assert.equal(g.includeReadGuards, true);
    assert.ok(g.reads.length > 0 && g.reads.length <= 6);
  }
  return groups;
}

it("minimizes listings at minimum call count for every feasible nonzero remainder multiset", () => {
  const solve = assignmentOracle();
  const costs = [];
  for (const sizes of remainders()) {
    const optimum = solve(sizes);
    const groups = check(sizes, optimum);
    costs.push(listings(groups));
  }
  expect(costs.length).toBe(6187);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_READ_PLAN " + JSON.stringify({ costs }));
}, 30_000);

it("accounts for full requests inside an app, full apps, padding, and real 64-name limits", () => {
  const solve = assignmentOracle();
  for (const sizes of [
    [64], [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 4], [6, 7, 5, 13, 23, 2, 8],
    [1, 3, 7, 5, 13, 6, 2, 4, 9, 8, 4, 2], [8, 12, 19, 4, 14, 7],
    [1, 1, 8, 7, 5, 6, 2, 5, 2, 16, 4, 7],
  ]) {
    const groups = check(sizes, solve(sizes));
    for (const group of groups) expect(McpReadNames.safeParse(group.reads).success).toBe(true);
    expect(planMcpReadChecks(namesFor(sizes).reverse()).groups).toEqual(groups);
  }
}, 30_000);

it("can avoid splitting an app by leaving the first request partially filled", () => {
  const names = Object.freeze(namesFor([2, 5]));
  expect(planMcpReadChecks(names)).toEqual({
    groups: [{ reads: names.slice(0, 2), includeReadGuards: true }, { reads: names.slice(2), includeReadGuards: true }],
    productListings: 2, components: 2,
  });
  const a = planMcpReadChecks(namesFor([2, 5, 4, 1]));
  expect(a.productListings).toBe(4);
  expect(listings(a.groups)).toBe(4);
});

it("exhibits the tight product listing budget for each of 702 valid count pairs", () => {
  let pairs = 0;
  for (let apps = 1; apps <= 12; apps++) for (let reads = apps; reads <= 64; reads++) {
    const budget = mcpReadPlanBudget(reads, apps);
    const sizes = [reads - apps + 1, ...Array<number>(apps - 1).fill(1)];
    const groups = check(sizes, sizes.reduce((cost, n) => cost + Math.ceil(n / 6), 0));
    assert.equal(budget.requests, groups.length);
    assert.equal(budget.maxProductListings, listings(groups));
    assert.ok(budget.requests <= 11 && budget.maxProductListings <= 20);
    pairs++;
  }
  expect(pairs).toBe(702);
  expect(mcpReadPlanBudget(64, 12)).toEqual({ requests: 11, maxProductListings: 20 });
  for (const [n, p] of [[1, 0], [0, 0], [1, -1], [2, 3], [65, 12], [64, 13], [4, 1.5], [2.2, 1],
    [NaN, 2], [3, NaN], [Infinity, 1], [3, "1"]] as const) {
    expect(() => mcpReadPlanBudget(n, p as number)).toThrow(TypeError);
  }
});

it("rejects the whole input before planning and creates only check arguments", () => {
  const good = namesFor([6]);
  for (const names of [
    null, 4, "app_read", {}, [], [null], Array(1), Array(1_000_000), namesFor([65]), namesFor(Array(13).fill(1)),
    [...good, good[0]], ["bad"], ["One_read"], ["admetos_search"], ["D_drive_list_files"], ["adm_value"],
    ["app_adm_value"], ["app_read\nmore"], ["app_"], ["app_" + "x".repeat(129)], ["app_read", { name: "app_read" }],
  ]) expect(() => planMcpReadChecks(names as string[])).toThrow(TypeError);
  const names = ["cc_third", "bb_second", "aa_first"];
  const plan = planMcpReadChecks(names);
  names.fill("xx_other");
  expect(plan.groups).toEqual([{ reads: ["aa_first", "bb_second", "cc_third"], includeReadGuards: true }]);
});
