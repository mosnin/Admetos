import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { groupedReport, load, workerRun } from "./paired.mjs";

const protocol = "admetos.resolution-trials/v1";
const kinds = ["fixed", "agent"];
const tasks = ["check", "single", "group"];
const modes = ["separate", "combined"];

export function validateRun(row) {
  const { observations, ...header } = row;
  assert.deepEqual(header, { format: "admetos.resolution-load/v1", cohorts: 6, warmup: 2, samples: 8 });
  assert(Array.isArray(observations) && observations.length === 288);
  let index = 0;
  for (let cohort = 0; cohort < 6; cohort++) {
    for (const kind of cohort % 2 ? [...kinds].reverse() : kinds) {
      for (let round = 2; round < 10; round++) {
        for (let k = 0; k < 3; k++) {
          const task = (cohort + round + k) % 3;
          const order = (cohort + round + task) % 2 ? "separate" : "combined";
          const pair = observations[index++];
          const { separate, combined, ...position } = pair;
          assert.deepEqual(position, { cohort, kind, task: tasks[task], order });
          for (const us of [separate, combined]) assert(Number.isSafeInteger(us) && us > 0 && us <= 30_000_000);
        }
      }
    }
  }
  return row;
}

export function collectResolutionRun(log) {
  return workerRun(log, "MCP_RESOLUTION_TRIALS ", validateRun);
}

export function report(data) {
  return groupedReport(data, { protocol, validateRun, kinds, tasks, cohorts: 6 });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const path = new URL("../../../docs/testing/mcp-resolution-trials.json", import.meta.url);
    console.log(JSON.stringify(report(JSON.parse(load(fileURLToPath(path)))), null, 2));
  } else {
    const data = { format: protocol, node: process.version, runs: paths.map(path => collectResolutionRun(load(path))) };
    report(data);
    console.log(JSON.stringify(data));
  }
}
