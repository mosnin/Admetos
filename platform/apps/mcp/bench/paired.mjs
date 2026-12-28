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
