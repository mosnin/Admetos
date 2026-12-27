// Local workerd + D1, actual HTTP handlers and compiled SDK. Optional
// --control <dir> uses earlier app.ts, consumers.ts and receipts.ts to
// create (and hold) a lease before upgrading the database and the Worker.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compileEvents, eventOptions, localEvents, localVersions, migrate, migrations } from "./sdk-worker-sql.mjs";

const { values: { control }, positionals } = parseArgs({ allowPositionals: true, options: { control: { type: "string" } } });
assert.equal(positionals.length, 1, "Supply an installed SDK example directory");
const req = createRequire(resolve(positionals[0], "package.json"));
const { consumerRegistry, pullConsumer } = await import(pathToFileURL(req.resolve("@admetos/sdk/consumers")));
const { eventsClient } = await import(pathToFileURL(req.resolve("@admetos/sdk/events")));
const source = `
import { createApp } from "./src/app.ts";
import { memoryProvider } from "@admetos/sdk/realtime";
export default {
  fetch(request, env) {
    const app = createApp({
      db: env.DB, queue: { async send() {}, async sendBatch() {} }, realtime: memoryProvider(),
      now: () => Number(request.headers.get("test-clock")),
      async verify(token) {
        if (token !== "notes" && token !== "inbox") throw new Error("local fixtures only");
        return {
          app: token, sub: token, aud: "urn:admetos:events", client_id: token,
          scope: token === "notes" ? "events:publish" : "events:subscribe",
          org: { id: "org_pulltest", name: "Example", slug: "example", role: "app" },
        };
      },
      installations: { async grant(org, name) {
        return name === "notes" ? { scopes: ["events:publish"], subscribes: [] } :
          { scopes: ["events:subscribe"], subscribes: ["com.admetos.notes.*"] };
      } },
    });
    return app.fetch(request, env);
  },
};
`;
const current = await compileEvents(source);
const old = control && await compileEvents(source, { plugins: [{ name: "earlier", setup(build) {
  build.onLoad({ filter: /\/events\/src\/(app|consumers|receipts)\.ts$/ }, ({ path }) => ({
    contents: readFileSync(control + "/" + path.split("/").at(-1), "utf8"), loader: "ts",
  }));
} }] });
const mf = localEvents((old || current).text);
const origin = "https://bus.example";
const config = { filter: "com.admetos.notes.*", start: "beginning", maxAttempts: 2, leaseSeconds: 30 };
const orgId = "org_pulltest", appId = "inbox", name = "tasks";
let now = 1_800_000_000_000;
const connection = {
  baseUrl: origin, token: appId,
  fetch(url, init) {
    assert.equal(new URL(url).origin, origin);
    return mf.dispatchFetch(url, { ...init, headers: { ...init.headers, "test-clock": String(now) } });
  },
};
const registry = consumerRegistry({ ...connection, orgId, appId });
const publisher = eventsClient({ ...connection, token: "notes" });
const event = (n, subject = "task-" + n) => ({
  id: "example-event-" + n, specversion: "1.0", orgid: orgId,
  type: "com.admetos.notes.task.completed", source: "adm://notes",
  subject: subject === null ? undefined : subject, time: new Date(now).toISOString(),
  actorid: "notes", actortype: "system", data: { n },
});
const publish = async (...events) => {
  const answer = await publisher.publish(events);
  assert.deepEqual(answer.accepted, events.map(e => e.id));
};
async function legacy(method, path, data, status = 200) {
  const r = await connection.fetch(origin + "/v1/consumers/" + name + path, {
    method, headers: { authorization: "Bearer " + appId, "content-type": "application/json" },
    ...(data !== undefined && { body: JSON.stringify(data) }),
  });
  const raw = await r.text();
  assert.equal(r.status, status, raw.slice(0, 250));
  return JSON.parse(raw);
}
const ids = events => events.map(e => e.id);
const numbers = batch => batch.events.map(item => item.event.data.n);
const accepted = (changes, ids) => assert.deepEqual(changes, { accepted: ids, stale: [] });
const later = s => now += 1000 * s;

