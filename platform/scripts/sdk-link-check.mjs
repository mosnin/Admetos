// Local comparison of Graph link pages, including the app's actual
// authorization, query parsing, cursor and projection code.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { compileEvents, localEvents, migrate, migrations } from "./sdk-worker-sql.mjs";

const { values } = parseArgs({ options: { worker: { type: "boolean" }, control: { type: "string" } } });
const options = {};
if (values.control) {
  const contents = readFileSync(values.control, "utf8");
  options.plugins = [{ name: "control", setup(build) {
    build.onLoad({ filter: /\/events\/src\/graph\.ts$/ }, () => ({ contents, loader: "ts" }));
  } }];
}
const code = await compileEvents(`
import { createApp } from "./src/app.ts";
import { memoryProvider } from "@admetos/sdk/realtime";
export { formatUrn, ObjectCard, GRAPH_LIMITS } from "@admetos/contracts";
export { encodeCursor } from "./src/graph.ts";
export { httpGraph } from "../mcp/src/graph.ts";

export async function read(raw, request) {
  let statements = 0, visits = null;
  const db = {
    prepare(sql) {
      const query = raw.prepare(sql);
      return { bind(...args) {
        return { async all() {
          statements++;
          const reply = await query.bind(...args).all();
          if (typeof reply.meta?.rows_read === "number") visits = (visits ?? 0) + reply.meta.rows_read;
          return reply;
        } };
      } };
    },
  };
  const app = createApp({
    db, queue: { async sendBatch() {} }, realtime: memoryProvider(),
    async verify(token) {
      if (token !== "mcp") throw new Error("fixture only");
      return {
        app: "mcp", sub: "mcp", aud: "urn:admetos:events", client_id: "mcp", scope: "events:read",
        org: { id: "org_sample00", name: "Sample", slug: "sample", role: "app" },
      };
    },
    installations: { async grant() { return { scopes: [], subscribes: [] }; } },
  });
  const res = await app.fetch(request, { DB: raw });
  const headers = new Headers(res.headers);
  headers.set("x-visits", String(visits));
  headers.set("x-statements", String(statements));
  return new Response(res.body, { headers, status: res.status });
}
export default { async fetch(req, env) { return read(env.DB, req); } };
`, options);
const { read, encodeCursor, httpGraph, formatUrn, ObjectCard, GRAPH_LIMITS } =
  await import("data:text/javascript;base64," + Buffer.from(code.contents).toString("base64"));
const mf = values.worker && localEvents(code.text);
const raw = new DatabaseSync(":memory:");
const plans = new Set();
const local = {
  prepare(sql) {
    const s = raw.prepare(sql);
    return { bind(...params) {
      return {
        all() {
          for (const p of raw.prepare("EXPLAIN QUERY PLAN " + sql).all(...params)) plans.add(p.detail);
          return { results: s.all(...params) };
        },
        run() { s.run(...params); },
      };
    } };
  },
};
const root = "urn:admetos:notes:doc:root";
const wide = "urn:admetos:notes:doc:wide";
const ids = i => formatUrn("notes", "doc", String(i).padStart(5, "0"));
const longApp = "a".repeat(40), longKind = "d".repeat(40);
const long = i => formatUrn(longApp, longKind, String(i).padStart(128, "0"));
const restricted = JSON.stringify({ principals: ["usr_another1"], teams: [] });
const card = JSON.stringify(ObjectCard.parse({ is: "document", title: "\u0001".repeat(200), excerpt: "\u0002".repeat(500) }));
const digest = s => createHash("sha256").update(s).digest("hex");
async function seed(db) {
  const run = (sql, ...params) => db.prepare(sql).bind(...params).run();
  const count = n => `WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n < ${n})`;
  const name = "'urn:admetos:notes:doc:' || printf('%05d',n)";
  const insert = "INSERT INTO objects (orgid,urn,app,is_kind,card,audience,deleted,event_id,event_time,updated_at)";
  await run(`${count(12010)} ${insert}
    SELECT 'org_sample00', ${name}, 'notes','document',NULL,
      CASE WHEN n BETWEEN 9000 AND 9999 THEN ? END, n % 2, 'fixture01', 0, 0
    FROM seq WHERE n BETWEEN 9000 AND 9999 OR n=1`, restricted);
  const links = "INSERT INTO links (orgid,from_urn,rel,to_urn,to_is,to_title,event_id,event_time)";
  for (const out of [true, false]) {
    await run(`${count(12010)} ${links} SELECT 'org_sample00',
      ${out ? "?" : name}, 'about', ${out ? name : "?"},
      'document', 'Hint', 'fixture01', 0 FROM seq`, root);
    await run(`${links} VALUES ('org_sample00', ?,'mentions',?,'document','Second','fixture02',0)`,
      out ? root : ids(12009), out ? ids(12009) : root);
  }
  for (let n = 0; n <= 100; n += 16) {
    const rows = Array.from({ length: Math.min(16, 101 - n) }, (_, i) => long(i + n));
    await run(`${insert} SELECT 'org_sample00', value, ?, 'document', ?, NULL,0,'fixture03',0,0 FROM json_each(?)`,
      longApp, card, JSON.stringify(rows));
    for (const out of [true, false]) {
      await run(`${links} SELECT 'org_sample00', ${out ? "?" : "value"}, 'result_of', ${out ? "value" : "?"},
        'document', ?, ?, 0 FROM json_each(?)`, wide, "\u0003".repeat(200), "e".repeat(128), JSON.stringify(rows));
    }
  }
}

