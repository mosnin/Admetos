import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { groupedReport, load, workerRun } from "./paired.mjs";

const protocol = "admetos.budget-trials/v1";
const kinds = ["key", "oauth", "agent"];
const sizes = [1, 2];

export function validateRun(row) {
  const { observations, ...header } = row;
  assert.deepEqual(header, { format: "admetos.budget-load/v1", cohorts: 6, warmup: 2, samples: 8 });
  assert(Array.isArray(observations) && observations.length === 288);
  let index = 0;
  for (let cohort = 0; cohort < 6; cohort++) {
    for (let actor = 0; actor < kinds.length; actor++) {
      const kind = kinds[(cohort + actor) % kinds.length];
      for (let round = 2; round < 10; round++) {
        const reverse = (cohort + actor + Math.floor(round / 2)) % 2;
        for (const size of reverse ? [2, 1] : sizes) {
          const order = (cohort + kinds.indexOf(kind) + round + size) % 2 ? "separate" : "combined";
          const { separate, combined, ...position } = observations[index++];
          assert.deepEqual(position, { cohort, kind, size, order });
          for (const us of [separate, combined]) assert(Number.isSafeInteger(us) && us > 0 && us <= 30_000_000);
        }
      }
    }
  }
  return row;
}

export function collectBudgetRun(log) {
  return workerRun(log, "MCP_BUDGET_TRIALS ", validateRun);
}

export function report(data) {
  return groupedReport(data, { protocol, kinds, tasks: sizes, cohorts: 6,
    validateRun(row) {
      const { observations } = validateRun(row);
      return { observations: observations.map(({ size, ...pair }) => ({ ...pair, task: size })) };
    },
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const path = new URL("../../../docs/testing/mcp-budget-trials.json", import.meta.url);
    console.log(JSON.stringify(report(JSON.parse(load(fileURLToPath(path)))), null, 2));
  } else {
    const data = { format: protocol, node: process.version, runs: paths.map(path => collectBudgetRun(load(path))) };
    report(data);
    console.log(JSON.stringify(data));
  }
}
