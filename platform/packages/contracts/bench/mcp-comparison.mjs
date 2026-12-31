// Run on the compiled public API. Each side is parsed independently
// before timing. The measured operation is a local settings comparison.
import assert from "node:assert/strict";
import { McpBoundary, compareMcpBoundaries, mcpBoundaryBytes } from "../dist/index.js";

const digest = n => "sha256:" + n.toString(16).padStart(64, "0");
function workspace(apps, tools, clients) {
  return {
    version: 1, mode: "custom", graph: true,
    apps: Array.from({ length: apps }, (_, a) => ({
      app: "example-" + a, binding: digest(a), scopes: ["context:read"],
      tools: Array.from({ length: tools }, (_, i) => "read_" + a + "_" + i),
    })),
    clients: {
      agents: true, keys: true, specialists: false, oauth: "approved",
      approved: Array.from({ length: clients }, (_, i) => ({ id: "client-" + i, binding: digest(i) })),
    },
  };
}

function exercise(label, base, edit, expected, batch) {
  const next = structuredClone(base);
  edit(next);
  const before = McpBoundary.parse(base), after = McpBoundary.parse(next);
  const bytes = Math.max(...[before, after].map(row => Buffer.byteLength(JSON.stringify(row))));
  assert(bytes <= mcpBoundaryBytes("workspace"));
  const compare = () => compareMcpBoundaries("workspace", before, after);
  const first = compare();
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(first[key], value);
  // Every batch must yield the same report, including paused choices.
  const times = [];
  for (let i = -5; i < 41; i++) {
    let last;
    const start = performance.now();
    for (let call = 0; call < batch; call++) last = compare();
    const perCallUs = ((performance.now() - start) * 1000) / batch;
    assert.deepEqual(last, first);
    if (i >= 0) times.push(perCallUs);
  }
  times.sort((a, b) => a - b);
  const percentile = p => +times[Math.ceil(times.length * p) - 1].toFixed(3);
  return { label, bytes, batch, batches: times.length, p50us: percentile(.5), p95us: percentile(.95) };
}

const small = workspace(1, 2, 1);
const large = workspace(16, 160, 64);
const many = workspace(64, 500, 256);
const pause = row => { row.safety = "paused"; };
const paused = { ...large, safety: "paused" };
const untouched = { relation: "equivalent", mayExpand: [], mayReduce: [] };
const cases = [
  exercise("narrow", small, r => r.apps[0].tools.pop(),
    { relation: "narrower", mayReduce: ["tools"] }, 1000),
  exercise("replace", large, r => { r.apps.at(-1).tools[0] = "other"; },
    { relation: "mixed", mayReduce: ["tools"], mayExpand: ["tools"] }, 12),
  exercise("pause", large, pause, { relation: "narrower", underlying: {
    ...untouched, identical: true, relaxesSafety: false,
  } }, 12),
  exercise("reorder", paused, r => r.apps.reverse(),
    { ...untouched, underlying: { ...untouched, identical: false, relaxesSafety: false } }, 12),
  exercise("client", paused, r => { r.clients.approved.at(-1).binding = digest(999); },
    { ...untouched, underlying: { relation: "mixed", mayExpand: ["oauth"], mayReduce: ["oauth"],
      identical: false, relaxesSafety: false } }, 12),
  exercise("wide", many, pause, { relation: "narrower", underlying: {
    ...untouched, identical: true, relaxesSafety: false,
  } }, 2),
];
console.log("MCP_REVIEW_COST " + JSON.stringify({ node: process.version, cases }));
