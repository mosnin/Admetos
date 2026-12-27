// Native SQLite process stops plus counts for one synthetic burst under three
// fixed deployment choices. The timer is a test port with a logical clock.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EventEnvelope, ObjectUrn, toolAction } from "@admetos/contracts";
import { ownerAlarms } from "@admetos/sdk/alarms";
import { SDK_VERSION, defineApp, z } from "@admetos/sdk/app";
import { geometry, homeOf, HOME_BITS } from "@admetos/sdk/geometry";
import { outbox } from "@admetos/sdk/outbox";
import { records } from "@admetos/sdk/records";
import { sqliteStore } from "@admetos/sdk/storage";

const appId = "demo", orgId = "org_example1", urn = "urn:admetos:demo:profile:0";
const epoch = 1_800_000_000_000, recovery = 30_000, lease = 90_000, pause = 10, page = 32;
const schema = z.strictObject({ label: z.string() });
const value = { label: "Synthetic" };
const grant = { installationId: "fixture", revision: 1 };
const action = (effect) => ({
  description: effect + " a profile", scopes: ["context:" + effect],
  input: z.strictObject({ urn: ObjectUrn }), output: z.strictObject({ version: z.number() }),
  policy: { effect, target: { argument: "urn" } },
});
const app = defineApp({
  manifest: {
    manifestVersion: 1, id: appId, name: "Demo", description: "Alarm scheduling fixture",
    homepage: "https://demo.example", publisher: { name: "Demo", url: "https://demo.example" },
    auth: { redirectUris: ["https://demo.example/callback"], scopes: ["openid", "context:write", "context:read", "events:publish"] },
    mcp: { url: "https://demo.example/mcp" },
    objects: [{ kind: "profile", is: "document", url: "https://demo.example/profiles/{id}" }],
    events: { publishes: [{ type: "com.admetos.demo.profile.changed" }], subscribes: [] },
  },
  tools: { read: action("read"), write: { ...action("write"), input: z.strictObject({ urn: ObjectUrn, value: schema }) } },
});

async function request(tool) {
  const at = Math.floor(Date.now() / 1000);
  const shape = app.manifest.mcp.tools.find((t) => t.name === tool);
  return {
    appId, grant, route: geometry().route(orgId, urn), signal: new AbortController().signal, idempotencyKey: "save-1",
    action: await toolAction(appId, tool, shape, tool === "read" ? { urn } : { urn, value }),
    traceparent: "00-11111111111111111111111111111111-2222222222222222-01",
    principal: { kind: "person", id: "usr_example1", role: "member", org: { id: orgId, slug: "example" },
      delegation: [], issuedAt: at, expiresAt: at + 3600, scopes: ["context:read", "context:write"] },
  };
}

function interrupt(stage) {
  assert.equal(process.argv[2], "--child");
  writeSync(1, stage);
  process.kill(process.pid, "SIGKILL");
}

