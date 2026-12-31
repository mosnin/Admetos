// Run the actual graph source over Node SQLite and optional local workerd D1.
// Only synthetic seeded records. No hosted services or network credentials.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { compileEvents, localEvents, migrate, migrations } from "./sdk-worker-sql.mjs";

const { values } = parseArgs({
  options: { wide: { type: "boolean" }, noIndex: { type: "boolean" }, worker: { type: "boolean" }, control: { type: "string" }, plan: { type: "boolean" }, runs: { type: "string" } },
});
const runs = Number(values.runs ?? 3);
assert(Number.isInteger(runs) && runs > 0 && runs <= 100);
const options = {};
if (values.control) {
  const contents = readFileSync(values.control, "utf8");
  options.plugins = [{ name: "local-control", setup(build) {
    build.onLoad({ filter: /\/events\/src\/node\.ts$/ }, () => ({ contents, loader: "ts" }));
  } }];
}
const source = `
import { readNodeView, readNeighbours, searchNodes } from "./src/node.ts";
export async function measure(raw, { org, urn, mode, depth, cap }) {
  const cost = { sql: 0, rows: 0, maxParams: 0, maxRows: 0, visited: null };
  const db = {
    prepare(statement) {
      const query = raw.prepare(statement);
      return { bind(...args) {
        cost.maxParams = Math.max(cost.maxParams, args.length);
        if (args.length > 100) throw new Error("Parameter budget exceeded");
        return { async all() {
          cost.sql++;
          const reply = await query.bind(...args).all();
          cost.maxRows = Math.max(cost.maxRows, reply.results.length);
          cost.rows += reply.results.length;
          if (typeof reply.meta?.rows_read === "number") cost.visited = (cost.visited ?? 0) + reply.meta.rows_read;
          return reply;
        } };
      } };
    }
  };
  const reader = { app: "mcp", principals: [], teams: [] };
  const value = mode === "node" ? await readNodeView(db, org, urn, reader)
    : mode === "search" ? await searchNodes(db, org, { is: "work", limit: cap }, reader)
    : await readNeighbours(db, org, urn, depth, cap, reader);
  return { value, cost };
}

export default {
  async fetch(req, env) { return Response.json(await measure(env.DB, await req.json())); }
};
`;
const code = await compileEvents(source, options);
const { measure } = await import("data:text/javascript;base64," + Buffer.from(code.contents).toString("base64"));

const id = n => "urn:admetos:tasks:work:" + String(n).padStart(6, "0");
const card = i => JSON.stringify({ is: "work", title: "Task " + i, state: "open" });
const blocked = JSON.stringify({ principals: ["usr_member01"], teams: [] });
const cases = [];
const objects = [], links = [];
function fixture(org, mode, size, cap, depth, build) {
  const rows = Array.from({ length: size }, (_, i) => [org, id(i), card(i), size - i, null]);
  const edge = (i, j, rel = "about") => links.push([org, rows[i][1], rel, rows[j][1]]);
  const same = (i, j) => edge(i, j, "same_as");
  const restrict = i => { rows[i][4] = blocked; };
  build({ edge, same, restrict });
  objects.push(...rows);
  const request = { org, urn: id(0), mode, cap, depth };
  cases.push(request);
}
for (const n of [0, 59, 199, 5000]) {
  fixture("star" + n, "walk", n + 1, n === 59 ? 60 : 200, 2, ({ edge }) => {
    for (let i = 1; i <= n; i++) edge(i, 0);
  });
}
fixture("tree", "walk", 121, 200, 2, ({ edge }) => {
  for (let i = 1; i <= 60; i++) { edge(i, 0); edge(i + 60, i); }
});
for (const [n, k] of [[59, 2], [59, 8], [10, 32]]) {
  fixture("groups" + n + "x" + k, "walk", 1 + n * k, 60, 2, ({ edge, same }) => {
    for (let i = 1; i <= n; i++) {
      edge(i, 0);
      for (let j = 1; j < k; j++) same(i + j * n, i);
    }
  });
}
for (const n of [32, 33]) {
  fixture("chain" + n, "node", n, 1, 1, ({ same }) => {
    for (let i = 1; i < n; i++) same(i, i - 1);
  });
  fixture("dense" + n, "node", n, 1, 1, ({ same }) => {
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) same(i, j);
  });
}
fixture("hiddenBridge", "node", 3, 1, 1, ({ same, restrict }) => { same(0, 1); same(1, 2); restrict(1); });
fixture("hiddenFan", "node", 101, 1, 1, ({ same, restrict }) => {
  for (let i = 1; i <= 100; i++) { same(i, 0); if (i !== 100) restrict(i); }
});
fixture("search", "search", 200, 50, 0, () => {});
fixture("searchGrouped", "search", 200, 50, 0, ({ same }) => {
  for (let i = 1; i < 128; i++) if (i % 32) same(i, i - i % 32);
});

