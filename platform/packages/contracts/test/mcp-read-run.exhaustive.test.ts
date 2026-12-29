import { createHash } from "node:crypto";
import { it } from "vitest";
import { mcpReadRunCosts } from "../src/index.js";
import { assignPacking, readPackings } from "../src/mcp-read-packing.js";
import { groupOracle, score } from "./read-group-oracle.js";

// Additional independent shortest paths with the two peaks tightened.
const cache = new Map<number, number>();
function depth(n: number, g: number, cap: number, reads: number): number {
  if (n === 0) return 0;
  const key = ((n * 33 + g) * 4 + cap) * 10 + reads;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let best = Infinity;
  for (let p = 0; p <= 3 * g - n; p++) for (let t = 0; t <= n - 2 * g; t++) {
    const size = 2 * p + 3 * t;
    if (!size || size > reads || p + t > cap) continue;
    best = Math.min(best, 1 + depth(n - size, g - p - t, cap, reads));
  }
  cache.set(key, best);
  return best;
}

function compare(sizes: number[], n: number, optimal: number[]) {
  let choices = 0, gains = 0, alternatives = 0, infeasible = 0;
  for (let cap = 1; cap <= 3; cap++) for (let reads = 2; reads <= 9; reads++) {
    const available = optimal.map(value => {
      const g = Math.floor(value / 10_000), l = Math.floor(value / 100) % 100, m = value % 100;
      return { g, l, m, d: depth(n, g, cap, reads) };
    });
    const best = available.filter(a => Number.isFinite(a.d) && !available.some(b => b !== a &&
      b.g <= a.g && b.d <= a.d && b.m <= a.m && b.l <= a.l));
    const observed = mcpReadRunCosts(sizes, { maxParallelGroups: cap, maxInFlightReads: reads, maxMixedGroups: 32 });
    if (best.length !== observed.length) throw Error("Missing run " + sizes);
    if (!best.length) infeasible++;
    for (let i = 0; i < best.length; i++) {
      const a = observed[i]!, { g, l, m, d } = best[i]!;
      let r = reads, c = cap;
      while (r > 2 && depth(n, g, cap, r - 1) === d) r--;
      while (c > 1 && depth(n, g, c - 1, r) === d) c--;
      if (g !== a.requests || l !== a.productListings || m !== a.mixedGroups || d !== a.waveCount ||
          r !== a.peakReads || c !== a.peakGroups) throw Error("Nonoptimal run " + sizes);
      if (i && best[i - 1]!.g === g) alternatives++;
      if (d < best[0]!.d) gains++;
      choices++;
    }
  }
  return { choices, gains, alternatives, infeasible };
}

it.runIf(process.env.MCP_JOINT_ALL === "1")("checks every fixed count partition and each distinct scheduling problem", () => {
  const oracle = groupOracle(true);
  const digest = createHash("sha256");
  const templates = Array.from({ length: 12 }, (_, i) => Array.from({ length: 64 }, (_, j) => String(i * 64 + j)));
  const sizes: number[] = [], apps: string[][] = [];
  const seen = new Uint32Array(12 * 64), used = new Uint32Array(12);
  const shapes = new Map<string, ReturnType<typeof compare>>();
  let cases = 0, partitions = 0, group = 0, ties = 0;
  let choices = 0, gains = 0, alternatives = 0, infeasible = 0;
  function check(n: number) {
    const expected = oracle(sizes);
    const { options, total } = readPackings(sizes);
    if (total !== n || options.length !== expected.length) throw Error("Missing assignments " + sizes);
    for (let i = 0; i < options.length; i++) {
      const v = options[i]!;
      if (score(v.requests, v.productListings, v.mixedGroups) !== expected[i]) throw Error("Wrong bounds " + sizes);
      if (i && options[i-1]!.requests === v.requests) ties++;
      const rows = assignPacking(apps, n, v);
      partitions++;
      let count = 0, listings = 0, mixed = 0;
      for (const { names } of rows) {
        if (names.length !== 2 && names.length !== 3) throw Error("Invalid width");
        group++;
        let products = 0;
        for (const name of names) {
          const id = Number(name);
          const app = id >>> 6;
          if (!Number.isSafeInteger(id) || app >= sizes.length || (id & 63) >= sizes[app]! || seen[id] === partitions) {
            throw Error("Unknown or repeated member in " + sizes);
          }
          seen[id] = partitions;
          count++;
          if (used[app] !== group) { used[app] = group; products++; }
        }
        listings += products;
        if (products > 1) mixed++;
      }
      if (count !== n || rows.length !== v.requests || listings !== v.productListings || mixed !== v.mixedGroups) {
        throw Error("Wrong realization " + sizes);
      }
    }
    // Scheduling uses only total reads and the exact table of per-count
    // costs just proved. Compare all limits once per distinct problem.
    const key = n + "/" + expected.join(",");
    let record = shapes.get(key);
    if (!record) { record = compare(sizes, n, expected); shapes.set(key, record); }
    choices += record.choices;
    gains += record.gains;
    alternatives += record.alternatives;
    infeasible += record.infeasible;
    digest.update(sizes.join(",") + "=" + key + "\n");
    if (++cases % 250_000 === 0) console.log("Verified " + cases + " joint distributions");
  }
  function visit(n: number, cap: number) {
    if (n === 64 || sizes.length === 12) return;
    const names: string[] = [];
    const source = templates[sizes.length]!;
    apps.push(names);
    for (let size = 1; size <= Math.min(64-n, cap); size++) {
      sizes.push(size);
      names.push(source[size-1]!);
      if (n + size >= 2) check(n + size);
      visit(n + size, size);
      sizes.pop();
    }
    apps.pop();
  }
  visit(0, 64);
  if (cases !== 4_636_057 || !alternatives || !gains || !ties) throw Error("Missing cases");
  console.log("MCP_JOINT_ALL " + JSON.stringify({ cases, partitions, ties, shapes: shapes.size,
    settings: cases * 24, choices, gains, alternatives, infeasible, sha256: digest.digest("hex") }));
}, 120 * 60_000);