try {
  let db = await mf.getD1Database("DB");
  const newSql = sql => /ALTER TABLE consumers|CREATE INDEX pull_/i.test(sql);
  await migrate(db, control ? migrations.filter(sql => !newSql(sql)) : migrations);
  const first = await legacy("PUT", "", config, 201);
  assert.equal(first.name, name);
  await publish(event(1, "one"), event(2, "one"), event(3), event(4, null), event(5, null));
  const original = await legacy("POST", "/pull", { max: 1 });
  assert.deepEqual(numbers(original), [1]);
  const prior = original.events[0].id;
  const { id } = await db.prepare("SELECT id FROM consumers WHERE name = ?").bind(name).first();
  if (old) {
    const { start, ...policy } = config;
    const guess = { consumerVersion: 1, name, id, orgId, appId, createdAt: now, ...policy };
    const exact = pullConsumer({ ...connection, binding: guess });
    for (const action of [
      () => registry.ensure(name, config), () => exact.pull(), () => exact.ack([prior]), () => exact.remove(),
    ]) await assert.rejects(action, { status: 404 });
    await assert.rejects(registry.list(), { code: "invalid_response" });
    const priorState = await legacy("GET", "");
    assert.equal(priorState.lag.inFlight, 1);
    await migrate(db, migrations.filter(newSql));
    await mf.setOptions(eventOptions(current.text));
    db = await mf.getD1Database("DB");
  }
  const { binding, created } = await registry.ensure(name, config);
  assert.equal(created, false);
  assert.equal(binding.id, id);
  assert.deepEqual(await registry.list(), [binding]);
  const client = pullConsumer({ ...connection, binding });
  assert.equal((await client.status()).lag.inFlight, 1);
  accepted(await client.extend([prior], { leaseSeconds: 90 }), [prior]);

  // Race callers under one clock. Every eligible event must be held once.
  const attempts = await Promise.all(Array.from({ length: 4 }, () => client.pull({ max: 10 })));
  const leased = attempts.flatMap(batch => batch.events);
  assert.deepEqual(numbers({ events: leased }), [3, 4, 5]);
  const firstThree = ids(leased);
  const delayed = firstThree.pop();
  accepted(await client.ack(firstThree), firstThree);
  accepted(await client.nack([delayed], { delaySeconds: 40 }), [delayed]);
  assert.deepEqual(await client.ack([delayed]), { accepted: [], stale: [delayed] });
  later(31);
  assert.deepEqual(numbers(await client.pull()), []);
  accepted(await client.ack([prior]), [prior]);
  const second = await client.pull();
  assert.deepEqual(numbers(second), [2]);
  accepted(await client.ack(ids(second.events)), ids(second.events));
  later(10);
  const retried = await client.pull();
  assert.deepEqual(numbers(retried), [5]);
  assert.equal(retried.events[0].attempt, 2);
  accepted(await client.nack(ids(retried.events)), ids(retried.events));
  assert.equal((await client.pull()).lag.deadLettered, 1);
  const { failures: [failure], next } = await client.deadLetters({ limit: 1 });
  assert.equal(failure.eventId, event(5).id);
  assert.equal(failure.id, next);
  assert.deepEqual((await client.deadLetters({ after: next })).failures, []);
  const replays = await Promise.allSettled([client.redeliver(next), client.redeliverBatch()]);
  const marked = replays.flatMap(r => {
    if (r.status === "fulfilled") return r.value;
    assert.equal(r.reason.status, 409);
    return [];
  });
  assert.deepEqual(marked, [next]);
  assert.deepEqual(await client.redeliver(next), []);
  const audit = await db.prepare("SELECT dead_letters FROM redelivery_audit WHERE target_id=?").bind(id).all();
  assert.deepEqual(audit.results.map(r => JSON.parse(r.dead_letters)), [[next]]);
  const replay = await client.pull();
  assert.deepEqual(numbers(replay), [5]);
  assert.equal(replay.events[0].attempt, 1);
  accepted(await client.ack(ids(replay.events)), ids(replay.events));
  assert.deepEqual((await client.deadLetters()).failures, []);
  assert.equal((await client.status()).lag.pending, 0);

  const more = Array.from({ length: 100 }, (_, i) => event(6 + i));
  await publish(...more);
  const hundred = await client.pull({ max: 100 });
  assert.deepEqual(numbers(hundred), more.map(e => e.data.n));
  const handles = ids(hundred.events);
  accepted(await client.extend(handles), handles);
  accepted(await client.ack(handles), handles);
  assert.equal((await client.status()).lag.pending, 0);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM receipts WHERE app = ?").bind(appId).first()).n, 102);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM consumer_pending").first()).n, 0);

  await client.remove();
  const replacement = await registry.ensure(name, { ...config, start: "now" });
  assert.notEqual(replacement.binding.id, id);
  await assert.rejects(client.pull(), { status: 404 });
  await assert.rejects(client.remove(), { status: 404 });
  assert.deepEqual((await registry.inspect(name)).binding, replacement.binding);
  console.log(JSON.stringify({
    versions: localVersions(), workerd: true, mixedUpgrade: !!old, events: 105, racedPulls: attempts.length,
    coalescedReceipts: 102, deadLettersReplayed: marked.length, audits: audit.results.length, pending: 0,
  }));
} finally {
  await mf.dispose();
}
