// Offline measurements from the three-arm local Worker comparison.
// Retain integer timings, sizes and order only. No workspace data.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { fields, load, pct, validateTrials, workerRun } from "./paired.mjs";

const actors = ["fixed", "agent"];
const orders = [[1,2,3],[1,3,2],[2,1,3],[2,3,1],[3,1,2],[3,2,1]];
const format = "admetos.wave-trials/v1";

export function validateRun(run) {
  const { observations, ...header } = run;
  assert.deepEqual(header, { format: "admetos.wave-load/v1", cohorts: 6, warmup: 1, samples: 5 });
  fields(observations, actors);
  for (const actor of actors) {
    const matches = observations[actor];
    assert(Array.isArray(matches) && matches.length === 30);
    for (const [i, match] of matches.entries()) {
      fields(match, ["cohort", "order", "trials"]);
      assert.equal(match.cohort, Math.floor(i / 5));
      assert.equal(match.order, (match.cohort + i % 5 + 1) % 6);
      assert(Array.isArray(match.trials) && match.trials.length === 3);
      for (const [j, trial] of match.trials.entries()) {
        assert(Array.isArray(trial) && trial.length === 5);
        const caps = [3, 20_000_000, 30_000_000, 3 * 1_048_576, 3 * 524_288];
        for (let k = 0; k < trial.length; k++) {
          assert(Number.isSafeInteger(trial[k]) && trial[k] > 0 && trial[k] <= caps[k]);
        }
        assert.equal(trial[0], orders[match.order][j]);
        assert.equal(trial[3], match.trials[0][3]);
      }
    }
  }
  return run;
}

export function collectWaveRun(log) {
  return workerRun(log, "MCP_WAVE_TRIALS ", validateRun);
}

const total = t => t[1] + t[2];
const summary = values => [50, 95, 99, 100].map(p => pct(values, p));
const treatment = (row, groups) => row.trials.find(t => t[0] === groups);

function marks(matches) {
  const metrics = [1,2,3].map(parallel => {
    const entries = matches.map(row => treatment(row, parallel));
    return { parallel, waves: Math.ceil(3 / parallel), peakReads: 2 * parallel, reviewUs: summary(entries.map(t => t[1])),
      runUs: summary(entries.map(t => t[2])), totalUs: summary(entries.map(total)),
      requestBytes: entries.reduce((sum,t) => sum + t[3], 0), responseBytes: entries.reduce((sum,t) => sum + t[4], 0) };
  });
  const comparisons = [[1,2], [1,3], [2,3]].map(([lower, higher]) => {
    const saved = matches.map(m => total(treatment(m, lower)) - total(treatment(m, higher)));
    const earlier = matches.map(m => m.trials.indexOf(treatment(m,higher)) < m.trials.indexOf(treatment(m,lower)));
    return { lower, higher, faster: saved.filter(v => v > 0).length, ties: saved.filter(v => v === 0).length,
      fasterEarlier: saved.filter((v, i) => v > 0 && earlier[i]).length,
      fasterLater: saved.filter((v, i) => v > 0 && !earlier[i]).length, medianSavedUs: pct(saved, 50) };
  });
  return { matches: matches.length, metrics, comparisons };
}

export function report(sample) {
  const runs = validateTrials(sample, format, validateRun,
    run => actors.flatMap(actor => run.observations[actor].flatMap(m => m.trials.map(t => t[2]))).join(","));
  return actors.map(actor => ({ actor, ...marks(runs.flatMap(run => run.observations[actor])),
    runs: runs.map(run => marks(run.observations[actor])) }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (paths.length) {
    const data = { format, node: process.version, runs: paths.map(path => collectWaveRun(load(path))) };
    report(data);
    console.log(JSON.stringify(data));
  } else {
    const data = JSON.parse(load(fileURLToPath(new URL("../../../docs/testing/mcp-wave-trials.json", import.meta.url))));
    console.log(JSON.stringify(report(data), null, 2));
  }
}
