// Measure UTF-8 on the internal Graph -> gateway hop for agent briefs.
// Use the current readers over real SQLite. Optional control is a trusted
// local copy of the old, dependency-free gateway brief.ts.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { compileEvents, migrations } from "./sdk-worker-sql.mjs";

const { values } = parseArgs({ options: { control: { type: "string" }, runs: { type: "string" } } });
const runs = Number(values.runs ?? 5);
assert(Number.isSafeInteger(runs) && runs >= 1 && runs <= 100);
const load = async (source, loader = "js") => {
  const code = await compileEvents(source, loader === "js" ? {} : {
    stdin: { contents: source, loader },
  });
  return import("data:text/javascript;base64," + Buffer.from(code.contents).toString("base64"));
};
const { readNodeView, readNeighbours, forBrief, assembleBrief, httpGraph, ObjectCard, formatUrn,
  GRAPH_LIMITS: limits } = await load(`
export { readNodeView, readNeighbours, forBrief } from "./src/node.ts";
export { assembleBrief } from "../mcp/src/brief.ts";
export { httpGraph } from "../mcp/src/graph.ts";
export { ObjectCard, formatUrn, GRAPH_LIMITS } from "@admetos/contracts";
`);
const previous = values.control && (await load(readFileSync(values.control, "utf8"), "ts")).assembleBrief;

const raw = new DatabaseSync(":memory:");
for (const sql of migrations) raw.exec(sql);
const db = {
  prepare(sql) {
    const stmt = raw.prepare(sql);
    return { bind: (...params) => ({ all: () => ({ results: stmt.all(...params) }) }) };
  },
};
const add = raw.prepare(`INSERT INTO objects (orgid, urn, card, event_time, app, is_kind, event_id, updated_at)
  VALUES (?, ?, ?, 0, ?, 'document', 'fixture', 0)`);
const edge = raw.prepare(`INSERT INTO links (orgid, from_urn, rel, to_urn, event_id, event_time)
  VALUES (?, ?, ?, ?, 'fixture', 0)`);
const reader = { app: "mcp", principals: [], teams: [] };
const bytes = obj => Buffer.byteLength(JSON.stringify(obj));
const digest = value => createHash("sha256").update(value).digest("hex");
const open = urn => "https://accounts.test/l/" + urn;
const report = [];

async function measure(style, long, width) {
  const org = style + (long ? "L" : "S") + width;
  const app = long ? "n".repeat(40) : "notes";
  const kind = long ? "d".repeat(40) : "doc";
  const id = (i, j = 0) => formatUrn(app, kind, String(i * limits.identityNames + j).padStart(long ? 128 : 4, "0"));
  const title = style === "plain" ? "Task" : style === "title" ? "a".repeat(200) :
    (style === "multibyte" ? "語" : "\u0001").repeat(200);
  const excerpt = style === "large" ? "\u0002".repeat(500) : style === "multibyte" ? "語".repeat(500) : undefined;
  const card = JSON.stringify(ObjectCard.parse({ is: "document", title, excerpt }));
  raw.exec("BEGIN");
  for (let i = 0; i < limits.briefNodes; i++) {
    for (let j = 0; j < width; j++) {
      add.run(org, id(i, j), card, app);
      if (j) edge.run(org, id(i, j), "same_as", id(i));
    }
    if (i) edge.run(org, id(i), "about", id(0));
  }
  raw.exec("COMMIT");
  const urn = id(0, width - 1);
  const [node, around] = await Promise.all([
    readNodeView(db, org, urn, reader),
    readNeighbours(db, org, urn, limits.briefDepth, limits.briefNodes, reader),
  ]);
  assert.equal(node.urns.length, width);
  assert.equal(node.id, id(0));
  assert.equal(around.nodes.length, limits.briefNodes);
  assert.equal(around.truncated, false);
  assert.equal(around.nodes.reduce((s, n) => s + n.records.length, 0), width * limits.briefNodes);
  const projected = forBrief(around);
  const full = JSON.stringify(assembleBrief(node, around, open));
  const result = assembleBrief(node, projected, open);
  assert.equal(JSON.stringify(result), full);
  assert(full.length <= limits.briefChars);
  assert(result.urn === node.urn && result.id === node.id);
  assert(result.urn === result.id || result.alsoKnownAs.includes(result.urn));
  if (previous) assert.equal(JSON.stringify(previous(node, around, open)), full);
  // Test both server update orders. The regular response remains available
  // without view=brief. An old server ignores the new optional parameter.
  const nodeBytes = bytes(node), fullBytes = bytes(around), compactBytes = bytes(projected);
  assert(nodeBytes <= limits.graphBytes && compactBytes <= limits.graphBytes && fullBytes > compactBytes);
  const accepted = [];
  for (const old of [true, false]) {
    const graph = httpGraph({ eventsUrl: "https://graph.test", fetch: async url => {
      const u = new URL(url);
      if (u.pathname.endsWith("/neighbours")) {
        assert.equal(u.searchParams.get("view"), "brief");
        return Response.json(old ? around : projected);
      }
      assert(u.pathname.startsWith("/v1/graph/nodes/"));
      return Response.json(node);
    } });
    const signal = new AbortController().signal;
    const root = await graph.node("synthetic", urn, signal);
    const answer = graph.neighbours("synthetic", urn, { depth: limits.briefDepth, limit: limits.briefNodes }, signal);
    if (old && fullBytes > limits.graphBytes) {
      await assert.rejects(answer, { code: "payload_too_large", sent: true });
      accepted.push(false);
    } else {
      assert.equal(JSON.stringify(assembleBrief(root, await answer, open)), full);
      accepted.push(true);
    }
  }
  const elapsed = [[], []];
  for (let i = 0; i < runs; i++) {
    for (const index of i % 2 ? [1, 0] : [0, 1]) {
      if (!index && !previous) continue;
      const build = index ? assembleBrief : previous;
      const data = index ? projected : around;
      const start = performance.now();
      const answer = build(node, data, open);
      elapsed[index].push(performance.now() - start);
      assert.equal(JSON.stringify(answer), full);
    }
  }
  const medians = elapsed.map(values => values.length
    ? Number(values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(3)) : null);
  const row = { style, long, width, nodeBytes, fullBytes, compactBytes, accepted, chars: full.length,
    kept: result.neighbours.length, truncated: !!result.truncated, digest: digest(full), medians };
  report.push(row);
  console.error(style, long, width, nodeBytes, fullBytes, compactBytes, accepted, row.kept, medians);
  return projected;
}

let largest;
for (const style of ["plain", "title", "multibyte", "large"]) {
  for (const long of [false, true]) for (const width of [1, limits.identityNames]) {
    largest = await measure(style, long, width);
  }
}
// A conservative bound on edge bytes for this fixture. Use even the
// edges which a read of this particular star would not actually produce.
const padded = { ...largest, edges: [] };
for (const from of largest.nodes) for (const to of largest.nodes) {
  if (from.id !== to.id && padded.edges.length < limits.briefDepth * limits.stepEdges) {
    padded.edges.push({ from: from.id, rel: "result_of", to: to.id });
  }
}
assert.equal(padded.edges.length, 1000);
assert(bytes(padded) <= limits.graphBytes);
console.log(JSON.stringify({
  runtime: process.version, control: !!previous, runs, limits, paddedBytes: bytes(padded), report,
}, null, 2));
raw.close();
