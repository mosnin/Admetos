// Measure compiled contracts in isolation. No networking, database, policy
// service, observer effects, private data, live account or remote calls.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  MAX_TEAMS_PER_MEMBER, MCP_CATALOG_PAGE_BYTES, MCP_INHERIT, MCP_INPUT_LIMIT_COUNT, MCP_STATELESS_VERSION,
  McpBoundary, ToolPolicyDeclaration, compareMcpToolLimits, mcpAccess, mcpBinding, mcpBoundaryBytes,
  mcpInputFields, mcpInputFieldLookup, validReviewGrant,
} from "../dist/index.js";

const maxLevels = MAX_TEAMS_PER_MEMBER + 3;
const scenarios = [
  [8, 1, 6], [66, 1, 1], [66, 1, 32], [500, 1, 1], [500, 1, 32],
  [500, maxLevels, MCP_INPUT_LIMIT_COUNT],
];
const samples = 120;
const round = n => Math.round(n * 100) / 100;
const quantile = (a, q) => round(a.slice().sort((x, y) => x - y)[Math.ceil(a.length * q) - 1]);
const report = a => ({ median_us: quantile(a, 0.5), p95_us: quantile(a, 0.95) });

async function measure([n, levels, count]) {
  const scopes = ["context:write"];
  const width = Math.ceil(levels * count / n);
  const tools = Array.from({ length: n }, (_, i) => ToolPolicyDeclaration.parse({
    effect: "write", name: "change_" + i, access: { principals: ["person"], scopes },
    facts: Array.from({ length: width }, (_, j) => ({ type: "count", name: "f" + j, argument: "input" + j })),
  }));
  const app = { id: "notes", mcp: "https://example.invalid/mcp", scopes, tools, protocolVersion: MCP_STATELESS_VERSION };
  const binding = await mcpBinding(app);
  const rows = Array.from({ length: levels }, (_, i) => {
    const rules = Array.from({ length: count }, (_, j) => {
      const r = i * count + j;
      return { tool: tools[r % n].name, type: "count", name: "f" + Math.floor(r / n), max: 1 + r };
    }).sort(compareMcpToolLimits);
    const input = McpBoundary.parse({ ...MCP_INHERIT, inputLimits: [{ app: app.id, binding, rules }] });
    assert(Buffer.byteLength(JSON.stringify(input)) <= mcpBoundaryBytes("team"));
    return input;
  });
  const parents = rows.slice(0, -1);
  const compile = async () => mcpAccess(parents, rows.at(-1), { kind: "key" }).apply(app, scopes, "person", "owner");
  const current = { ...app, ...await compile() };
  assert(validReviewGrant(current));
  assert.equal(current.tools.length, n);
  assert.equal(current.inputLimits.length, levels * count);
  const bytes = Buffer.byteLength(JSON.stringify(current));
  assert(bytes < MCP_CATALOG_PAGE_BYTES);
  const scan = () => tools.map(t => mcpInputFields(current.inputLimits, t));
  const indexed = () => {
    const lookup = mcpInputFieldLookup(current.inputLimits);
    return tools.map(t => lookup(t));
  };
  assert.deepEqual(indexed(), scan());
  assert.equal(indexed().reduce((sum, x) => sum + (x?.length ?? 0), 0), levels * count);
  const batch = Math.max(1, Math.floor(800 / n));
  const ms = (fn) => {
    const start = performance.now();
    let outputs;
    for (let i = 0; i < batch; i++) outputs = fn();
    const us = 1000 * (performance.now() - start) / batch;
    assert.equal(outputs.length, n);
    return us;
  };
  const a = [], b = [], c = [];
  for (let i = -32; i < samples; i++) {
    const [x, y] = i % 2 ? [ms(scan), ms(indexed)] : [ms(indexed), ms(scan)].reverse();
    const start = performance.now();
    const live = await compile();
    const elapsed = 1000 * (performance.now() - start);
    assert.equal(live.inputLimits.length, levels * count);
    if (i >= 0) { a.push(x); b.push(y); c.push(elapsed); }
  }
  return { n, levels, rules: count * levels, bytes, batch,
    scan: report(a), indexed: report(b), faster: b.filter((y, i) => y < a[i]).length, compile: report(c) };
}

const results = [];
for (const test of scenarios) results.push(await measure(test));
console.log("MCP_INPUT_BENCH", JSON.stringify({ node: process.version, samples, results }));