const origin = "https://graph.test";
const headers = { authorization: "Bearer mcp" };
async function fetchPage(params) {
  const url = origin + "/v1/links?" + new URLSearchParams(params);
  const response = await read(local, new Request(url, { headers }));
  const text = await response.text();
  assert.equal(response.status, 200, text.slice(0, 250));
  const sql = Number(response.headers.get("x-statements"));
  let visited = null;
  if (mf) {
    const worker = await mf.dispatchFetch(url, { headers });
    assert.equal(worker.status, 200);
    const other = await worker.text();
    assert.equal(digest(text), digest(other));
    assert.equal(sql, Number(worker.headers.get("x-statements")));
    visited = Number(worker.headers.get("x-visits"));
    assert(visited > 0);
  }
  return { body: JSON.parse(text), cost: { sql, visited, bytes: Buffer.byteLength(text), digest: digest(text) } };
}
function related(l) {
  const { rel, urn, is, title, object, time } = l;
  return { rel, urn, ...(object ? { object } : { ...(is ? { is } : {}), ...(title ? { title } : {}) }), time };
}
const report = [];
try {
  for (const sql of migrations) raw.exec(sql);
  await seed(local);
  if (mf) {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    await seed(db);
  }
  for (const direction of ["outgoing", "incoming"]) {
    const key = (i, rel = "about") => direction === "outgoing" ? [rel, ids(i)] : [ids(i), rel];
    const ordered = Array.from({ length: 12011 }, (_, i) => i).filter(i => i < 9000 || i >= 10000).map(i => key(i));
    ordered.push(key(12009, "mentions"));
    ordered.sort(([a,b], [c,d]) => a < c ? -1 : a > c ? 1 : b < d ? -1 : b > d ? 1 : 0);
    for (const n of [-1, 8998, 10999, 12008, 12009, 12010]) {
      const pair = key(n);
      const start = n === -1 ? 0 : 1 + ordered.findIndex(([a,b]) => a === pair[0] && b === pair[1]);
      assert(n === -1 || start > 0);
      const params = { urn: root, direction, limit: "10", ...(n < 0 ? {} : { after: encodeCursor(pair) }) };
      const { body, cost } = await fetchPage(params);
      const expected = ordered.slice(start, start + 10);
      assert.deepEqual(body[direction].map(({ rel, urn }) => direction === "outgoing" ? [rel, urn] : [urn, rel]), expected);
      assert.equal(body.next[direction], start + 10 < ordered.length ? encodeCursor(expected.at(-1)) : null);
      for (const row of body[direction]) {
        assert.equal(row.object, undefined);
        assert.equal(row.title, direction === "outgoing" ? row.rel === "about" ? "Hint" : "Second" : undefined);
      }
      report.push({ direction, n, count: expected.length, ...cost });
    }
  }
  const params = { urn: wide, direction: "both", limit: "100" };
  const full = await fetchPage(params);
  // Older services ignore the view parameter and always return the full body.
  const projected = await fetchPage(values.control ? params : { ...params, view: "related" });
  const want = structuredClone(full.body);
  for (const d of ["outgoing", "incoming"]) {
    assert.equal(want[d].length, 100);
    assert(want.next[d]);
    want[d] = want[d].map(related);
  }
  const supported = projected.cost.digest !== full.cost.digest;
  assert.equal(supported, !values.control);
  if (supported) assert.deepEqual(projected.body, want);
  assert(full.cost.bytes > GRAPH_LIMITS.graphBytes);
  assert(Buffer.byteLength(JSON.stringify(want)) <= GRAPH_LIMITS.graphBytes);
  const accepted = [];
  for (const old of [true, false]) {
    const client = httpGraph({ eventsUrl: origin, fetch: async url => {
      if (supported) assert.equal(new URL(url).searchParams.get("view"), "related");
      return Response.json(old ? full.body : projected.body);
    } });
    const result = client.links("mcp", wide, { direction: "both", limit: 100 }, new AbortController().signal);
    if (!old && supported) {
      assert.deepEqual(await result, want);
      accepted.push(true);
    } else {
      await assert.rejects(result, { code: "payload_too_large" });
      accepted.push(false);
    }
  }
  console.log(JSON.stringify({
    runtime: process.version, workerd: !!mf, control: !!values.control, report,
    large: { supported, accepted, full: full.cost, projected: projected.cost, expected: digest(JSON.stringify(want)) },
    plans: [...plans],
  }, null, 2));
} finally {
  raw.close();
  if (mf) await mf.dispose();
}
