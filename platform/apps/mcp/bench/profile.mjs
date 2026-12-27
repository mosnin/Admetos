// Internal child of pnpm mcp:bench:ranking. One trusted local module
// per fresh process. No measured interval includes IPC or fixture setup.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { generate, queries as generated } from "./catalog.mjs";

const baseline = process.argv[2];
if (baseline && !isAbsolute(baseline)) throw Error("Use an absolute path to a trusted search.ts");
const source = baseline ? pathToFileURL(baseline) : new URL("../src/search.ts", import.meta.url);
const { searchPage } = await import(source);
const { entries, queries, long, misses } = JSON.parse(readFileSync(0, "utf8"));
assert.ok(entries.length && typeof searchPage === "function");

const sourceJSON = JSON.stringify(entries);
const expanded = Array.from({ length: 2_000 }, (_, i) => {
  const app = { id: "example" + i % 67, name: "Example Workspace " + i % 67 };
  const { tool } = entries[i % entries.length];
  const name = tool.name + "_" + i;
  const description = tool.description + " References objective " + (i * 7 + 12123) + " under workspace " + app.id + ".";
  return { name: app.id + "_" + name, app, tool: { ...tool, name, description } };
});
const workload = [
  ["release", entries, queries, 12],
  ["larger", expanded, queries, 1],
  ["miss", expanded, misses, 2],
  ["long", expanded, long, 2],
  ["templated", generate(10_000), generated, 1],
  ["unique", generate(10_000, true), generated, 1],
];
const digest = createHash("sha256");
const samples = {};
let counter = 0;
function time(tools, prompts, passes) {
  const start = performance.now();
  for (let i = 0; i < passes; i++) for (const query of prompts) {
    const result = searchPage(tools, query, 8);
    counter += result.matches + result.hits.length;
  }
  return Math.round((performance.now() - start) * 1e6 / (passes * prompts.length));
}

for (const [name, tools, prompts, passes] of workload) {
  for (const q of prompts) {
    const { matches, more, valid, hits } = searchPage(tools, q, 8);
    assert.equal(valid, true);
    digest.update(JSON.stringify([name, q, matches, more, hits.map(h => [h.tool.name, h.score])]));
  }
  for (let n = 0; n < 3; n++) time(tools, prompts, passes);
  globalThis.gc?.();
  samples[name] = Array.from({ length: 12 }, () => time(tools, prompts, passes));
}
samples.cold = [];
for (let i = 0; i < 7; i++) for (let j = 0; j < 6; j++) {
  samples.cold.push(time(JSON.parse(sourceJSON), [queries[i + j]], 1));
}

console.log(JSON.stringify({ node: process.version, digest: digest.digest("hex"), counter, samples }));