// The synthetic runtime and the simulated receiving service use their own
// committed transactions. They share a disk here to simplify observation.
function host(file, stage) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  const store = sqliteStore(db);
  function hostState(tx) {
    const row = tx.get("app/runtime");
    return row ? JSON.parse(row) : { now: epoch, at: null, delivered: false };
  }
  function update(change) {
    store.transaction((tx) => {
      const state = hostState(tx);
      change(state);
      tx.put("app/runtime", JSON.stringify(state));
    });
  }
  const state = () => store.transaction(hostState);
  let time = state().now;
  const now = () => time;
  const timer = {
    async getAlarm() { return state().at; },
    async setAlarm(at) { update((s) => { s.at = at; }); },
    async deleteAlarm() { update((s) => { s.at = null; }); },
  };
  const alarms = ownerAlarms({ appId, store, timer, now, recoveryMs: recovery, yieldMs: pause });
  const collection = records({ app, kind: "profile", schemaVersion: 1, schema, store, now, current: () => grant, event: "changed" });
  const calls = (tx) => JSON.parse(tx.get("app/received") ?? "[]");
  const bus = outbox({
    app, store, now, current: () => grant, policy: { leaseMs: lease },
    issuer: "https://accounts.example", eventsUrl: "https://events.example",
    clientId: appId, clientSecret: "fixture", onRequest() {},
    async fetch(url, init) {
      if (url === "https://accounts.example/oauth2/token") {
        return Response.json({ access_token: "fixture", token_type: "Bearer", scope: "events:publish" });
      }
      assert.equal(url, "https://events.example/v1/events");
      const events = JSON.parse(init.body).events;
      assert.equal(events.length, 1);
      const event = EventEnvelope.parse(events[0]);
      assert.equal(event.subject, urn);
      assert.equal(event.idempotencykey, "sdk." + event.id);
      store.transaction((tx) => tx.put("app/received", JSON.stringify([...calls(tx), event.id])));
      if (stage === "submitted") interrupt(stage);
      return Response.json({ accepted: [event.id] });
    },
  });
  async function fire() {
    update((s) => {
      if (!s.delivered) {
        assert.ok(s.at !== null);
        time = s.now = Math.max(s.now, s.at);
        s.delivered = true;
        s.at = null;
      }
    });
    if (stage === "dequeued") interrupt(stage);
    const report = await alarms.wake(async () => {
      const result = await bus.drain({ limit: 1 });
      if (stage === "settled" && result.sent === 1) interrupt(stage);
      return result;
    });
    update((s) => { s.delivered = false; });
    return report;
  }
  async function snapshot() {
    const ctx = await request("read");
    const receipt = collection.receipt(ctx, "save-1");
    assert.ok(receipt?.eventId);
    assert.equal(receipt.version, 1);
    assert.deepEqual(collection.read(ctx).value, value);
    const ids = store.transaction(calls);
    assert.ok(ids.every((id) => id === receipt.eventId));
    const { now: at, at: next, delivered } = state();
    const job = alarms.next();
    assert.equal(job, bus.nextAttemptAt());
    return {
      at: at - epoch, alarm: next === null ? null : next - epoch, delivered,
      due: job === undefined ? null : job - epoch, version: receipt.version,
      submissions: ids.length, uniqueEvents: new Set(ids).size,
    };
  }
  return { alarms, collection, fire, snapshot, close: () => db.close() };
}

async function child(file, stage) {
  const h = host(file, stage);
  if (stage === "committed" || stage === "unprotected") {
    const change = async () => {
      await h.collection.change(await request("write"), 0, value);
      interrupt(stage);
    };
    if (stage === "committed") await h.alarms.protect(change);
    else await change();
  } else {
    if (stage === "settled") {
      // The first retry sees the outstanding claim. No second submission
      // is allowed until its lease expires.
      assert.equal((await h.fire()).claimed, 0);
      assert.equal((await h.snapshot()).alarm, recovery + lease);
    }
    await h.fire();
  }
  throw new Error("Did not interrupt at " + stage);
}

async function stops(dir) {
  const result = {};
  for (const stage of ["committed", "dequeued", "submitted", "settled", "unprotected"]) {
    const control = stage === "unprotected";
    const file = join(dir, control ? "control.db" : "covered.db");
    const proc = spawnSync(process.execPath, [import.meta.filename, "--child", file, stage], { timeout: 60_000, encoding: "utf8" });
    if (proc.error) throw proc.error;
    assert.equal(proc.signal, "SIGKILL", proc.stderr);
    assert.equal(proc.stdout, stage);
    const h = host(file);
    try {
      const row = result[stage] = await h.snapshot();
      if (control) {
        assert.equal(row.alarm, null);
        assert.equal(row.delivered, false);
        assert.equal(row.due, 0);
        assert.equal(await h.alarms.repair(), epoch + pause);
        assert.equal((await h.fire()).sent, 1);
        result.repaired = await h.snapshot();
      } else {
        assert.ok(row.delivered || row.alarm !== null);
        if (stage === "settled") {
          assert.equal((await h.fire()).claimed, 0);
          result.recovered = await h.snapshot();
        }
      }
    } finally { h.close(); }
  }
  for (const end of [result.recovered, result.repaired]) {
    assert.equal(end.alarm, null);
    assert.equal(end.delivered, false);
    assert.equal(end.due, null);
    assert.equal(end.uniqueEvents, 1);
  }
  assert.equal(result.recovered.submissions, 2);
  assert.equal(result.repaired.submissions, 1);
  return result;
}

