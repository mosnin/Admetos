// Replay local measurements without running workerd or opening databases.
// Each row is an ordered pair of integer microseconds. Both paths use
// the same canonical encoder. The switch controls only declaration reuse.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const input = new URL("../../../docs/testing/mcp-binding-trials.json", import.meta.url);
const data = JSON.parse(readFileSync(input, "utf8"));
assert.equal(data.format, "admetos.mcp-binding-trials/v1");
assert.equal(data.warmup, 12);
assert.equal(data.samples, 96);
const phases = ["policy", "warm", "cold", "parse"];
const fixtures = {
  apps: [125, 47196, ["candor", "connections", "drive", "research"]],
  connections: [66, 25060, ["connections"]], research: [8, 3660, ["research"]],
  large: [2000, 503144, ["big-0", "big-1", "big-2", "big-3"]],
};
assert.equal(data.cells.length, 64);
const rotate = (values, at) => [...values.slice(at), ...values.slice(0, at)];
const samples = new Map();
let position = 0;
for (let offset = 0; offset < 4; offset++) {
  for (const name of rotate(Object.keys(fixtures), offset)) {
    for (const phase of rotate(phases, offset)) {
      const cell = data.cells[position++];
      assert.deepEqual([cell.offset, cell.name, cell.phase], [offset, name, phase]);
      assert.deepEqual([cell.tools, cell.retained, cell.hits], fixtures[name]);
      assert.equal(cell.pairs.length, data.samples);
      for (const pair of cell.pairs) {
        assert.equal(pair.length, 2);
        assert.ok(pair.every(n => Number.isSafeInteger(n) && n > 0 && n < 180_000_000));
      }
      const id = name + "/" + phase;
      if (!samples.has(id)) samples.set(id, []);
      samples.get(id).push(...cell.pairs);
    }
  }
}

// Nearest ranks. Keep the two medians, tail latencies and paired
// differences distinct. A median difference is not a mean CPU budget.
function ranks(pairs, side) {
  const values = pairs.map(p => p[side]).sort((a, b) => a - b);
  return [50, 95, 99].map(p => values[Math.ceil(p * values.length / 100) - 1]);
}

const report = [];
for (const [id, pairs] of samples) {
  const before = ranks(pairs, 0), after = ranks(pairs, 1);
  const us = pairs.reduce((s, [a, b]) => s + a - b, 0);
  report.push({
    id, pairs: pairs.length, faster: pairs.filter(([a, b]) => b < a).length,
    p50: before[0] + "/" + after[0], p95: before[1] + "/" + after[1], p99: before[2] + "/" + after[2],
    savedUs: us,
  });
}
console.table(report);

// Equal cell sizes. Find the smallest H with H*S > max(C0, C1)
// for positive total saving S on warm evaluations. C0 and C1 are
// extra work on a miss without and with a binding. This is a replay
// of pooled observations, not an assumption about future traffic.
const recovery = [];
for (const name of Object.keys(fixtures)) {
  const saving = phase => report.find(r => r.id === name + "/" + phase).savedUs;
  const S = saving("warm"), C0 = -saving("parse"), C1 = -saving("cold"), C = Math.max(C0, C1);
  const hits = C < 0 ? 0 : S <= 0 ? null : Math.floor(C / S) + 1;
  if (hits !== null) {
    assert.ok(hits * S > C);
    if (hits) assert.ok((hits - 1) * S <= C);
  }
  recovery.push({ name, C0, C1, S, hits });
}
console.table(recovery);
