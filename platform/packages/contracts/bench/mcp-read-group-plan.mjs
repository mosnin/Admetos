import assert from "node:assert/strict";
import { planMcpReadGroups } from "../dist/mcp-read-group-plan.js";
import { actors, eligible, forEachSelection, out } from "./mcp-plan-inventory.mjs";

function canonical(names) {
  const sorted = [...names].sort();
  let listings = 0, mixed = 0;
  for (let i = 0; i < sorted.length;) {
    const width = sorted.length - i === 4 ? 2 : 3;
    const apps = new Set(sorted.slice(i, i + width).map(name => name.split("_")[0])).size;
    listings += apps;
    if (apps > 1) mixed++;
    i += width;
  }
  return { listings, mixed };
}

function inventory(actor, lists) {
  const n = eligible(actor, lists).length;
  const stats = {
    subsets: 0n, singles: 0n, requests: 0n, canonical: 0n, planned: 0n, mixedBefore: 0n, mixed: 0n,
    improved: 0n, moreMixed: 0n, lessMixed: 0n, options: 0n, isolated: 0n, extraForIsolation: 0n,
    cheapest: 0n, extraForCheapest: 0n,
  };
  let classes = 0;
  const { apps, sizes } = forEachSelection(actor, lists, (names, weight) => {
    if (names.length < 2) return;
    const before = canonical(names);
    const plans = planMcpReadGroups(names);
    const first = plans[0];
    const isolated = plans.find(p => !p.mixedGroups);
    const cheapest = plans.reduce((a, b) => a.productListings <= b.productListings ? a : b);
    assert.equal(first.requests, Math.ceil(names.length / 3));
    assert.ok(first.productListings <= before.listings);
    classes++;
    stats.subsets += weight;
    stats.singles += weight * BigInt(names.length);
    stats.requests += weight * BigInt(first.requests);
    stats.canonical += weight * BigInt(before.listings);
    stats.planned += weight * BigInt(first.productListings);
    stats.mixedBefore += weight * BigInt(before.mixed);
    stats.mixed += weight * BigInt(first.mixedGroups);
    if (first.productListings < before.listings) stats.improved += weight;
    if (first.mixedGroups > before.mixed) stats.moreMixed += weight;
    if (first.mixedGroups < before.mixed) stats.lessMixed += weight;
    if (plans.length > 1) stats.options += weight;
    if (isolated) {
      stats.isolated += weight;
      stats.extraForIsolation += weight * BigInt(isolated.requests - first.requests);
    }
    stats.cheapest += weight * BigInt(cheapest.productListings);
    stats.extraForCheapest += weight * BigInt(cheapest.requests - first.requests);
  });
  assert.equal(stats.subsets, 2n ** BigInt(n) - 1n - BigInt(n));
  assert.equal(stats.singles, BigInt(n) * (2n ** BigInt(n - 1) - 1n));
  assert.equal(stats.isolated, sizes.reduce((acc, k) => acc * (2n ** BigInt(k) - BigInt(k)), 1n) - 1n);
  out("MCP_GROUP_INVENTORY", { actor, set: lists ? "read-list" : "read", apps, sizes, classes, ...stats });
}

function measure() {
  if (!global.gc) throw Error("Use --expose-gc");
  const namesFor = sizes => sizes.flatMap((n, i) => Array.from({ length: n }, (_, j) => "app" + i + "_read." + j));
  const cases = [
    ["pair", namesFor([2])], ["tradeoffs", namesFor(Array(12).fill(2))],
    ["budget", namesFor([53, ...Array(11).fill(1)])], ["even", namesFor([...Array(4).fill(6), ...Array(8).fill(5)])],
    ["owner", eligible("owner", true).map(t => t.name)], ["agent", eligible("agent", true).map(t => t.name)],
  ].map(([profile, names]) => ({ profile, names, times: [] }));
  const samples = 5000, held = 1024;
  for (let i = -500; i < samples; i++) {
    for (let j = 0; j < cases.length; j++) {
      const { names, times } = cases[(i + 500 + j) % cases.length];
      const start = performance.now();
      const result = planMcpReadGroups(names);
      const us = (performance.now() - start) * 1000;
      assert.equal(result[0].requests, Math.ceil(names.length / 3));
      if (i >= 0) times.push(us);
    }
  }
  for (const { profile, names, times } of cases) {
    times.sort((a, b) => a - b);
    const p = n => Math.round(times[Math.ceil(times.length * n / 100) - 1] * 100) / 100;
    const plans = planMcpReadGroups(names);
    const memory = [];
    for (let run = 0; run < 5; run++) {
      global.gc();
      const before = process.memoryUsage().heapUsed;
      const results = Array.from({ length: held }, () => planMcpReadGroups(names));
      global.gc();
      memory.push(Math.round((process.memoryUsage().heapUsed - before) / held));
      assert.deepEqual(results.at(-1), plans);
      results.length = 0;
    }
    out("MCP_GROUP_TIMING", { node: process.version, profile, samples, unit: "us", names: names.length, options: plans.length,
      requests: plans[0].requests, productListings: plans[0].productListings, mixedGroups: plans[0].mixedGroups,
      p50: p(50), p95: p(95), p99: p(99), held, retainedBytes: memory.sort((a, b) => a - b)[2] });
  }
}

if (process.argv[2] === "--inventory") {
  for (const actor of actors) for (const lists of [true, false]) inventory(actor, lists);
} else if (process.argv.length === 2) measure();
else throw Error("Expected no arguments or --inventory");
