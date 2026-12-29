import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { groupedReport, load, workerRun } from "./paired.mjs";

const protocol = "admetos.plan-trials/v1";
const kinds = ["key", "oauth", "agent"];
const tasks = ["cold-7", "cold-12", "reusable-7", "reusable-12"];
const cohorts = 8, warmup = 1, samples = 6;

export function validateRun(row) {
  const { observations, ...header } = row;
  assert.deepEqual(header, { format: "admetos.plan-load/v1", cohorts, warmup, samples });
  assert(Array.isArray(observations) && observations.length === cohorts * kinds.length * tasks.length * samples);
  let at = 0;
  for (let cohort = 0; cohort < cohorts; cohort++) {
    for (let i = 0; i < kinds.length; i++) {
      const kind = kinds[(i + cohort) % kinds.length];
      for (let round = warmup; round < warmup + samples; round++) {
        const start = (cohort + i + Math.floor(round / 2)) % tasks.length;
        for (const task of tasks.slice(start).concat(tasks.slice(0, start))) {
          const order = (cohort + kinds.indexOf(kind) + round + tasks.indexOf(task)) % 2 ? "combined" : "separate";
          const { separate, combined, ...position } = observations[at++];
          assert.deepEqual(position, { cohort, kind, task, order });
          for (const us of [separate, combined]) assert(Number.isSafeInteger(us) && us > 0 && us <= 30_000_000);
        }
      }
    }
  }
  return row;
}

export function collectPlanRun(log) {
  return workerRun(log, "MCP_PLAN_TRIALS ", validateRun);
}

export const report = data => groupedReport(data, { protocol, kinds, tasks, cohorts, validateRun });

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const path = new URL("../../../docs/testing/mcp-plan-trials.json", import.meta.url);
    console.log(JSON.stringify(report(JSON.parse(load(fileURLToPath(path)))), null, 2));
  } else {
    const data = { format: protocol, node: process.version, runs: paths.map(path => collectPlanRun(load(path))) };
    report(data);
    console.log(JSON.stringify(data));
  }
}
