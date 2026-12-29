import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { groupedReport, load, workerRun } from "./paired.mjs";

const protocol = "admetos.grant-trials/v1";
const kinds = ["fixed", "agent", "capped"];
const tasks = ["local", "pair", "triple"];
const modes = ["separate", "combined"];

export function validateRun(row) {
  const { observations, ...header } = row;
  assert.deepEqual(header, { format: "admetos.grant-load/v1", cohorts: 6, warmup: 2, samples: 6 });
  assert(Array.isArray(observations) && observations.length === 324);
  let index = 0;
  for (let cohort = 0; cohort < 6; cohort++) {
    for (let actor = 0; actor < kinds.length; actor++) {
      const kind = kinds[(cohort + actor) % kinds.length];
      for (let round = 2; round < 8; round++) {
        for (let k = 0; k < 3; k++) {
          const task = (cohort + round + k) % 3;
          const order = (cohort + round + actor + task) % 2 ? "separate" : "combined";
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

export function collectGrantRun(log) {
  return workerRun(log, "MCP_GRANT_TRIALS ", validateRun);
}

export function report(data) {
  return groupedReport(data, { protocol, validateRun, kinds, tasks, cohorts: 6 });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const path = new URL("../../../docs/testing/mcp-grant-trials.json", import.meta.url);
    console.log(JSON.stringify(report(JSON.parse(load(fileURLToPath(path)))), null, 2));
  } else {
    const data = { format: protocol, node: process.version, runs: paths.map(path => collectGrantRun(load(path))) };
    report(data);
    console.log(JSON.stringify(data));
  }
}
