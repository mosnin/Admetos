import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { groupedReport, load, workerRun } from "./paired.mjs";

const protocol = "admetos.record-trials/v1";
const kinds = ["member", "admin"];
const tasks = ["visible", "hidden", "restricted"];

export function validateRun(row) {
  const { observations, ...header } = row;
  assert.deepEqual(header, { format: "admetos.record-load/v1", cohorts: 6, warmup: 2, samples: 8 });
  assert(Array.isArray(observations) && observations.length === 288);
  let next = 0;
  for (let cohort = 0; cohort < 6; cohort++) {
    for (let round = 2; round < 10; round++) {
      for (let role = 0; role < 2; role++) {
        const kind = kinds[(cohort + role + Math.floor(round / 2)) % 2];
        for (let i = 0; i < 3; i++) {
          const task = tasks[(cohort + i + role + round) % 3];
          const order = (cohort + kinds.indexOf(kind) + tasks.indexOf(task) + round) % 2 ? "separate" : "combined";
          const { separate, combined, ...position } = observations[next++];
          assert.deepEqual(position, { cohort, kind, task, order });
          for (const us of [separate, combined]) assert(Number.isSafeInteger(us) && us > 0 && us <= 30_000_000);
        }
      }
    }
  }
  return row;
}

export function collectRecordRun(log) {
  return workerRun(log, "MCP_RECORD_TRIALS ", validateRun);
}

export function report(data) {
  return groupedReport(data, { protocol, kinds, tasks, cohorts: 6, validateRun });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const path = new URL("../../../docs/testing/mcp-record-trials.json", import.meta.url);
    console.log(JSON.stringify(report(JSON.parse(load(fileURLToPath(path)))), null, 2));
  } else {
    const data = { format: protocol, node: process.version, runs: paths.map(path => collectRecordRun(load(path))) };
    report(data);
    console.log(JSON.stringify(data));
  }
}