if (values.wide) {
  for (const n of [59, 199]) for (const pattern of ["fan", "line"]) {
    fixture(pattern + n, "walk", 1 + n * 32, n + 1, 2, ({ edge, same }) => {
      for (let i = 1; i <= n; i++) {
        edge(i, 0);
        for (let j = 1; j < 32; j++) {
          const other = pattern === "fan" ? i : i + (j - 1) * n;
          if (j % 2) same(i + j * n, other);
          else same(other, i + j * n);
        }
      }
    });
  }
}
fixture("sparse", "node", 10004, 200, 2, ({ edge }) => {
  edge(1, 0);
  for (let i = 3; i < 10004; i++) edge(i, 2);
});
cases.push({ org: "sparse", urn: id(0), cap: 200, depth: 2, mode: "walk" });
fixture("active", "node", 1, 1, 1, () => {});
fixture("interleaved", "node", 3, 1, 1, ({ same }) => { same(0, 1); });

async function seed(db) {
  // Load the same bounded parameter blocks through both adapters.
  const select = n => Array.from({ length: n }, (_, i) => "json_extract(value, '$[" + i + "]')").join(", ");
  async function add(sql, rows) {
    for (let i = 0; i < rows.length; i += 250) {
      await db.prepare(sql).bind(JSON.stringify(rows.slice(i, i + 250))).run();
    }
  }
  await add(`INSERT INTO objects (orgid, urn, card, event_time, audience, app, is_kind, event_id, updated_at)
    SELECT ${select(5)}, 'tasks', 'work', 'fixture', 0 FROM json_each(?)`, objects);
  await add(`INSERT INTO links (orgid, from_urn, rel, to_urn, event_id, event_time)
    SELECT ${select(4)}, 'fixture', 0 FROM json_each(?)`, links);
  // Agent view tests use synthetic, already indexed cards. Add a long
  // history of unrelated arrivals and claims in the very same organization.
  await db.prepare(`UPDATE objects SET is_kind = 'claim', card = '{"is":"claim","title":"Ready","state":"open"}'
    WHERE orgid = 'sparse' AND urn >= ?`).bind(id(3)).run();
  const addEvents = `INSERT INTO events
    (orgid, id, type, source, publisher_org, publisher_app, envelope, received_at, subject, subject_seq)
    SELECT ?1, 'event_' || printf('%06d', n),
      CASE WHEN ?1 = 'interleaved' AND n % 3 = 0 THEN 'com.admetos.drive.memory.created'
           ELSE 'com.admetos.tasks.work.edited' END,
      'adm://tasks', ?1, 'tasks', '{"time":"2026-12-01T00:00:00Z","actortype":"system"}', n,
      'urn:admetos:tasks:work:' || printf('%06d', s), row_number() OVER (PARTITION BY s ORDER BY n)
    FROM (
      SELECT n, CASE WHEN ?1 = 'sparse' THEN IIF(n = 1, 0, 2)
                     WHEN ?1 = 'active' THEN 0
                     WHEN n > 101 THEN 2 ELSE n % 2 END AS s
      FROM (WITH RECURSIVE ns(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ns WHERE n < 10001) SELECT n FROM ns)
    ) ORDER BY n`;
  for (const org of ["sparse", "active", "interleaved"]) await db.prepare(addEvents).bind(org).run();
}

