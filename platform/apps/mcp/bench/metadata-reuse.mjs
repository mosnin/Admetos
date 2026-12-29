import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { groupedReport, load, workerRun } from "./paired.mjs";

const protocol = "admetos.metadata-trials/v1";
const cohorts = 8, rounds = 8;
const tasks = ["menu", "search"];

export function validateRun(row) {
  const { observations, ...header } = row;
  assert.deepEqual(header, { format: "admetos.metadata-load/v1", cohorts, rounds,
    issued: { cold: 112, separate: 1008, combined: 144 } });
  assert(Array.isArray(observations) && observations.length === cohorts * rounds * 2);
  for (const [i, pair] of observations.entries()) {
    const cohort = Math.floor(i / (2 * rounds)), round = Math.floor(i / 2) % rounds;
    const index = (i + round + cohort) % 2;
    const { separate, combined, ...placement } = pair;
    const order = (Math.floor(round / 2) + cohort + index) % 2 ? "combined" : "separate";
    assert.deepEqual(placement, { cohort, kind: "agent", task: tasks[index], order });
    for (const cost of [separate, combined]) assert(Number.isSafeInteger(cost) && cost > 0 && cost <= 30_000_000);
  }
  return row;
}

export function collectReuseRun(log) {
  return workerRun(log, "MCP_REUSE_TRIALS ", validateRun);
}

export function report(data) {
  return groupedReport(data, { protocol, validateRun, kinds: ["agent"], tasks, cohorts });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const path = new URL("../../../docs/testing/mcp-reuse-trials.json", import.meta.url);
    console.log(JSON.stringify(report(JSON.parse(load(fileURLToPath(path)))), null, 2));
  } else {
    const data = { format: protocol, node: process.version, runs: paths.map(p => collectReuseRun(load(p))) };
    report(data);
    console.log(JSON.stringify(data));
  }
}
