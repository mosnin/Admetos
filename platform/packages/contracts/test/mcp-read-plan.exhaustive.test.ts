import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "vitest";
import { mcpReadPlanBudget, planMcpReadChecks } from "../src/index.js";
import { assignmentOracle, listings } from "./read-plan-oracle.js";

// This separate release check deliberately does not reduce app sizes
// modulo six. Every nonempty unordered 1..64 read allocation over at most
// 12 apps appears once. Recursive order is part of the result digest.
it.skipIf(process.env.MCP_PLAN_AUDIT !== "1")("checks every allowed app size multiset by independent assignment", () => {
  const cost = assignmentOracle();
  const templates = Array.from({ length: 12 }, (_, i) =>
    Array.from({ length: 64 }, (_, j) => "app" + String(i).padStart(2, "0") + "_read" + String(j).padStart(2, "0")));
  const sizes: number[] = [], names: string[] = [];
  const bySize = new Array<number>(65).fill(0);
  const counts = new Array<number>(21).fill(0);
  const tight = new Set<number>();
  const digest = createHash("sha256");
  let cases = 0;
  function visit(remaining: number, cap: number) {
    if (!remaining || sizes.length === 12) return;
    const additions = templates[sizes.length]!;
    const start = names.length;
    for (let next = 1; next <= Math.min(remaining, cap); next++) {
      sizes.push(next);
      names.push(additions[next - 1]!);
      const plan = planMcpReadChecks(names);
      const expected = cost(sizes);
      const observed = listings(plan.groups);
      const budget = mcpReadPlanBudget(names.length, sizes.length);
      assert.equal(plan.groups.length, budget.requests);
      assert.ok(observed <= budget.maxProductListings);
      if (observed === budget.maxProductListings) tight.add(names.length * 13 + sizes.length);
      if (observed !== expected || plan.productListings !== expected || plan.groups.length !== Math.ceil(names.length / 6) ||
          plan.groups.some(g => !g.includeReadGuards || !g.reads.length || g.reads.length > 6)) {
        throw Error(JSON.stringify({ sizes, observed, expected, plan }));
      }
      assert.deepEqual(plan.groups.flatMap(g => g.reads).sort(), names);
      counts[observed] = counts[observed]! + 1;
      bySize[names.length] = bySize[names.length]! + 1;
      digest.update(sizes.join(",") + "=" + observed + "\n");
      if (++cases % 500_000 === 0) console.log("Verified " + cases + " allocations");
      visit(remaining - next, next);
      sizes.pop();
    }
    names.length = start;
  }
  visit(64, 64);
  assert.equal(cases, 4_636_058);
  assert.equal(bySize[64], 539_672);
  assert.equal(tight.size, 702);
  assert.equal(counts[20], 1503);
  console.log("MCP_READ_PLAN_ALL " + JSON.stringify({ cases, bySize, counts, tight: tight.size, sha256: digest.digest("hex") }));
}, 60 * 60_000);
