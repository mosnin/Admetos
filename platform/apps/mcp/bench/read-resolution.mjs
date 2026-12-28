import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { load, pct, validateTrials, workerRun } from "./paired.mjs";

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

function compare(pairs) {
  const deltas = pairs.map(p => p.separate - p.combined);
  const faster = side => pairs.filter(p => p.order === side && p.combined < p.separate).length;
  const latency = mode => [50, 95, 99, 100].map(q => pct(pairs.map(p => p[mode]), q));
  return {
    pairs: pairs.length,
    faster: deltas.filter(t => t > 0).length,
    fasterFirst: faster("combined"), fasterSecond: faster("separate"),
    medianSavedUs: pct(deltas, 50),
    separate: latency("separate"), combined: latency("combined"),
  };
}

export function report(data) {
  const key = r => r.observations.flatMap(p => modes.map(m => p[m])).join(",");
  const runs = validateTrials(data, protocol, validateRun, key);
  return kinds.flatMap(kind => tasks.map(task => {
    const matches = p => p.kind === kind && p.task === task;
    const groups = runs.map(r => r.observations.filter(matches));
    const clusters = groups.flatMap(pairs => Array.from({ length: 6 }, (_, i) => pairs.filter(p => p.cohort === i)));
    return {
      kind, task, ...compare(groups.flat()), runs: groups.map(compare),
      clusters: clusters.length,
      positiveMedian: clusters.filter(pairs => compare(pairs).medianSavedUs > 0).length,
    };
  }));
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
