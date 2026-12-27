// Run the built contract in isolation with --expose-gc. The input is
// decoded before timing. Counts exclude boundary JSON parsing, product
// hashing and the issuer. Heap deltas describe additional retained state.
import assert from "node:assert/strict";
import { McpBoundary, mcpAccess, mcpBinding } from "../dist/mcp-access.js";
if (!global.gc) throw Error("Use --expose-gc to estimate retained state");
const scope = "context:read";
const products = Array.from({ length: 16 }, (_, i) => ({
  id: "product-" + i, mcp: "https://product-" + i + ".example.invalid/mcp", scopes: [scope],
  tools: Array.from({ length: 160 }, (_, j) => ({ name: "lookup_" + i + "_" + j, effect: "read" })),
}));
const apps = await Promise.all(products.map(async app => ({
  app: app.id, binding: await mcpBinding(app), tools: app.tools.map(t => t.name), scopes: [scope],
})));
const policy = apps => ({ version: 1, mode: "custom", graph: false, apps });
const all = policy(apps);
const narrow = policy([{ ...apps.at(-1), tools: apps.at(-1).tools.slice(0, 4) }]);
const off = { version: 1, mode: "off" };
const json = JSON.stringify(all);
assert(Buffer.byteLength(json) < 65536);
const samples = 120;
const copies = 8;
const round = n => Math.round(n * 1000) / 1000;
const median = xs => xs.sort((a,b) => a-b)[Math.floor(xs.length / 2)];

function heap(compile) {
  global.gc();
  const used = process.memoryUsage().heapUsed;
  const held = Array.from({ length: copies }, () => compile());
  global.gc();
  const delta = (process.memoryUsage().heapUsed - used) / copies;
  assert.equal(held.length, copies);
  for (const row of held) assert.equal(row.graph, false);
  return delta;
}
console.log(JSON.stringify({ node: process.version, samples, copies, ruleBytes: Buffer.byteLength(json), names: 2560 }));
for (const [scenario, count, last, expected] of [
  ["single", 1, all, 2560],
  ["uniform", 35, all, 2560],
  ["staggered", 35, all, 2016],
  ["narrow-last", 35, narrow, 4],
  ["off-last", 35, off, 0],
]) {
  const parents = Array.from({ length: count - 1 }, (_, i) => {
    const input = JSON.parse(json);
    // Each level excludes a different name. No layer can be skipped.
    if (scenario === "staggered") for (const a of input.apps) a.tools.splice(i, 1);
    return McpBoundary.parse(input);
  });
  const leaf = McpBoundary.parse(last);
  const compile = () => mcpAccess(parents, leaf);
  const first = compile();
  const actual = (await Promise.all(products.map(p => first.apply(p, [scope], "person"))))
    .flatMap(row => row?.tools.map(t => t.name) ?? []);
  assert.equal(actual.length, expected);
  assert.deepEqual(actual, expected === 0 ? [] : expected === 4 ? narrow.apps[0].tools :
    apps.flatMap(a => scenario === "staggered" ? a.tools.slice(34) : a.tools));
  const ids = first.candidates;
  for (let i = 0; i < 20; i++) assert.deepEqual(compile().candidates, ids);
  const times = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    const value = compile();
    times.push(performance.now() - start);
    assert.deepEqual(value.candidates, ids);
  }
  times.sort((a,b) => a-b);
  const retained = median(Array.from({ length: 5 }, () => heap(compile)));
  console.log(JSON.stringify({
    scenario, count, expected, p50Ms: round(times[59]), p95Ms: round(times[113]), retainedKiB: round(retained / 1024),
  }));
}
