// Measure how many short-lived listing credentials the issuer signed,
// including ones that were never presented to a product.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { fields, load, pct, validateTrials, workerRun } from "./paired.mjs";

const kinds = ["key", "oauth", "agent"];
const sizes = [6, 12], stages = ["baseline", "scheduled"];
const modes = ["separate", "combined"];
const protocol = "admetos.burst-trials/v1";
const cohorts = 12, burst = 8;

export function validateRun(row) {
  const { observations, ...header } = row;
  assert(["admetos.burst-load/v1", "admetos.burst-load/v2"].includes(header.format));
  assert.deepEqual(header, { format: header.format, cohorts, burst });
  assert(Array.isArray(observations) && observations.length === cohorts * kinds.length);
  for (const [index, pair] of observations.entries()) {
    const cohort = Math.floor(index / kinds.length);
    const role = (index + cohort) % kinds.length;
    const { separate, combined, ...location } = pair;
    assert.deepEqual(location, {
      kind: kinds[role], size: sizes[cohort % 2], cohort, order: modes[(Math.floor(cohort / 2) + role) % 2],
    });
    for (const cost of [separate, combined]) {
      fields(cost, ["grants", "times"]);
      assert(Array.isArray(cost.grants) && cost.grants.length === 2);
      for (const count of cost.grants) assert(Number.isSafeInteger(count) && count >= 1 && count <= burst);
      assert(Array.isArray(cost.times) && cost.times.length === burst);
      for (const time of cost.times) assert(Number.isSafeInteger(time) && time >= 1 && time <= 30_000_000);
    }
  }
  return row;
}

export function collectBurstRun(log) {
  return workerRun(log, "MCP_BURST_TRIALS ", validateRun);
}

function series(pairs, mode) {
  const totals = pairs.map(p => p[mode].grants[0] + p[mode].grants[1]);
  const peak = pairs.map(p => Math.max(...p[mode].times));
  const times = pairs.flatMap(p => p[mode].times);
  const latency = a => [50, 95, 99, 100].map(q => pct(a, q));
  const grants = totals.reduce((a, b) => a + b);
  return {
    bursts: pairs.length, grants, extra: grants - 2 * pairs.length, repeated: totals.filter(n => n > 2).length,
    most: Math.max(...totals), latency: latency(times), slowest: latency(peak),
  };
}

function profile(observations) {
  const combined = series(observations, "combined"), separate = series(observations, "separate");
  const changes = observations.map(pair => Math.max(...pair.separate.times) - Math.max(...pair.combined.times));
  return { separate, combined, wins: changes.filter(d => d > 0).length, medianSavedUs: pct(changes, 50) };
}

export function report(data) {
  const samples = row => row.observations.flatMap(p => modes.flatMap(m => p[m].times)).join(",");
  fields(data, stages);
  assert.equal(data.baseline.node, data.scheduled.node);
  const seen = new Set();
  return stages.map(stage => {
    const runs = validateTrials(data[stage], protocol, validateRun, samples);
    for (const run of runs) {
      assert.equal(run.format, "admetos.burst-load/" + (stage === "baseline" ? "v1" : "v2"));
      const key = samples(run);
      assert(!seen.has(key));
      seen.add(key);
    }
    const pairs = runs.flatMap(r => r.observations);
    const cases = kinds.flatMap(kind => sizes.map(size => ({
      kind, size, ...profile(pairs.filter(r => r.kind === kind && r.size === size)),
    })));
    return { stage, ...profile(pairs), runs: runs.map(r => profile(r.observations)), cases };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const path = new URL("../../../docs/testing/mcp-burst-trials.json", import.meta.url);
    console.log(JSON.stringify(report(JSON.parse(load(fileURLToPath(path)))), null, 2));
  } else {
    assert.equal(paths.length, 6, "Supply three baseline logs, then three scheduled logs.");
    const data = Object.fromEntries(stages.map((name, i) => [name, {
      format: protocol, node: process.version, runs: paths.slice(3 * i, 3 * i + 3).map(p => collectBurstRun(load(p))),
    }]));
    report(data);
    console.log(JSON.stringify(data));
  }
}
