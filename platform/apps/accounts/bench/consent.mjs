// Recompute the retained SQLite issuer comparison. All sizes are UTF-8
// JSON bytes for result rows and all samples are integer microseconds.
// No token, approval, team membership or tool result appears in the file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = new URL("../../../docs/testing/mcp-consent-trials.json", import.meta.url);
const study = JSON.parse(readFileSync(source, "utf8"));
assert.equal(study.format, "admetos.mcp-consent-trials/v1");
assert.match(study.baseline, /^[0-9a-f]{40}$/);
assert.deepEqual(study.files, ["mcp.ts", "mcp-identity.ts", "mcp-boundaries.ts"]);
assert.equal(study.hashes.length, 2);
assert.notEqual(...study.hashes);
for (const hash of study.hashes) assert.match(hash, /^[0-9a-f]{64}$/);
assert.equal(study.warmup, 48);
assert.equal(study.samples, 240);
assert.deepEqual(study.runs.map(run => run.offset), [0, 1, 2, 3]);

// Each treatment occupies each position once per block. Each directed
// pair is adjacent once *within* the four sequences in a block.
assert.equal(study.orders.length, 4);
const edges = new Set();
for (const [index, order] of study.orders.entries()) {
  assert.deepEqual([...order].sort(), [0, 1, 2, 3]);
  assert.deepEqual(study.orders.map(o => o[index]).sort(), [0, 1, 2, 3]);
  for (let i = 1; i < order.length; i++) edges.add(order[i - 1] * 4 + order[i]);
}
assert.equal(edges.size, 12);

const cells = new Map();
for (const run of study.runs) {
  assert.equal(run.cells.length, 8);
  const seen = new Set();
  for (const { size, changed, products, report, rows } of run.cells) {
    assert.ok(size === 1 || size === 64);
    assert.equal(typeof changed, "boolean");
    assert.ok(products === 0 || products === (size === 1 ? 1 : 6));
    const id = [size, Number(changed), products].join("/");
    assert.ok(!seen.has(id));
    seen.add(id);
    assert.equal(report.length, 4);
    for (const result of report) {
      assert.equal(result.rows, 4 + (size === 64 ? 32 : 0) + products);
      assert.ok(Number.isSafeInteger(result.bytes) && result.bytes > 0);
    }
    assert.equal(report[0].bytes, report[1].bytes);
    assert.equal(report[2].bytes - report[3].bytes, changed ? 0 : size === 1 ? 253 : 10_337);
    assert.equal(rows.length, study.samples);
    for (const row of rows) {
      assert.equal(row.length, 4);
      assert.ok(row.every(t => Number.isSafeInteger(t) && t >= 0));
    }
    if (!cells.has(id)) cells.set(id, { size, changed, products, report, rows: [] });
    const cell = cells.get(id);
    assert.deepEqual(cell.report, report);
    cell.rows.push(...rows);
  }
}
const quantile = (list, p) => [...list].sort((a, b) => a - b)[Math.ceil(list.length * p / 100) - 1];
const summary = list => [50, 95, 99].map(p => quantile(list, p));
const report = [];
for (const start of [0, 2]) {
  let pairs = 0, faster = 0, equal = 0, lowerMedians = 0, lowerP95 = 0, lowerP99 = 0;
  const results = [];
  for (const { size, changed, products, report, rows } of cells.values()) {
    const before = summary(rows.map(r => r[start]));
    const after = summary(rows.map(r => r[start + 1]));
    const delta = rows.map(r => r[start + 1] - r[start]);
    const wins = delta.filter(t => t < 0).length;
    pairs += delta.length;
    faster += wins;
    equal += delta.filter(t => t === 0).length;
    lowerMedians += Number(after[0] < before[0]);
    lowerP95 += Number(after[1] < before[1]);
    lowerP99 += Number(after[2] < before[2]);
    results.push({ size, changed, products, bytes: report.slice(start, start + 2).map(r => r.bytes),
      before, after, medianChange: quantile(delta, 50), faster: wins });
  }
  report.push({ grant: start ? "firstReads" : "ordinary", pairs, faster, equal,
    lowerMedians, lowerP95, lowerP99, results });
}
console.log(JSON.stringify({ unit: "us", quantiles: [50, 95, 99], report }, null, 2));
