// Optional local workerd + D1 integration. No Cloudflare account or network credentials.
import assert from "node:assert/strict";
import { RECORD_VIEW_PATH, RECORD_VIEW_SCHEMA } from "../packages/contracts/dist/index.js";
import { compileEvents, localEvents, migrate, migrations } from "./sdk-worker-sql.mjs";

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
const bundle = await compileEvents(source);
const mf = localEvents(bundle.text);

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
  await migrate(db);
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
    accepted: log.n, finalRevision: current.view_revision, workerBytes: bundle.contents.length }));
} finally {
  await mf.dispose();
}
