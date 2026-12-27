// Exhaustive small comparison of the real SQLite reader with independent
// reachability and distance tables. Run from the platform repository.
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { compileEvents, migrations } from "./sdk-worker-sql.mjs";

const program = await compileEvents('export { readNodeView, readNeighbours, searchNodes, identities } from "./src/node.ts"');
const { readNodeView, readNeighbours, searchNodes, identities } =
  await import("data:text/javascript;base64," + Buffer.from(program.contents).toString("base64"));
const raw = new DatabaseSync(":memory:");
for (const sql of migrations) raw.exec(sql);
const cache = new Map();
const db = {
  prepare(sql) {
    if (!cache.has(sql)) cache.set(sql, raw.prepare(sql));
    return { bind(...args) {
      assert(args.length <= 100);
      return { all() { return { results: cache.get(sql).all(...args) }; } };
    } };
  },
};
const app = "items";
const reader = { app: "mcp", principals: [], teams: [] };
const names = [0, 1, 2, 3];
const pairs = names.flatMap(i => names.filter(j => i < j).map(j => [i, j]));
const urn = i => "urn:admetos:items:work:" + i;
const card = i => ({ is: "work", title: "Entry " + i, state: "open" });
const hidden = JSON.stringify({ principals: ["other"], teams: [] });
const add = raw.prepare(`INSERT INTO objects (orgid, urn, app, is_kind, card, event_id, event_time, updated_at, audience)
  VALUES (?, ?, 'items', 'work', ?, 'e', ?, 0, ?)`);
const edge = raw.prepare("INSERT INTO links (orgid, from_urn, rel, to_urn, event_id, event_time) VALUES (?, ?, ?, ?, 'e', 0)");
const checked = { graphs: 0, rankings: 0, searches: 0, nodes: 0, walks: 0, absent: 0 };

async function trial(mask, view) {
  const org = "case_" + mask + "_" + view;
  const readable = i => !!(view & (1 << i));
  const projected = names.filter(readable);
  for (const i of names) add.run(org, urn(i), JSON.stringify(card(i)), 4 - i, readable(i) ? null : hidden);
  // Compute the visible relation by closing the Boolean adjacency matrix.
  // Physical edge orientation, reverse duplicates and ordinary paths vary.
  const relation = names.map(i => names.map(j => readable(i) && i === j));
  const links = [];
  for (const [k, [i, j]] of pairs.entries()) {
    const [a, b] = (mask + k) % 2 ? [j, i] : [i, j];
    if (mask & (1 << k)) {
      edge.run(org, urn(a), "same_as", urn(b));
      if ((mask + k) % 3 === 0) edge.run(org, urn(b), "same_as", urn(a));
      if (readable(i) && readable(j)) relation[i][j] = relation[j][i] = true;
    }
    if ((mask + 3 * k) % 5 < 3) {
      const rel = k % 2 ? "from" : "about";
      edge.run(org, urn(b), rel, urn(a));
      if (readable(i) && readable(j)) links.push([b, rel, a]);
    }
  }
  for (const mid of names) for (const i of names) for (const j of names) {
    relation[i][j] ||= relation[i][mid] && relation[mid][j];
  }
  const head = i => relation[i].indexOf(true);
  const reps = projected.filter(i => i === head(i));
  const group = i => projected.filter(j => relation[i][j]).map(urn);
  const node = i => ({ id: urn(head(i)), urns: group(i), card: card(head(i)) });
  const basic = ({ id, urns, card }) => ({ id, urns, card });
  const ranking = await identities(db, org, names.map(urn), reader);
  assert.deepEqual(ranking, { groups: reps.map(group), truncated: false });
  checked.rankings++;
  const search = await searchNodes(db, org, { is: "work", app, limit: 4 }, reader);
  assert.deepEqual(search.map(basic), reps.map(node));
  checked.searches++;

  const distance = names.map(i => names.map(j => i === j ? 0 : Infinity));
  const directed = new Map();
  for (const [from, rel, to] of links) {
    const a = head(from), b = head(to);
    if (a === b) continue;
    distance[a][b] = distance[b][a] = 1;
    const record = { from: urn(a), rel, to: urn(b) };
    directed.set(record.from + rel + record.to, { a, b, record });
  }
  // Min-plus closure, independent of the service's breadth-first queue.
  for (const mid of names) for (const i of names) for (const j of names) {
    distance[i][j] = Math.min(distance[i][j], distance[i][mid] + distance[mid][j]);
  }
  for (const i of names) {
    const got = await readNodeView(db, org, urn(i), reader);
    checked.nodes++;
    if (readable(i)) {
      assert.deepEqual(basic(got), node(i));
      assert.deepEqual(got.records.map(v => v.urn), group(i));
      assert.equal(got.urn, urn(i));
      assert.equal(got.truncated, undefined);
    } else {
      assert.equal(got, null);
      checked.absent++;
    }
    for (const depth of [1, 2, 3]) {
      const walk = await readNeighbours(db, org, urn(i), depth, 4, reader);
      checked.walks++;
      if (!readable(i)) { assert.equal(walk, null); continue; }
      const d = distance[head(i)];
      const expected = reps.filter(j => d[j] <= depth).sort((a, b) => d[a] - d[b] || a - b)
        .map(j => ({ ...node(j), depth: d[j] }));
      assert.equal(walk.truncated, false);
      assert.equal(walk.root, urn(head(i)));
      assert.deepEqual(walk.nodes.map(n => ({ ...basic(n), depth: n.depth })), expected);
      const rows = [...directed.entries()].filter(([, edge]) => Math.min(d[edge.a], d[edge.b]) < depth)
        .sort(([a], [b]) => a < b ? -1 : 1).map(([, entry]) => entry.record);
      assert.deepEqual(walk.edges, rows);
    }
  }
  checked.graphs++;
}

try {
  for (let mask = 0; mask < 64; mask++) for (let visibility = 0; visibility < 16; visibility++) {
    await trial(mask, visibility);
  }
  console.log(JSON.stringify({ runtime: process.version, sqlite: raw.prepare("SELECT sqlite_version() as v").get().v, ...checked }));
} finally {
  raw.close();
}
