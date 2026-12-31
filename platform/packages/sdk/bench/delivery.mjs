// Service request counts on identical SQLite snapshots. No service latency model.
import { strict as assert } from "node:assert";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EVENTS_AUDIENCE, EventEnvelope, ObjectUrn, toolAction } from "@admetos/contracts";
import { SDK_VERSION, defineApp, z } from "@admetos/sdk/app";
import { geometry } from "@admetos/sdk/geometry";
import { outbox } from "@admetos/sdk/outbox";
import { records } from "@admetos/sdk/records";
import { sqliteStore } from "@admetos/sdk/storage";

const events = 4096, limit = 100;
const batchSizes = [1, 16, 100];
const place = geometry();
const schema = z.strictObject({ label: z.string() });
const type = "com.admetos.demo.profile.changed";
const app = defineApp({
  manifest: {
    manifestVersion: 1, id: "demo", name: "Demo", description: "Publisher comparison",
    homepage: "https://demo.example", publisher: { name: "Demo", url: "https://demo.example" },
    auth: { redirectUris: ["https://demo.example/callback"], scopes: ["openid", "context:write", "events:publish"] },
    mcp: { url: "https://demo.example/mcp" },
    objects: [{ kind: "profile", is: "document", url: "https://demo.example/profiles/{id}" }],
    events: { publishes: [{ type }], subscribes: [] },
  },
  tools: {
    write: {
      description: "Create a profile", scopes: ["context:write"], input: z.strictObject({ urn: ObjectUrn, label: z.string() }),
      output: z.strictObject({ version: z.number() }), policy: { effect: "write", target: { argument: "urn" } },
    },
  },
});

function connection(path) {
  const db = new DatabaseSync(path);
  // Only copying closed files. Keep the count experiment independent of fsync times.
  db.exec("PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF");
  return { db, store: sqliteStore(db) };
}

const grantFor = (orgId) => ({ installationId: "installation." + orgId, revision: 1 });
const dir = mkdtempSync(join(tmpdir(), "sdk-publisher-"));
const now = Date.now();
const at = Math.floor(now / 1000);
const trace = "00-11111111111111111111111111111111-2222222222222222-01";

async function seed({ owners, alternate }) {
  const partitions = Array.from({ length: owners }, (_, i) => {
    const path = join(dir, i + ".db");
    const { db, store } = connection(path);
    return { path, db, store, rows: [] };
  });
  let index = 0;
  const collection = records({
    app, kind: "profile", event: "changed", schemaVersion: 1, schema, now: () => now + index,
    current: (_, ctx) => grantFor(ctx.route.orgId),
    store: ({ home }) => partitions[owners === 1 ? 0 : home >>> 21].store,
  });
  try {
    for (; index < events; index++) {
      const orgId = alternate && index % 2 ? "org_example2" : "org_example1";
      const urn = "urn:admetos:demo:profile:" + index;
      const route = place.route(orgId, urn);
      const value = { label: "Private " + index };
      const action = await toolAction("demo", "write", app.manifest.mcp.tools[0], { urn, ...value });
      const request = {
        action, grant: grantFor(orgId), route, appId: "demo", idempotencyKey: "create-" + index,
        signal: new AbortController().signal, traceparent: trace,
        principal: { kind: "person", id: "usr_example1", role: "member", org: { id: orgId, slug: "example" },
          delegation: [], issuedAt: at, expiresAt: at + 3600, scopes: ["context:write"] },
      };
      const receipt = await collection.change(request, 0, value);
      const owner = owners === 1 ? 0 : Math.floor(route.home / 2 ** 21);
      partitions[owner].rows.push({ orgId, urn, id: receipt.eventId });
    }
  } finally {
    for (const p of partitions) p.db.close();
  }
  return partitions;
}

async function drain(partitions, batchSize) {
  const ids = new Set();
  const sizes = {};
  let tokens = 0, posts = 0, checks = 0, sweeps = 0, largest = 0, peakBytes = 0;
  for (const { path, rows } of partitions) {
    const copy = join(dir, "trial.db");
    copyFileSync(path, copy);
    const { db, store } = connection(copy);
    let index = 0, pending, failed;
    const sender = outbox({
      app, store, clientId: "demo", clientSecret: "fixture", now: () => now + events, onRequest() {},
      current: (_, target) => { checks++; return grantFor(target.orgId); },
      fetch: async (url, init) => {
        try {
          const headers = new Headers(init.headers);
          assert.equal(headers.get("traceparent").split("-")[1], trace.split("-")[1]);
          if (String(url).endsWith("/oauth2/token")) {
            const form = new URLSearchParams(init.body);
            assert.equal(form.get("resource"), EVENTS_AUDIENCE);
            assert.equal(form.get("scope"), "events:publish");
            assert.equal(form.get("org"), rows[index].orgId);
            assert.equal(pending, undefined);
            pending = "token" + ++tokens;
            return Response.json({ access_token: pending, token_type: "Bearer", scope: "events:publish" });
          }
          assert(String(url).endsWith("/v1/events"));
          assert(pending);
          assert.equal(headers.get("authorization"), "Bearer " + pending);
          pending = undefined;
          const body = JSON.parse(init.body).events;
          const bytes = Buffer.byteLength(init.body);
          assert(bytes <= 256 * 1024);
          assert(body.length > 0 && body.length <= batchSize);
          peakBytes = Math.max(peakBytes, bytes);
          largest = Math.max(largest, body.length);
          sizes[body.length] = (sizes[body.length] ?? 0) + 1;
          const org = rows[index].orgId;
          const accepted = body.map((item) => {
            const e = EventEnvelope.parse(item);
            const expected = rows[index++];
            assert.equal(e.orgid, org);
            assert.equal(e.orgid, expected.orgId);
            assert.equal(e.subject, expected.urn);
            assert.equal(e.id, expected.id);
            assert.equal(e.idempotencykey, "sdk." + expected.id);
            assert.equal(e.type, type);
            assert.equal(e.traceparent, trace);
            assert.deepEqual(e.data, { version: 1 });
            assert(!ids.has(e.id));
            ids.add(e.id);
            return e.id;
          });
          posts++;
          return Response.json({ accepted });
        } catch (error) { failed = error; throw error; }
      },
    });
    try {
      while (index < rows.length) {
        const expected = Math.min(limit, rows.length - index);
        const report = await sender.drain({ limit, ...(batchSize === 1 ? {} : { batchSize }) });
        if (failed) throw failed;
        assert.deepEqual(report, { claimed: expected, sent: expected, pending: 0, dead: 0, superseded: 0 });
        sweeps++;
      }
      assert.equal(sender.nextAttemptAt(), undefined);
      assert.equal(pending, undefined);
    } finally { db.close(); }
  }
  assert.equal(tokens, posts);
  assert.equal(checks, 2 * events);
  assert.equal(ids.size, events);
  return { batchSize, sweeps, tokens, posts, checks, accepted: ids.size, sizes, largest, peakBytes };
}

const cases = [];
try {
  for (const [name, owners, alternate] of [["local", 1, false], ["dispersed", 8, false], ["alternating", 1, true]]) {
    const partitions = await seed({ owners, alternate });
    const trials = [];
    for (const width of batchSizes) trials.push(await drain(partitions, width));
    cases.push({ name, owners, workspaces: alternate ? 2 : 1, rows: partitions.map((p) => p.rows.length), trials });
    for (const partition of partitions) rmSync(partition.path);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(JSON.stringify({ experiment: 1, sdk: SDK_VERSION, node: process.version, events, limit, cases }, null, 2));