const raw = new DatabaseSync(":memory:");
const plans = new Map();
const local = {
  prepare(sql) {
    const stmt = raw.prepare(sql);
    return { bind(...params) {
      if (values.plan && !plans.has(sql)) {
        plans.set(sql, raw.prepare("EXPLAIN QUERY PLAN " + sql).all(...params).map(row => row.detail));
      }
      return {
        all() { return { results: stmt.all(...params) }; },
        run() { return stmt.run(...params); },
      };
    } };
  },
};
const runtime = values.worker && localEvents(code.text);
const regular = value => JSON.parse(JSON.stringify(value));
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const report = [];
try {
  const ddl = migrations.filter(statement => (!values.control && !values.noIndex) || !statement.includes("links_same_as_"));
  for (const statement of ddl) raw.exec(statement);
  await seed(local);
  const stats = () => raw.prepare("SELECT name, sum(pgsize) AS bytes FROM dbstat GROUP BY name").all();
  const indexes = stats().filter(row => /links/.test(row.name));
  plans.clear();
  if (runtime) {
    const db = await runtime.getD1Database("DB");
    await migrate(db, ddl);
    await seed(db);
  }
  for (const request of cases) {
    const { org, mode } = request;
    const first = regular(await measure(local, request));
    const { cost, value } = first;
    const times = [];
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      const found = await measure(local, request);
      times.push(performance.now() - start);
      assert.deepEqual(regular(found), first, "Different answer on repeat");
    }
    times.sort((a, b) => a - b);
    const nodes = mode === "walk" ? value.nodes : mode === "search" ? value : [value];
    const names = nodes.reduce((n, node) => n + node.urns.length, 0);
    const truncated = value.truncated ?? nodes.some(node => node.truncated);
    let visited = null;
    if (runtime) {
      const res = await runtime.dispatchFetch("https://local.test/measure", { method: "POST", body: JSON.stringify(request) });
      const text = await res.text();
      assert.equal(res.status, 200, text.slice(0, 500));
      const found = JSON.parse(text);
      visited = found.cost.visited;
      found.cost.visited = null;
      assert.deepEqual(found, first, "D1 disagrees with SQLite for " + org);
    }
    if (mode === "node" && ["sparse", "active", "interleaved"].includes(org)) {
      const eligible = Array.from({ length: org === "sparse" ? 1 : org === "active" ? 10001 : 101 }, (_, i) => i + 1)
        .filter(n => org !== "interleaved" || n % 3).reverse();
      assert.deepEqual(value.recent.map(row => row.id), eligible.slice(0, 10).map(i => "event_" + String(i).padStart(6, "0")));
      assert.equal(truncated, eligible.length > 10);
    }
    if (/^(fan|line)/.test(org)) {
      assert.equal(nodes.length, request.cap);
      assert.equal(names, 1 + (request.cap - 1) * 32);
      assert.equal(truncated, false);
    }
    const entry = { org, mode, nodes: nodes.length, names, truncated, ...cost, visited, digest: digest(value),
      sqliteMedianMs: Number(times[Math.floor(times.length / 2)].toFixed(3)) };
    report.push(entry);
    console.error(org, mode, nodes.length, names, truncated, cost.sql, visited, entry.sqliteMedianMs);
  }
  const version = raw.prepare("SELECT sqlite_version() AS v").get().v;
  console.log(JSON.stringify({
    runtime: process.version, sqlite: version, control: !!values.control, workerd: !!runtime, runs,
    wide: !!values.wide, statements: ddl.length, objects: objects.length, links: links.length, indexes, report,
    ...(values.plan ? { plans: [...plans.entries()] } : {}),
  }, null, 2));
} finally {
  raw.close();
  if (runtime) await runtime.dispose();
}
