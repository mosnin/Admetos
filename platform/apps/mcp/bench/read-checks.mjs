// Read only the synthetic rows from five complete pnpm mcp:bench:checks
// logs. Keep pair order, condition and process boundaries for replay.
import assert from "node:assert/strict";
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const format = "admetos.mcp-read-trials/v1";
const settings = [
  ["provider", "off"], ["provider", "credential"], ["static", "off"], ["static", "credential"],
];
const paths = ["separate", "grouped"];
const pct = (values, p) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p / 100) - 1];
const valid = n => Number.isSafeInteger(n) && n > 0;
const ns = value => Math.round(value * 1e6);
const fields = (item, keys) => assert.deepEqual(Object.keys(item).sort(), [...keys].sort());

function read(path) {
  const entry = lstatSync(path);
  assert(entry.isFile() && entry.size < 1024 * 1024);
  return readFileSync(path, "utf8");
}

export function collect(logs, revision, node) {
  assert.equal(logs.length, 5);
  const runs = [];
  let selection;
  for (const [i, text] of logs.entries()) {
    const lines = text.split(/\r?\n/);
    assert(lines.some(line => /\bTests\s+2 passed\b/.test(line) && !line.includes("failed")));
    function records(key, count) {
      const found = lines.filter(line => line.startsWith(key + " ")).map(line => JSON.parse(line.slice(key.length + 1)));
      assert.equal(found.length, count);
      return found;
    }
    const [sizes] = records("MCP_EXACT_SELECTION", 1);
    if (!i) selection = sizes;
    else assert.deepEqual(selection, sizes);
    const samples = records("MCP_READ_CHECK_SAMPLE", 4);
    const summaries = records("MCP_READ_CHECK", 8);
    for (const [j, [fixture, cache]] of settings.entries()) {
      const data = samples[j];
      const { separate, grouped, ...header } = data;
      assert.deepEqual(header, { fixture, cache, unit: "ms", cohorts: 4, retainedPerCohort: 10 });
      const wins = grouped.filter((v, k) => v < separate[k]).length;
      const bytes = [];
      for (const [h, kind] of paths.entries()) {
        const values = data[kind];
        const { bodyBytes, ...stats } = summaries[2 * j + h];
        assert.deepEqual(stats, { fixture, cache, kind, samples: 40,
          p50: pct(values, 50), p95: pct(values, 95), groupedFasterPairs: wins });
        assert(values.every(v => Number.isFinite(v) && v > 0));
        bytes.push(bodyBytes);
      }
      runs.push({ run: i + 1, fixture, cache, bytes, separate: separate.map(ns), grouped: grouped.map(ns) });
    }
  }
  const result = { format, revision, node, unit: "ns", selection, runs };
  summarize(result);
  return result;
}

export function summarize(data) {
  fields(data, ["format", "revision", "node", "unit", "selection", "runs"]);
  assert.equal(data.format, format);
  assert.equal(data.unit, "ns");
  assert.match(data.revision, /^[0-9a-f]{40}$/);
  assert.match(data.node, /^\d+\.\d+\.\d+$/);
  fields(data.selection, ["before", "after"]);
  for (const entry of Object.values(data.selection)) {
    fields(entry, ["apps", "names", "selected", "bytes", "scopes"]);
    assert(Object.values(entry).every(valid) && entry.apps === 6 && entry.names <= entry.selected);
  }
  assert.equal(data.runs.length, 20);
  const seen = new Set();
  for (const [i, row] of data.runs.entries()) {
    fields(row, ["run", "fixture", "cache", "bytes", ...paths]);
    assert.equal(row.run, 1 + Math.floor(i / 4));
    assert.deepEqual([row.fixture, row.cache], settings[i % 4]);
    assert(row.bytes.length === 2 && row.bytes.every(valid));
    for (const path of paths) {
      assert(row[path].length === 40 && row[path].every(valid));
      const series = row[path].join();
      assert(!seen.has(series), "Duplicate sample series");
      seen.add(series);
    }
  }
  return settings.map(([fixture, cache]) => {
    const rows = data.runs.filter(r => r.fixture === fixture && r.cache === cache);
    const bytes = rows[0].bytes;
    for (const row of rows) assert.deepEqual(row.bytes, bytes);
    const a = rows.flatMap(r => r.separate), b = rows.flatMap(r => r.grouped);
    // Cohort 0 starts at measured round 3, with the grouped request
    // first. Within each cohort the two positions alternate.
    const first = i => (Math.floor(i / 10) + i) % 2 === 0;
    const wins = b.flatMap((v, i) => v < a[i] ? [i] : []);
    const distribution = values => ({ p50: pct(values, 50), p95: pct(values, 95), p99: pct(values, 99) });
    const perRun = p => rows.filter(r => pct(r.grouped, p) < pct(r.separate, p)).length;
    return {
      fixture, cache, bytes, pairs: b.length, wins: wins.length, ties: b.filter((v, i) => v === a[i]).length,
      winsFirst: wins.filter(first).length, winsSecond: wins.filter(i => !first(i)).length,
      runsLowerMedian: perRun(50), runsLowerP95: perRun(95), separate: distribution(a), grouped: distribution(b),
    };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "--collect" && args.length === 7) {
    const data = collect(args.slice(2).map(read), args[1], process.versions.node);
    const compact = JSON.stringify(data, null, 2).replace(/\[\n[\s\d,]*\]/g, s => JSON.stringify(JSON.parse(s)));
    console.log(compact);
  } else if (args.length <= 1 && !args[0]?.startsWith("-")) {
    const data = JSON.parse(read(args[0] ?? new URL("../../../docs/testing/mcp-read-trials.json", import.meta.url)));
    console.log(JSON.stringify({ revision: data.revision, node: data.node, unit: data.unit, selection: data.selection, comparisons: summarize(data) }, null, 2));
  } else {
    throw Error("Supply a trials JSON file or --collect REVISION and five complete local logs in run order");
  }
}
