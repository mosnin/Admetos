// Install and build the example first. Every SDK import comes from its private dependencies.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const project = resolve(process.argv[2]);
const require = createRequire(join(project, "package.json"));
const installed = name => {
  const path = require.resolve(name);
  assert(path.startsWith(project + sep), "Use the self-contained app");
  return import(pathToFileURL(path).href);
};
const { serviceMetrics, measureAdmission } = await installed("@admetos/sdk/metrics");
const { admission, geometry, homeOf } = await installed("@admetos/sdk/geometry");

const org = "org_example1";
const subject = i => "urn:admetos:demo:profile:" + i;
const cut = depth => geometry({ geometryVersion: 1, revision: 1, depth, splits: [] });
const limit = { total: 3, perWorkspace: 3, perCell: 1 };
const vector = cell => [cell.accepted, cell.refused, cell.active, cell.peak];

function totals(snapshot) {
  const rows = snapshot.cells.map(vector);
  const requested = rows.map(([a, b]) => a + b);
  const sum = i => rows.reduce((s, r) => s + r[i], 0);
  const accepted = sum(0), refused = sum(1);
  assert.equal(snapshot.offered, accepted + refused + snapshot.totalDenied +
    snapshot.workspaceDenied + snapshot.pending + snapshot.unplaced);
  assert.equal(snapshot.active, sum(2) + snapshot.pending);
  return { depth: snapshot.depth, accepted, refused, peakOffered: Math.max(...requested),
    peakHeld: Math.max(...rows.map(row => row[3])), occupied: requested.filter(Boolean).length,
    digest: createHash("sha256").update(JSON.stringify(rows)).digest("hex") };
}

// One logical stream in the same order at every depth. Hold position zero throughout a mixed run.
function population(pattern, n) {
  const gate = measureAdmission(admission(limit, cut(3)), 12);
  let held;
  for (let i = 0; i < n; i++) {
    const slot = gate.prepare();
    if (!slot || !slot.identify(org)) throw Error("Lost placement before routing");
    const target = pattern === "same" || (pattern === "mixed" && i % 4 === 0) ? 0 : i;
    const ticket = slot.enter(subject(target));
    if (pattern === "mixed" && !i) {
      assert(ticket.ok);
      held = slot;
    } else slot.release();
  }
  held?.release();
  const results = [0, 3, 12].map(bits => totals(gate.snapshot(bits)));
  assert.equal(gate.snapshot(0).active, 0);
  assert.equal(gate.snapshot(0).offered, n);
  return { pattern, n, results };
}

// Each leaf has one slot. ? releases an unresolved request before placement.
function histories() {
  const layout = cut(1);
  const ids = [];
  for (let i = 0; !ids[0] || !ids[1]; i++) {
    const id = subject(i);
    ids[homeOf(org, id) >>> 23] ??= id;
  }
  const hash = createHash("sha256");
  let count = 0;
  function visit(word) {
    const gate = measureAdmission(admission(limit, layout), 1);
    const held = [null, null];
    for (const action of word) {
      if (action === "?") { gate.prepare().release(); continue; }
      const k = action.toLowerCase() === "a" ? 0 : 1;
      if (action === action.toLowerCase()) {
        held[k].release();
        held[k] = null;
      } else {
        const slot = gate.prepare();
        assert(slot.identify(org));
        const ticket = slot.enter(ids[k]);
        if (ticket.ok) { assert(!held[k]); held[k] = slot; }
        else { assert(held[k]); slot.release(); }
      }
    }
    const leaf = gate.snapshot(), root = gate.snapshot(0);
    hash.update(JSON.stringify([word, leaf.unplaced, leaf.peak, vector(root.cells[0]), leaf.cells.map(vector)]) + "\n");
    count++;
    const actions = ["?", ...(held[0] ? ["a"] : []), "A", ...(held[1] ? ["b"] : []), "B"];
    for (const slot of held) slot?.release();
    assert.equal(gate.snapshot().active, 0);
    if (word.length < 7) for (const next of actions) visit(word + next);
  }
  visit("");
  assert.equal(count, 16878);
  return { count, digest: hash.digest("hex") };
}

function attempts(n) {
  const meter = serviceMetrics("private-test");
  for (let i = 0; i < n; i++) {
    meter.onRequest({ durationMs: 10, status: 200, operation: "call", attempt: 1,
      traceId: (i + 1).toString(16).padStart(32, "0") });
  }
  const stats = meter.stats();
  assert.equal(stats.dropped, 0);
  assert.equal(stats.attempts, n);
  const payload = meter.otlp();
  assert(!JSON.stringify(payload).includes("traceId"));
  return { n, series: stats.series, bytes: Buffer.byteLength(JSON.stringify(payload)) };
}

const small = process.argv.includes("--small");
const sizes = small ? [5] : [5, 1_000_000];
const samples = [];
for (const n of sizes) for (const p of ["distinct", "same", "mixed"]) samples.push(population(p, n));
console.log(JSON.stringify({ experiment: 1, node: process.version, samples, attempts: sizes.map(attempts),
  histories: histories() }, null, 2));