// Equal-sized jobs arrive in one logical instant before the first wake.
// Independent actors run sequentially on an emptied in-memory SQLite table.
// Count actual SDK timer calls. Measure no machine or service latency here.
async function burst(store, profiles, submissions, depth) {
  const points = new Map();
  for (let i = 0; i < submissions; i++) {
    const home = homeOf(orgId, "urn:admetos:demo:profile:" + (i % profiles));
    const owner = home >>> (HOME_BITS - depth);
    points.set(owner, (points.get(owner) ?? 0) + 1);
  }
  const stats = {
    profiles, submissions, depth, possible: 2 ** depth, owners: points.size,
    peakJobs: 0, peakPages: 0, reads: 0, sets: 0, deletes: 0, pages: 0, handled: 0,
  };
  const queue = "app/work";
  for (const count of points.values()) {
    let time = epoch, alarm = null, pages = 0, remaining = count;
    const timer = {
      async getAlarm() { stats.reads++; return alarm; },
      async setAlarm(at) { stats.sets++; alarm = at; },
      async deleteAlarm() { stats.deletes++; alarm = null; },
    };
    const clocks = ownerAlarms({
      appId, store, timer, now: () => time, yieldMs: pause, recoveryMs: recovery,
      additional: (tx) => tx.due(queue, Number.MAX_SAFE_INTEGER, 1)[0]?.at,
    });
    for (let i = 0; i < count; i++) {
      await clocks.protect(() => store.transaction((tx) => tx.put("app/job/" + i, "x", { queue, at: time })));
    }
    while (alarm !== null) {
      assert.equal(alarm, time + pause);
      time = alarm;
      alarm = null;
      const done = await clocks.wake(() => store.transaction((tx) => {
        const batch = tx.due(queue, time, page);
        for (const item of batch) tx.delete(item.key);
        return batch.length;
      }));
      assert.equal(done, Math.min(page, remaining));
      assert.ok(done > 0);
      remaining -= done;
      stats.handled += done;
      pages++;
    }
    assert.equal(remaining, 0);
    assert.equal(clocks.next(), undefined);
    stats.peakPages = Math.max(stats.peakPages, pages);
    stats.peakJobs = Math.max(stats.peakJobs, count);
    stats.pages += pages;
  }
  assert.equal(stats.handled, submissions);
  assert.equal(stats.reads, 2 * (submissions + stats.pages));
  assert.equal(stats.sets, stats.owners + 2 * stats.pages);
  assert.equal(stats.deletes, stats.owners);
  return stats;
}

if (process.argv[2] === "--child") {
  await child(process.argv[3], process.argv[4]);
} else {
  const dir = mkdtempSync(join(tmpdir(), "sdk-alarm-"));
  try {
    const report = {
      experiment: 1, sdk: SDK_VERSION, node: process.version, sqlite: process.versions.sqlite,
      recovery, lease, pause, page, journal: "WAL", synchronous: "FULL", signal: "SIGKILL",
      stops: await stops(dir), bursts: [],
    };
    const db = new DatabaseSync(":memory:");
    try {
      const store = sqliteStore(db);
      for (const [profiles, submissions] of [[5, 5], [65_536, 65_536], [32, 65_536], [1, 65_536]]) {
        for (const depth of [0, 12, HOME_BITS]) {
          report.bursts.push(await burst(store, profiles, submissions, depth));
          assert.equal(db.prepare("SELECT count(*) AS n FROM admetos_sdk_v1").get().n, 0);
        }
      }
    } finally { db.close(); }
    console.log(JSON.stringify(report, null, 2));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
