// Pull work at the boundary between Events and its store. Uses the actual
// pull, lag and receipt code. The fixture bypasses HTTP and installation lookup.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { compileEvents, localEvents, migrate, migrations } from "./sdk-worker-sql.mjs";
import { EventEnvelope, dataBytes, matchesFilter, mayReceiveEvent } from "../packages/contracts/dist/index.js";

const { values } = parseArgs({ options: {
  worker: { type: "boolean" }, control: { type: "string" }, noIndex: { type: "boolean" }, noActive: { type: "boolean" },
  runs: { type: "string", default: "5" }, guard: { type: "string", default: "required" },
} });
const runs = Number(values.runs);
assert(Number.isInteger(runs) && runs > 0 && runs <= 100);
const options = {};
assert(["required", "catalog", "unguarded"].includes(values.guard));
if (values.control) {
  assert.equal(values.guard, "required");
  options.plugins = [{ name: "control", setup(build) {
    build.onLoad({ filter: /\/events\/src\/(consumers|receipts)\.ts$/ }, ({ path }) => ({
      contents: readFileSync(values.control + "/" + path.split("/").at(-1), "utf8"), loader: "ts",
    }));
  } }];
} else if (values.guard !== "required") {
  // Experimental controls only. Remove the two index requirements, then
  // optionally disable the recursive anchor when the catalog lacks it.
  options.plugins = [{ name: "catalog-control", setup(build) {
    build.onLoad({ filter: /\/events\/src\/consumer-log\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const clause = " INDEXED BY pull_topic";
      assert.equal(source.split(clause).length, 3);
      const unguarded = source.replaceAll(clause, "");
      if (values.guard === "unguarded") return { contents: unguarded, loader: "ts" };
      const union = "           UNION ALL";
      assert.equal(unguarded.split(union).length, 2);
      const guard = "           WHERE EXISTS (SELECT 1 FROM sqlite_schema WHERE type='index' AND name='pull_topic' AND tbl_name='events')";
      return { contents: unguarded.replace(union, guard + "\n" + union), loader: "ts" };
    });
  } }];
}
const bundle = await compileEvents(`
import { pull, lagOf } from "./src/consumers.ts";
export async function read(raw, id, max, measure = true) {
  const stats = { calls: 0, statements: 0, rowsRead: 0, rowsWritten: 0, rows: 0, envelopes: 0, envelopeBytes: 0 };
  const count = result => {
    stats.statements++;
    stats.rowsRead += result.meta?.rows_read ?? 0;
    stats.rowsWritten += result.meta?.rows_written ?? 0;
    for (const row of result.results ?? []) {
      stats.rows++;
      if (row.envelope) {
        stats.envelopes++;
        stats.envelopeBytes += row.envelope.length; // ASCII throughout these fixtures
      }
    }
    return result;
  };
  const db = measure ? {
    prepare(sql) {
      return { bind(...values) {
        let statement;
        try { statement = raw.prepare(sql).bind(...values); }
        catch (error) {
          // A missing index fails at prepare in SQLite and at execution in D1.
          stats.calls++;
          throw error;
        }
        return {
          statement,
          async all() { stats.calls++; return count(await statement.all()); },
          async run() { stats.calls++; return count(await statement.run()); },
          async first() { return (await this.all()).results[0] ?? null; },
        };
      } };
    },
    async batch(stmts) {
      stats.calls++;
      return (await raw.batch(stmts.map(s => s.statement))).map(count);
    },
  } : raw;
  const get = () => db.prepare("SELECT * FROM consumers WHERE id = ?").bind(id).first();
  const row = await get(), now = 2_000_000;
  const out = await pull(db, row, max, row.lease_ms, now);
  const lag = await lagOf(db, await get(), now);
  return {
    stats, lag, full: out.full, dead: out.deadLettered,
    // Handles contain a random component. Compare decisions by event and attempt.
    items: out.events.map(e => [Number(e.id.split(".")[0]), e.attempt, e.event.id, e.event.data?.text?.length ?? 0]),
  };
}
export default { async fetch(req, env) {
  const { id, max } = await req.json();
  return Response.json(await read(env.DB, id, max));
} };
`, options);
const { read } = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));
const mf = values.worker && localEvents(bundle.text);
const sqlite = new DatabaseSync(":memory:");
const plans = new Set();
let explain = false;
const local = {
  prepare(sql) {
    const stmt = sqlite.prepare(sql);
    return { bind(...params) {
      if (explain) for (const p of sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...params)) plans.add(p.detail);
      return {
        first: () => stmt.get(...params) ?? null,
        all: () => ({ results: stmt.all(...params), meta: { changes: 0 } }),
        run: () => ({ results: [], meta: stmt.run(...params) }),
        batch: () => /^\s*SELECT/i.test(sql) ? { results: stmt.all(...params), meta: { changes: 0 } } : { results: [], meta: stmt.run(...params) },
      };
    } };
  },
  batch(stmts) {
    sqlite.exec("BEGIN");
    try {
      const out = stmts.map(s => s.batch());
      sqlite.exec("COMMIT");
      return out;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  },
};
const now = 2_000_000;
const all = "com.admetos.*";
const target = "com.admetos.notes.note.changed";
const other = "com.admetos.tasks.task.added";
const hidden = "com.admetos.drive.memory.remembered";
const id = "con_" + "1".repeat(32);
const groups = [
  ["empty", 0],
  ["sparse", 30_010],
  ["many", 12_500],
  ["large", 500, 64 * 1024 - 11],
  ["one", 500],
  ["hidden", 500],
  ["mixed", 1_500],
  ["four", 12_500],
  ["five", 12_500],
  ["six", 12_500],
  ["sixteen", 12_500],
  ["seventeen", 12_500],
  ["broad", 13_010],
];
const workloads = [
  { group: "empty" },
  { group: "sparse", name: "absent", filter: "com.admetos.notes.note.missing" },
  { group: "sparse", name: "exact", filter: target },
  { group: "sparse", name: "app", filter: "com.admetos.notes.*" },
  { group: "sparse", name: "entity", filter: "com.admetos.notes.note.*" },
  { group: "sparse", name: "cross", filter: "com.admetos.*.note.changed" },
  { group: "sparse", name: "anyVerb", filter: "com.admetos.*.note.*" },
  { group: "sparse", name: "later", filter: target, skip: 30_005 },
  { group: "many", name: "capped" },
  { group: "many", name: "delayed", delay: 500 },
  { group: "many", name: "full", delay: 1000 },
  { group: "many", name: "middle", skip: 8_500 },
  { group: "large", max: 1 },
  { group: "large", name: "ten", max: 10 },
  { group: "large", name: "hundred", max: 100 },
  { group: "large", name: "stalled", delay: 500 },
  { group: "large", name: "expired", expire: 250 },
  { group: "one", name: "hot", max: 100 },
  { group: "one", name: "blocked", delay: 1 },
  { group: "hidden", max: 100 },
  { group: "mixed", max: 100 },
  { group: "mixed", name: "back", skip: 1000, back: 500, max: 100 },
  { group: "many", name: "waiting", skip: 12_000, back: 12_000 },
  { group: "many", name: "oneDense", filter: "com.admetos.notes.*" },
  { group: "four", filter: "com.admetos.notes.*" },
  { group: "five", filter: "com.admetos.notes.*" },
  { group: "six", filter: "com.admetos.notes.*" },
  { group: "sixteen", filter: "com.admetos.notes.note.*" },
  { group: "seventeen", filter: "com.admetos.notes.note.*" },
  { group: "broad", filter: "com.admetos.*.note.*" },
];
const sets = new Map();
let base = 0;
for (const [name, n, bytes = 0] of groups) {
  const org = "org_sample_" + name;
  const fan = { four: 4, five: 5, six: 6, sixteen: 16, seventeen: 17 }[name];
  const type = fan ? `'com.admetos.notes.note.verb' || CAST(n%${fan} AS TEXT)` :
    name === "broad" ? `CASE WHEN n<=13000 THEN 'com.admetos.notes.item.verb' || CAST(n%130 AS TEXT) ELSE '${target}' END` :
    name === "sparse" ? `CASE WHEN n <= 30000 THEN '${other}' ELSE '${target}' END` :
    name === "hidden" ? `'${hidden}'` : `'${target}'`;
  const key = name === "one" ? "'one'" : name === "mixed" ? "CASE WHEN n%3=0 THEN NULL ELSE CAST(n%25 AS TEXT) END" : "CAST(n AS TEXT)";
  const subject = `'urn:admetos:notes:note:' || (${key})`;
  sets.set(name, { name, base, org, n, bytes, subject, type });
  base += n;
}
const run = async (db, sql, ...params) => db.prepare(sql).bind(...params).run();
async function seed(db) {
  let written = 0;
  for (const { n, subject, org, type, bytes } of sets.values()) {
    if (!n) continue;
    const sql = `WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n < ?1),
         rows AS (SELECT n, 'event-' || printf('%06d', n) AS id, ${subject} AS subject, ${type} AS type FROM numbers),
         batch AS (SELECT *, CASE type WHEN '${other}' THEN 'tasks' WHEN '${hidden}' THEN 'drive' ELSE 'notes' END AS app FROM rows)
         INSERT INTO events(orgid,id,type,source,publisher_org,publisher_app,envelope,received_at,subject)
         SELECT ?2,id,type,'adm://'||app,?2,app,
                json_patch(json_object('id',id,'orgid',?2,'type',type,'time','2026-01-01T00:00:00Z',
                  'specversion','1.0','source','adm://'||app,'actortype','system','actorid',app,
                  'datacontenttype','application/json','data',json_object('text',?3)), json_object('subject',subject)),
                n,subject FROM batch ORDER BY n`;
    const reply = await run(db, sql, n, org, "x".repeat(bytes));
    written += reply.meta.rows_written ?? 0;
  }
  return written;
}
async function reset(db, job) {
  const { group, filter = all, skip = 0, delay = 0, expire = 0, back = 0 } = job;
  const { base, org } = sets.get(group);
  for (const table of ["consumers","consumer_pending","receipts","dead_letters"]) await run(db, `DELETE FROM ${table} WHERE 1=1`);
  await run(db, `INSERT INTO consumers(id, orgid, app, name, filter, ack_floor, max_attempts, lease_ms, created_at)
      VALUES (?, ?, 'notes', 'sample', ?, ?, 3, 60000, 1)`, id, org, filter, base + skip);
  if (delay || expire || back) {
    await run(db, `INSERT INTO consumer_pending(consumer_id,seq,event_id,subject,attempts,leased_until,lease_id,redelivered_at)
        SELECT ?,seq,id,subject,?,?,?,? FROM events WHERE orgid=? ORDER BY seq LIMIT ?`,
      id, back ? 0 : expire ? 3 : 1, delay ? now + 1 : expire ? now - 1 : 0, expire ? "0".repeat(16) : null, back ? now - 1 : null,
      org, delay + expire + back);
  }
}

