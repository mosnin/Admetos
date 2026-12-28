// Offline. Each concentration of reads by app represents exactly a
// product of binomial coefficients. Changing the identities inside an
// app has no effect on either schedule's cost. No record data or keys.
import assert from "node:assert/strict";
import inventory from "../../../integrations/mcp/inventory.json" with { type: "json" };
import { planMcpReadChecks } from "../dist/mcp-read-plan.js";

const out = (tag, data) => console.log(tag + " " + JSON.stringify(data, (_, v) => typeof v === "bigint" ? v.toString() : v));
const actors = ["owner", "admin", "member", "agent"];
const eligible = (actor, lists) => inventory.tools.filter(t =>
  t.effect === "read" && t.audiences.includes(actor) && (!lists || t.readList));
const pairs = group => new Set(group.map(name => name.split("_")[0])).size;

function inventoryCounts(actor, lists) {
  const tools = eligible(actor, lists);
  const index = Map.groupBy(tools, t => t.id);
  const apps = [...index.keys()].sort();
  const choices = apps.map(app => {
    const names = index.get(app).map(t => t.name).sort();
    let weight = 1n;
    return Array.from({ length: names.length + 1 }, (_, k) => {
      if (k) weight = weight * BigInt(names.length + 1 - k) / BigInt(k);
      return { reads: names.slice(0, k), weight };
    });
  });
  const names = [];
  const saved = Array.from({ length: Math.ceil(tools.length / 6) }, () => 0n);
  let classes = 0, subsets = 0n, singles = 0n, requests = 0n, canonical = 0n, planned = 0n;
  function visit(i, weight) {
    if (i !== apps.length) {
      const size = names.length;
      for (const choice of choices[i]) {
        names.push(...choice.reads);
        visit(i + 1, weight * choice.weight);
        names.length = size;
      }
      return;
    }
    if (!names.length) return;
    let before = 0;
    const sorted = [...names].sort();
    for (let j = 0; j < sorted.length; j += 6) before += pairs(sorted.slice(j, j + 6));
    const { groups, productListings } = planMcpReadChecks(names);
    const after = groups.reduce((total, g) => total + pairs(g.reads), 0);
    const diff = before - after;
    assert.equal(after, productListings);
    assert.ok(diff >= 0 && diff < saved.length);
    assert.equal(groups.length, Math.ceil(names.length / 6));
    classes++;
    subsets += weight;
    singles += weight * BigInt(names.length);
    requests += weight * BigInt(groups.length);
    canonical += weight * BigInt(before);
    planned += weight * BigInt(after);
    saved[diff] += weight;
  }
  visit(0, 1n);
  assert.equal(subsets, 2n ** BigInt(tools.length) - 1n);
  assert.equal(singles, BigInt(tools.length) * 2n ** BigInt(tools.length - 1));
  assert.equal(saved.reduce((total, n, i) => total + n * BigInt(i), 0n), canonical - planned);
  out("MCP_READ_PLAN_INVENTORY", { actor, set: lists ? "read-list" : "read", apps, sizes: apps.map(a => index.get(a).length),
    classes, subsets, singles, requests, canonical, planned, saved });
}

function measure() {
  if (!global.gc) throw Error("Use --expose-gc to estimate retained state");
  const synthetic = (n, products) => Array.from({ length: n }, (_, i) => "app" + (i % products) + "_read." + i);
  const cases = [
    ["one", synthetic(1, 1)], ["width", synthetic(6, 6)], ["limit", synthetic(64, 12)],
    ["owner", eligible("owner", true).map(t => t.name)], ["agent", eligible("agent", true).map(t => t.name)],
  ].map(([profile, names]) => ({ profile, names, times: [] }));
  const samples = 5000, held = 1024;
  for (let i = -500; i < samples; i++) {
    for (let j = 0; j < cases.length; j++) {
      const { names, times } = cases[(i + 500 + j) % cases.length];
      const start = performance.now();
      const result = planMcpReadChecks(names);
      const us = (performance.now() - start) * 1000;
      assert.equal(result.groups.length, Math.ceil(names.length / 6));
      if (i >= 0) times.push(us);
    }
  }
  for (const { profile, names, times } of cases) {
    times.sort((a, b) => a - b);
    const p = n => Math.round(times[Math.ceil(times.length * n / 100) - 1] * 100) / 100;
    const { productListings, groups } = planMcpReadChecks(names);
    const memory = [];
    for (let run = 0; run < 5; run++) {
      global.gc();
      const before = process.memoryUsage().heapUsed;
      const plans = Array.from({ length: held }, () => planMcpReadChecks(names));
      global.gc();
      memory.push(Math.round((process.memoryUsage().heapUsed - before) / held));
      assert.equal(plans.at(-1).productListings, productListings);
      plans.length = 0;
    }
    const retainedBytes = memory.sort((a, b) => a - b)[2];
    out("MCP_READ_PLAN_TIMING", { node: process.version, profile, samples, unit: "us", names: names.length,
      requests: groups.length, productListings, p50: p(50), p95: p(95), p99: p(99), held, retainedBytes });
  }
}

if (process.argv[2] === "--inventory") {
  for (const actor of actors) for (const lists of [true, false]) inventoryCounts(actor, lists);
} else if (process.argv.length === 2) measure();
else throw Error("Expected no arguments or --inventory");
