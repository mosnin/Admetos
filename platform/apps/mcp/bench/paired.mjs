// Shared bounds for importing local measurements. Only return the
// workload's validated numeric observations, never the source log.
import assert from "node:assert/strict";
import { readFileSync, lstatSync } from "node:fs";

export const fields = (obj, keys) => assert.deepEqual(Object.keys(obj).sort(), [...keys].sort());
export const pct = (arr, p) => [...arr].sort((a, b) => a - b)[Math.ceil(arr.length * p / 100) - 1];

export function load(path) {
  const info = lstatSync(path);
  assert(info.isFile() && info.size < 1024 * 1024);
  return readFileSync(path, "utf8");
}

export function workerRun(log, marker, validate) {
  const rows = log.split(/\r?\n/);
  const summary = rows.filter(r => /^\s*(Test Files|Tests)\s+/.test(r));
  assert.deepEqual(summary.map(r => r.trim().replace(/\s+/g, " ")), ["Test Files 2 passed (2)", "Tests 2 passed (2)"]);
  const lines = rows.filter(line => line.startsWith(marker));
  assert.equal(lines.length, 1);
  assert(rows.indexOf(lines[0]) < rows.indexOf(summary[0]));
  return validate(JSON.parse(lines[0].slice(marker.length)));
}

export function validateTrials(data, protocol, validate, sampleKey) {
  fields(data, ["format", "node", "runs"]);
  assert.equal(data.format, protocol);
  assert(typeof data.node === "string" && /^v(?:22|24)\.\d+\.\d+$/.test(data.node));
  assert(Array.isArray(data.runs) && data.runs.length === 3);
  const runs = data.runs.map(validate);
  assert.equal(new Set(runs.map(sampleKey)).size, runs.length);
  return runs;
}

// Paired separate and combined credential paths. Keep runs and
// workspaces intact so a single busy process stays visible.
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

export function groupedReport(data, { protocol, validateRun, kinds, tasks, cohorts }) {
  const modes = ["separate", "combined"];
  const key = r => r.observations.flatMap(p => modes.map(m => p[m])).join(",");
  const runs = validateTrials(data, protocol, validateRun, key);
  return kinds.flatMap(kind => tasks.map(task => {
    const matches = p => p.kind === kind && p.task === task;
    const groups = runs.map(r => r.observations.filter(matches));
    const clusters = groups.flatMap(pairs => Array.from({ length: cohorts }, (_, i) => pairs.filter(p => p.cohort === i)));
    return {
      kind, task, ...compare(groups.flat()), runs: groups.map(compare),
      clusters: clusters.length,
      positiveMedian: clusters.filter(pairs => compare(pairs).medianSavedUs > 0).length,
    };
  }));
}