function oracle(job) {
  const { group, filter = all, skip = 0, delay = 0, expire = 0, back = 0, max = 10 } = job;
  const { base, org, bytes } = sets.get(group);
  const page = sqlite.prepare("SELECT seq,id,type,subject,received_at FROM events WHERE orgid=? ORDER BY seq").all(org)
    .filter(e => (e.seq > base + skip || e.seq <= base + back) && matchesFilter(filter, e.type));
  const blocked = new Set(page.slice(0, delay).map(e => e.subject).filter(x => x !== null));
  const items = [];
  let dead = 0, unseen = 0;
  for (const e of page.slice(0, back + 500)) {
    if (delay >= 1000 || items.length >= max) break;
    if (!mayReceiveEvent("notes", e.type)) { unseen++; continue; }
    if (blocked.has(e.subject) || e.seq <= base + delay) continue;
    if (e.seq <= base + expire) { dead++; continue; }
    if (e.subject !== null) blocked.add(e.subject);
    items.push([e.seq, 1, e.id, bytes]);
  }
  const left = page.length - dead - unseen;
  return {
    full: delay >= 1000, items, dead,
    lag: {
      pending: Math.min(10_000 + back, left), capped: left - back > 10_000, delayed: delay,
      inFlight: items.length, oldestPendingAgeMs: left ? now - page[dead + unseen].received_at : null, deadLettered: dead,
    },
  };
}
const report = [];
try {
  const ddl = migrations.filter(sql => {
    if (values.control && /ALTER TABLE consumers|pull_/i.test(sql)) return false;
    if (values.noActive && /CREATE INDEX pull_active/i.test(sql)) return false;
    return !(values.noIndex && /CREATE (?:UNIQUE )?INDEX pull_/i.test(sql));
  });
  for (const sql of ddl) sqlite.exec(sql);
  function size() {
    const read = name => Number(sqlite.prepare("PRAGMA " + name).get()[name]);
    return (read("page_count") - read("freelist_count")) * read("page_size");
  }
  const empty = size();
  const before = process.hrtime.bigint();
  await seed(local);
  const seedNs = Number(process.hrtime.bigint() - before);
  const allocation = { events: base, empty, withLog: size(), seedNs, rowsWritten: null };
  for (const { org, bytes } of sets.values()) {
    const row = sqlite.prepare("SELECT envelope FROM events WHERE orgid=? LIMIT 1").get(org);
    if (row) {
      const parsed = EventEnvelope.parse(JSON.parse(row.envelope));
      assert.equal(dataBytes(parsed.data), bytes + 11);
    }
  }
  let db;
  if (mf) {
    db = await mf.getD1Database("DB");
    await migrate(db, ddl);
    allocation.rowsWritten = await seed(db);
  }
  for (const job of workloads) {
    const name = job.name ?? job.group;
    const max = job.max ?? 10;
    const desired = oracle(job);
    await reset(local, job);
    if (name === "waiting") allocation.withWaiting = size();
    if (name === "full") allocation.withFull = size();
    explain = true;
    const { stats, ...result } = await read(local, id, max);
    explain = false;
    assert.deepEqual(result, desired, name);
    const expectedReceipts = sqlite.prepare("SELECT count(*) AS n FROM events WHERE seq IN (SELECT value FROM json_each(?)) AND subject IS NOT NULL")
      .get(JSON.stringify(result.items.map(i => i[0]))).n;
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM receipts").get().n, expectedReceipts);
    let visits = null;
    if (mf) {
      await reset(db, job);
      const response = await mf.dispatchFetch("https://events.test/pull", { method: "POST", body: JSON.stringify({ id, max }) });
      if (response.status !== 200) throw new Error(name + " on workerd: " + (await response.text()).slice(0, 500));
      const { stats: worker, ...work } = await response.json();
      assert.deepEqual(work, desired, name);
      const { rowsRead, rowsWritten, ...other } = worker;
      assert.deepEqual(other, (({ rowsRead, rowsWritten, ...rest }) => rest)(stats));
      assert(rowsRead > 0 && rowsWritten >= 0);
      visits = { rowsRead, rowsWritten };
      assert.equal((await db.prepare("SELECT count(*) AS n FROM receipts").first()).n, expectedReceipts);
    }
    const ns = [];
    for (let i = 0; i <= runs; i++) {
      await reset(local, job);
      const start = process.hrtime.bigint();
      const { stats: ignored, ...timed } = await read(local, id, max, false);
      const elapsed = Number(process.hrtime.bigint() - start);
      assert.deepEqual(timed, desired, name);
      if (i) ns.push(elapsed);
    }
    const { rowsRead, rowsWritten, ...store } = stats;
    report.push({ name, grants: result.items.length, dead: result.dead, receipts: expectedReceipts,
      digest: createHash("sha256").update(JSON.stringify(result)).digest("hex"), ...store, ...visits, ns });
  }
  console.log(JSON.stringify({ runtime: process.version, sqlite: process.versions.sqlite, workerd: !!mf,
    guard: values.control ? "original" : values.guard,
    control: !!values.control, topics: !values.control && !values.noIndex,
    active: !values.control && !values.noIndex && !values.noActive, allocation, report, plans: [...plans] }, null, 2));
} catch (error) {
  console.error("After " + report.length + " completed cases", String(error).slice(0, 1500));
  process.exitCode = 1;
} finally {
  sqlite.close();
  if (mf) await mf.dispose();
}
