// Optional local workerd + D1 integration. No Cloudflare account or network credentials.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { RECORD_VIEW_PATH, RECORD_VIEW_SCHEMA } from "../packages/contracts/dist/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const events = createRequire(new URL("../apps/events/package.json", import.meta.url));
const wrangler = createRequire(events.resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions } = wrangler("miniflare");
const { build } = wrangler("esbuild");
const source = `
import { createApp } from "./src/app.ts";
import { memoryProvider } from "@admetos/sdk/realtime";
export default {
  fetch(request, env) {
    const app = createApp({
      db: env.DB, queue: { async sendBatch() {} }, realtime: memoryProvider(),
      async verify(token) {
        if (token !== "notes" && token !== "mcp") throw new Error("fixture only");
        return {
          app: token, sub: token, aud: "urn:admetos:events", client_id: token,
          scope: token === "notes" ? "events:publish events:read" : "events:read",
          org: { id: "org_sample00", name: "Sample", slug: "sample", role: "app" },
        };
      },
      installations: { async grant() { return { scopes: ["events:publish"], subscribes: [] }; } },
    });
    return app.fetch(request, env);
  },
};
`;
const bundle = await build({
  stdin: { contents: source, resolveDir: root + "apps/events" },
  platform: "browser", conditions: ["workerd", "worker", "browser"], format: "esm", target: "es2022",
  bundle: true, write: false, external: ["node:*"], logLevel: "error",
});
const migrations = JSON.parse(execFileSync("python3", ["-IBS", "-c", `
from pathlib import Path
import sqlite3, json
out=[]
for f in sorted(Path('apps/events/migrations').glob('*.sql')):
    sql=''
    for line in f.read_text().splitlines(keepends=True):
        if line.lstrip().startswith('--'):
            continue
        for i,c in enumerate(line):
            sql+=c
            if c==';' and sqlite3.complete_statement(sql):
                out.append(sql.strip())
                sql=''
                if line[i+1:].lstrip().startswith('--'):
                    break
    if sql.strip():
        raise RuntimeError(str(f))
print(json.dumps(out))
`], { cwd: root, encoding: "utf8" }));
const options = {
  modules: true, script: bundle.outputFiles[0].text,
  compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
  cf: false, d1Databases: ["DB"], host: "127.0.0.1", port: 0,
};
const mf = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options);

const subject = "urn:admetos:notes:note:1";
const link = { rel: "mentions", urn: "urn:admetos:sales:lead:7", title: "A lead" };
function change(n, links = [], visibility = "workspace") {
  const deleted = visibility === "deleted";
  return {
    id: "test-event-" + n, orgid: "org_sample00", source: "adm://notes", subject,
    type: "com.admetos.notes.note." + (deleted ? "deleted" : "changed"),
    time: new Date(6000 - n).toISOString(), specversion: "1.0", dataschema: RECORD_VIEW_SCHEMA,
    actortype: "system", actorid: "notes", idempotencykey: "sdk.test-event-" + n,
    data: { viewVersion: 1, version: n, revision: n, visibility, links,
      ...(deleted ? {} : { object: { is: "document", title: "Memo " + n } }),
      ...(visibility === "workspace" ? {} : { audience: { principals: [], teams: [] } }),
    },
  };
}
const send = async (events, status = 200) => {
  const res = await mf.dispatchFetch("https://bus.example" + RECORD_VIEW_PATH, {
    method: "POST", headers: { authorization: "Bearer notes", "content-type": "application/json" },
    body: JSON.stringify({ events }),
  });
  const text = await res.text();
  assert.equal(res.status, status, text);
  if (status === 200) assert.deepEqual(JSON.parse(text), { accepted: events.map(e => e.id), viewVersion: 1 });
};
const relations = async (expected, reader = "mcp") => {
  const res = await mf.dispatchFetch("https://bus.example/v1/links?urn=" + subject, {
    headers: { authorization: "Bearer " + reader },
  });
  if (!expected) return assert.equal(res.status, 404);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).outgoing.map(e => e.urn), expected);
};

try {
  const db = await mf.getD1Database("DB");
  for (const sql of migrations) {
    try { await db.prepare(sql).run(); }
    catch (error) { throw new Error("Local migration failed at " + sql.slice(0, 100), { cause: error }); }
  }
  await send([change(2), change(1, [link])]);
  await relations([]);
  await send([change(3, [link]), change(3, [link])]);
  await relations([link.urn]);
  await send([change(4), { ...change(2), id: "disagreement", idempotencykey: "disagreement" }], 422);
  await relations([link.urn]);
  await send([change(4, [link], "restricted")]);
  await relations(null);
  await relations([link.urn], "notes");
  await send([change(5, [], "deleted"), change(1, [link])]);
  await relations(null);
  await relations([], "notes");
  await send([change(6)]);
  await relations([]);
  const current = await db.prepare("SELECT view_revision, event_id FROM objects").first();
  assert.deepEqual(current, { view_revision: 6, event_id: "test-event-6" });
  const log = await db.prepare("SELECT COUNT(*) AS n FROM events").first();
  assert.equal(log.n, 6);
  console.log(JSON.stringify({ engine: "local workerd", statements: migrations.length,
    accepted: log.n, finalRevision: current.view_revision, workerBytes: bundle.outputFiles[0].contents.length }));
} finally {
  await mf.dispose();
}
