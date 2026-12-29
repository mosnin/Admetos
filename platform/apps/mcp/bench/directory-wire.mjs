import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { load, pct, validateTrials, workerRun } from "./paired.mjs";

const protocol = "admetos.directory-trials/v1";
const tasks = ["search", "describe", "selection"];
const cohorts = 16, samples = 14;

export function validateRun(row) {
  const { observations, ...header } = row;
  assert.deepEqual(header, { format: "admetos.directory-load/v1", cohorts, samples });
  assert(Array.isArray(observations) && observations.length === cohorts * (1 + tasks.length * samples));
  let at = 0;
  for (let cohort = 0; cohort < cohorts; cohort++) {
    function check(task, parity) {
      const { json, compact, ...position } = observations[at++];
      assert.deepEqual(position, { cohort, task, order: parity % 2 ? "compact" : "json" });
      for (const us of [json, compact]) assert(Number.isSafeInteger(us) && us >= 1 && us <= 30_000_000);
    }
    check("cold", cohort);
    for (let round = 0; round < samples; round++) {
      for (let j = 0; j < tasks.length; j++) {
        const index = (cohort + round + j) % tasks.length;
        check(tasks[index], cohort + round + index);
      }
    }
  }
  return row;
}

export function collectDirectoryRun(log) {
  return workerRun(log, "MCP_DIRECTORY_TRIALS ", validateRun);
}

function summary(pairs) {
  const latency = key => [50, 95, 99, 100].map(q => pct(pairs.map(p => p[key]), q));
  const faster = first => pairs.filter(p => p.order === first && p.json > p.compact).length;
  return {
    pairs: pairs.length, json: latency("json"), compact: latency("compact"),
    medianSavedUs: pct(pairs.map(p => p.json - p.compact), 50),
    faster: faster("compact") + faster("json"), fasterFirst: faster("compact"), fasterSecond: faster("json"),
  };
}

export function report(data) {
  const runs = validateTrials(data, protocol, validateRun, r => r.observations.flatMap(p => [p.json, p.compact]).join(","));
  return ["cold", ...tasks].map(task => {
    const groups = runs.map(run => run.observations.filter(p => p.task === task));
    const clusters = groups.flatMap(group => Array.from({ length: cohorts }, (_, i) =>
      group.filter(p => p.cohort === i)));
    return {
      task, ...summary(groups.flat()), runs: groups.map(summary), clusters: clusters.length,
      positiveMedian: clusters.filter(pairs => summary(pairs).medianSavedUs > 0).length,
    };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const path = new URL("../../../docs/testing/mcp-directory-trials.json", import.meta.url);
    console.log(JSON.stringify(report(JSON.parse(load(fileURLToPath(path)))), null, 2));
  } else {
    const data = { format: protocol, node: process.version, runs: paths.map(p => collectDirectoryRun(load(p))) };
    report(data);
    console.log(JSON.stringify(data));
  }
}
