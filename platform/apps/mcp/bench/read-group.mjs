// Paired, offline analysis. Import only the fixed numeric counter arrays
// and cohort assignments from the local Worker fixture, never raw traffic.
import assert from "node:assert/strict";
import { readFileSync, lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const modes = ["parallel", "group"];
const actors = ["fixed", "agent"];
const format = "admetos.group-load/v1";
const protocol = "admetos.group-trials/v1";
const fields = (obj, keys) => assert.deepEqual(Object.keys(obj).sort(), [...keys].sort());
const pct = (arr, p) => [...arr].sort((a, b) => a - b)[Math.ceil(arr.length * p / 100) - 1];
const sum = arr => arr.reduce((n, value) => n + value, 0);
const full = sample => sample[1] + sample[2];

export function validateRun(row) {
  const { observations, ...header } = row;
  assert.deepEqual(header, { format, cohorts: 5, warmup: 2, samples: 16 });
  fields(observations, actors);
  for (const kind of actors) {
    const pairs = observations[kind];
    assert(Array.isArray(pairs) && pairs.length === 80);
    for (const [i, pair] of pairs.entries()) {
      fields(pair, ["order", "cohort", ...modes]);
      assert.equal(pair.cohort, Math.floor(i / 16));
      assert.equal(pair.order, (pair.cohort + i) % 2 === 0 ? "group" : "parallel");
      for (const mode of modes) {
        const data = pair[mode];
        assert(Array.isArray(data) && data.length === 3);
        const caps = [30_000_000, 3 * 1_048_576, 3 * 524_288];
        assert(data.every((n, j) => Number.isSafeInteger(n) && n > 0 && n <= caps[j]));
      }
    }
  }
  return row;
}

function load(path) {
  const info = lstatSync(path);
  assert(info.isFile() && info.size < 1024 * 1024);
  return readFileSync(path, "utf8");
}

export function collectGroupRun(log) {
  assert(/\bTest Files\s+2 passed\b/.test(log));
  assert(/\bTests\s+2 passed\b/.test(log));
  const lines = log.split(/\r?\n/).filter(line => line.startsWith("MCP_GROUP_TRIALS "));
  assert.equal(lines.length, 1);
  return validateRun(JSON.parse(lines[0].slice("MCP_GROUP_TRIALS ".length)));
}

function compare(pairs) {
  const faster = select => pairs.filter(pair => select(pair) && pair.group[0] < pair.parallel[0]).length;
  const summary = { pairs: pairs.length, faster: faster(() => true),
    fasterFirst: faster(pair => pair.order === "group"), fasterSecond: faster(pair => pair.order === "parallel"),
    medianSavedUs: pct(pairs.map(p => p.parallel[0] - p.group[0]), 50),
    fewerBytes: pairs.filter(p => full(p.group) < full(p.parallel)).length };
  for (const mode of modes) {
    const rows = pairs.map(p => p[mode]);
    const elapsed = rows.map(t => t[0]);
    summary[mode] = {
      latencyUs: [50, 95, 99, 100].map(p => pct(elapsed, p)),
      requestBytes: sum(rows.map(t => t[1])), responseBytes: sum(rows.map(t => t[2])),
      bodyBytes: sum(rows.map(full)),
    };
  }
  return summary;
}

export function report(data) {
  fields(data, ["format", "node", "runs"]);
  assert.equal(data.format, protocol);
  assert(typeof data.node === "string" && /^v(?:22|24)\.\d+\.\d+$/.test(data.node));
  assert(Array.isArray(data.runs) && data.runs.length === 3);
  const runs = data.runs.map(validateRun);
  const key = row => actors.flatMap(actor => row.observations[actor].flatMap(pair => modes.map(mode => pair[mode][0]))).join(",");
  assert.equal(new Set(runs.map(key)).size, runs.length);
  return actors.map(actor => ({ actor, ...compare(runs.flatMap(r => r.observations[actor])),
    runs: runs.map(r => compare(r.observations[actor])) }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    const data = JSON.parse(load(fileURLToPath(new URL("../../../docs/testing/mcp-group-trials.json", import.meta.url))));
    console.log(JSON.stringify(report(data), null, 2));
  } else {
    const data = { format: protocol, node: process.version, runs: paths.map(path => collectGroupRun(load(path))) };
    report(data);
    console.log(JSON.stringify(data));
  }
}
