import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "vitest";
import { mcpReadGroupBudget, planMcpReadGroups } from "../src/index.js";
import { groupOracle, score } from "./read-group-oracle.js";

it.skipIf(process.env.MCP_GROUP_PLAN_AUDIT !== "1")("proves all group plan costs against an assignment solver", () => {
  const oracle = groupOracle();
  const templates = Array.from({ length: 12 }, (_, i) =>
    Array.from({ length: 64 }, (_, j) => "app" + String(i).padStart(2, "0") + "_read" + String(j).padStart(2, "0")));
  const sizes: number[] = [], names: string[] = [];
  const tokens = new Map(templates.flatMap((app, i) => app.map((name, j) => [name, { app: i, index: j, seen: 0 }] as [string, { app: number; index: number; seen: number }])));
  const used = new Uint32Array(12);
  let wave = 0;
  const digest = createHash("sha256");
  const byOptions: number[] = [], bySize = Array<number>(65).fill(0);
  const tight = new Set<number>();
  let cases = 0, partitions = 0, isolated = 0, maxListings = 0, maxMixed = 0;
  function check() {
    const plans = planMcpReadGroups(names);
    const expected = oracle(sizes);
    const costs: number[] = [];
    for (const plan of plans) {
      let listings = 0, mixed = 0;
      // Check the exact permutation and listing cost without sorting
      // hundreds of millions of strings in this release-only test.
      let observed = 0;
      for (const group of plan.groups) {
        const width = group.names.length;
        assert.ok(width === 2 || width === 3);
        wave++;
        let apps = 0;
        for (const name of group.names) {
          const token = tokens.get(name);
          if (!token || token.index >= (sizes[token.app] ?? 0) || token.seen === partitions + 1) {
            throw Error("Unexpected or repeated member " + name);
          }
          token.seen = partitions + 1;
          if (used[token.app] !== wave) { apps++; used[token.app] = wave; }
          observed++;
        }
        listings += apps;
        if (apps > 1) mixed++;
      }
      assert.equal(observed, names.length);
      assert.equal(plan.requests, plan.groups.length);
      assert.equal(plan.productListings, listings);
      assert.equal(plan.mixedGroups, mixed);
      costs.push(score(plan.requests, listings, mixed));
      partitions++;
    }
    if (costs.length !== expected.length || costs.some((n, i) => n !== expected[i])) {
      throw Error(JSON.stringify({ sizes, costs, expected, plans }));
    }
    const first = plans[0]!;
    const bound = mcpReadGroupBudget(names.length, sizes.length);
    assert.equal(first.requests, bound.requests);
    assert.ok(first.productListings <= bound.maxProductListings);
    if (first.productListings === bound.maxProductListings) tight.add(names.length * 13 + sizes.length);
    maxListings = Math.max(maxListings, first.productListings);
    maxMixed = Math.max(maxMixed, first.mixedGroups);
    const pure = plans.some(p => p.mixedGroups === 0);
    assert.equal(pure, !sizes.includes(1));
    if (pure) isolated++;
    byOptions[plans.length] = (byOptions[plans.length] ?? 0) + 1;
    bySize[names.length]!++;
    digest.update(sizes.join(",") + "=" + costs.join(",") + "\n");
    if (++cases % 250_000 === 0) console.log("Verified " + cases + " group distributions");
  }
  function visit(remaining: number, cap: number) {
    if (!remaining || sizes.length === 12) return;
    const additions = templates[sizes.length]!;
    const start = names.length;
    for (let next = 1; next <= Math.min(remaining, cap); next++) {
      sizes.push(next);
      names.push(additions[next - 1]!);
      if (names.length > 1) check();
      visit(remaining - next, next);
      sizes.pop();
    }
    names.length = start;
  }
  visit(64, 64);
  assert.equal(cases, 4_636_057);
  assert.equal(bySize[64], 539_672);
  assert.equal(tight.size, 701);
  console.log("MCP_GROUP_PLAN_ALL " + JSON.stringify({ cases, partitions, byOptions, bySize, isolated, maxListings,
    maxMixed, tight: tight.size, sha256: digest.digest("hex") }));
}, 60 * 60_000);
