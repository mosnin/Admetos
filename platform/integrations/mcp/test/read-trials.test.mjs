import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { collect, summarize } from "../../../apps/mcp/bench/read-checks.mjs";

const source = new URL("../../../docs/testing/mcp-read-trials.json", import.meta.url);
const trial = () => JSON.parse(readFileSync(source, "utf8"));

test("retains all read-check pairs, cohort order and upper observations", () => {
  const data = trial();
  const stats = summarize(data);
  assert.equal(stats.length, 4);
  for (const row of stats) {
    const records = data.runs.filter(run => run.fixture === row.fixture && run.cache === row.cache);
    assert.equal(records.length, 5);
    assert.equal(row.pairs, 200);
    let first = 0, second = 0;
    for (const record of records) {
      for (let c = 0; c < 4; c++) for (let r = 3; r < 13; r++) {
        const index = 10 * c + r - 3;
        if (record.grouped[index] < record.separate[index]) {
          if ((c + r) % 2) first++;
          else second++;
        }
      }
    }
    assert.deepEqual([row.wins, row.winsFirst, row.winsSecond], [first + second, first, second]);
    for (const path of ["grouped", "separate"]) {
      const values = records.flatMap(record => record[path]).sort((a, b) => b - a);
      assert.deepEqual(row[path], { p50: values[100], p95: values[10], p99: values[2] });
    }
  }
});

test("requires five complete, distinct local timing reports and refuses inconsistent conversions", () => {
  const data = trial();
  const logs = Array.from({ length: 5 }, (_, i) => {
    const lines = ["Tests  2 passed | 25 skipped (27)", "MCP_EXACT_SELECTION " + JSON.stringify(data.selection)];
    for (const { fixture, cache, separate, grouped, bytes } of data.runs.slice(i * 4, i * 4 + 4)) {
      const samples = {
        fixture, cache, unit: "ms", cohorts: 4, retainedPerCohort: 10,
        separate: separate.map(v => v / 1e6), grouped: grouped.map(v => v / 1e6),
      };
      lines.push("MCP_READ_CHECK_SAMPLE " + JSON.stringify(samples));
      const groupedFasterPairs = grouped.filter((v, j) => v < separate[j]).length;
      for (const [n, kind] of ["separate", "grouped"].entries()) {
        const sorted = samples[kind].sort((a, b) => a - b);
        lines.push("MCP_READ_CHECK " + JSON.stringify({
          fixture, cache, kind, bodyBytes: bytes[n], samples: 40, p50: sorted[19], p95: sorted[37], groupedFasterPairs,
        }));
      }
    }
    return lines.join("\n");
  });
  const ingest = input => collect(input, data.revision, data.node);
  assert.deepEqual(ingest(logs), data);
  assert.throws(() => ingest(logs.slice(1)));
  for (const replacement of [logs[1], logs[0].replace("2 passed", "1 failed"),
    logs[0].replace("MCP_READ_CHECK_SAMPLE", "lost"), logs[0].replace('"samples":40', '"samples":41')]) {
    assert.throws(() => ingest([replacement, ...logs.slice(1)]));
  }
  for (const change of [
    d => d.runs.pop(), d => d.runs.reverse(), d => d.runs[0].grouped.pop(),
    d => d.runs[1].bytes[1]++, d => { d.runs[2].separate[0] = 0; }, d => { d.unit = "ms"; },
  ]) {
    const edited = trial();
    change(edited);
    assert.throws(() => summarize(edited));
  }
});
