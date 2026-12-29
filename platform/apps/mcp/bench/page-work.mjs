import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { load, pct, validateTrials } from "./paired.mjs";

const format = "admetos.catalog-page-work/v1";
const marker = "MCP_PAGE_WORK ";
const profiles = [
  { key: "full", count: 20, tools: 500, every: 1, maxTools: 2048, size: 24, returned: 4, opened: [20, 5], batches: [1, 1] },
  { key: "editor", count: 13, tools: 500, every: 1, maxTools: 1000, size: 12, returned: 2, opened: [13, 3], batches: [1, 1] },
  { key: "narrow", count: 20, tools: 500, every: 4, maxTools: 2048, size: 24, returned: 4, opened: [20, 17], batches: [1, 8] },
  { key: "small", count: 24, tools: 32, every: 1, maxTools: 2048, size: 24, returned: 24, opened: [24, 24], batches: [1, 1] },
];

function check(run, raw = false) {
  assert(Array.isArray(run) && run.length === profiles.length);
  return run.map(({ trials, ...meta }, i) => {
    assert.deepEqual(meta, profiles[i]);
    assert(Array.isArray(trials) && trials.length === 20);
    const pairs = trials.map((pair, j) => {
      assert(Array.isArray(pair) && pair.length === 3 && pair[0] === 1 - j % 2);
      const us = pair.slice(1).map(v => {
        assert(Number.isFinite(v));
        const t = raw ? Math.round(1000 * v) : v;
        assert(Number.isSafeInteger(t) && t > 0 && t <= 30_000_000);
        return t;
      });
      return [pair[0], ...us];
    });
    return { ...meta, trials: pairs };
  });
}

export function collectPageRun(log) {
  const rows = log.split(/\r?\n/);
  const totals = rows.filter(line => /^\s*(Test Files|Tests)\s+/.test(line));
  assert.deepEqual(totals.map(s => s.trim().replace(/\s+/g, " ")), ["Test Files 1 passed (1)", "Tests 4 passed (4)"]);
  const observations = rows.filter(line => line.startsWith(marker));
  assert(observations.every(line => rows.indexOf(line) < rows.indexOf(totals[0])));
  return check(observations.map(line => JSON.parse(line.slice(marker.length))), true);
}

function summarize(pairs) {
  const latency = i => [50, 95, 100].map(q => pct(pairs.map(row => row[i]), q));
  const wins = pairs.filter(([, eager, staged]) => staged < eager);
  return { pairs: pairs.length, faster: wins.length, fasterFirst: wins.filter(([eagerFirst]) => !eagerFirst).length,
    medianSavedUs: pct(pairs.map(([, a, b]) => a - b), 50), eager: latency(1), staged: latency(2) };
}

export function report(data) {
  const runs = validateTrials(data, format, row => check(row), run => run.flatMap(r => r.trials.flat()).join(","));
  return profiles.map(({ key }, i) => {
    const series = runs.map(rows => rows[i].trials);
    return { key, ...summarize(series.flat()), runs: series.map(summarize) };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (paths.length) {
    const data = { format, node: process.version, runs: paths.map(path => collectPageRun(load(path))) };
    report(data);
    console.log(JSON.stringify(data));
  } else {
    const path = new URL("../../../docs/testing/mcp-page-trials.json", import.meta.url);
    console.log(JSON.stringify(report(JSON.parse(load(fileURLToPath(path)))), null, 2));
  }
}
