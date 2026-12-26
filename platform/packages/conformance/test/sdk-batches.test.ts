import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { toolAction, type GrantRevision } from "@admetos/contracts";
import { defineApp, z } from "@admetos/sdk/app";
import { geometry } from "@admetos/sdk/geometry";
import { outbox, type OutboxOptions } from "@admetos/sdk/outbox";
import { records } from "@admetos/sdk/records";
import { memoryStore, sqliteStore, type AtomicStore } from "@admetos/sdk/storage";
import { recordingBus } from "../src/bus.js";
import { app as base, manifest, urn } from "./sdk-fixture.js";

const app = defineApp({
  manifest: { ...manifest, events: { publishes: ["changed", "moved"].map((name) => ({ type: "com.admetos.demo.profile." + name })) } },
  tools: base.tools,
});
const org = "org_example1";
const grant = { installationId: "install.demo.1", revision: 1 };

function fixture(store: AtomicStore) {
  const bus = recordingBus({ app: "demo" });
  const clock = { time: Date.now() };
  const now = () => clock.time;
  const ids: string[] = [];
  async function add(orgId = org, stamp: GrantRevision = grant, event = "changed") {
    clock.time++;
    const index = ids.length + 1;
    const subject = urn + "_" + index;
    const db = records({
      app, store, kind: "profile", schema: z.strictObject({ title: z.string() }),
      current: () => stamp, schemaVersion: 1, event, now,
    });
    const args = { urn: subject, version: 0, title: "Not in the envelope" };
    const action = await toolAction("demo", "write", app.manifest.mcp.tools.find((d) => d.name === "write"), args);
    const at = Math.floor(now() / 1000);
    const receipt = await db.change({
      action, appId: "demo", grant: stamp, idempotencyKey: "save-" + index, signal: new AbortController().signal,
      route: geometry().route(orgId, subject), traceparent: trace(index),
      principal: { kind: "person", role: "member", id: "usr_test0001", org: { id: orgId, slug: "example" },
        delegation: [], scopes: ["context:write"], issuedAt: at, expiresAt: at + 300 },
    }, 0, { title: args.title });
    ids.push(receipt.eventId!);
  }
  function worker(extra?: Partial<OutboxOptions>) {
    return outbox({
      app, store, now, eventsUrl: bus.eventsUrl, clientId: "demo", clientSecret: "test-only",
      fetch: bus.fetch, current: (_, target) => target.grant, onRequest: () => {}, ...extra,
    });
  }
  async function addMany(n: number) {
    for (let i = 0; i < n; i++) await add();
  }
  const sizes = () => bus.requests.filter((r) => r.url.endsWith("/v1/events")).map((r) => JSON.parse(r.body).events.length as number);
  return { clock, add, addMany, ids, worker, bus, sizes };
}

const trace = (n: number) => "00-" + n.toString(16).padStart(32, "0") + "-2222222222222222-01";

for (const kind of ["memory", "sqlite"]) describe("batched delivery · " + kind, () => {
  function setup() {
    if (kind === "memory") return fixture(memoryStore());
    const db = new DatabaseSync(":memory:");
    onTestFinished(() => db.close());
    return fixture(sqliteStore(db));
  }

  it("preserves order and trace per event, bounds the sweep and separates every authority and type", async () => {
    const { add, addMany, ids, worker, sizes, bus } = setup();
    await addMany(3);
    const other = "org_example2";
    await add(other);
    await add(other); // compatible pair
    await add(org);
    await add(org, { ...grant, revision: 2 });
    const newer = { installationId: "install.demo.2", revision: 2 };
    await add(org, newer);
    await add(org, newer, "moved");
    await add(org, newer, "moved");
    for (const batchSize of [0, 1.5, 101, NaN]) await expect(worker().drain({ batchSize })).rejects.toMatchObject({ code: "invalid_argument" });
    expect(bus.requests).toHaveLength(0);
    expect(await worker().drain({ limit: 1 })).toMatchObject({ claimed: 1, sent: 1 });
    expect(await worker().drain({ limit: 8, batchSize: 100 })).toEqual({ claimed: 8, sent: 8, dead: 0, pending: 0, superseded: 0 });
    expect(await worker().drain({ batchSize: 100 })).toMatchObject({ claimed: 1, sent: 1 });
    expect(sizes()).toEqual([1, 2, 2, 1, 1, 1, 1, 1]);
    expect(bus.tokens.map((t) => t.org)).toEqual([org, org, other, org, org, org, org, org]);
    expect(bus.stored.map((event) => event.id)).toEqual(ids);
    expect(bus.stored.map((event) => event.traceparent)).toEqual(ids.map((_, i) => trace(i + 1)));
    expect(JSON.stringify(bus.stored)).not.toContain("Not in the envelope");
  });

  it("checks each record around token minting and keeps unavailable, withdrawn and sent outcomes separate", async () => {
    const { addMany, worker, bus, ids, clock } = setup();
    await addMany(5);
    let minted = false;
    const seen: number[] = [];
    const sender = worker({
      current(_, row) {
        const i = Number(row.subject.split("_").at(-1));
        seen.push(i);
        if (i === 1 || (i === 2 && minted)) return null;
        if (i === 4) throw new Error("private");
        return row.grant;
      },
      fetch: async (url, init) => { minted = true; return bus.fetch(url, init); },
    });
    expect(await sender.drain({ batchSize: 5 })).toEqual({ claimed: 5, sent: 2, pending: 1, dead: 2, superseded: 0 });
    expect(seen).toEqual([1, 2, 3, 4, 5, 2, 3, 5]);
    expect(bus.stored.map((e) => e.id)).toEqual([ids[2], ids[4]]);
    expect(bus.tokens).toHaveLength(1);
    expect(sender.deadLetters(org).letters.map((row) => row.eventId).sort()).toEqual(ids.slice(0, 2).sort());
    expect(sender.redrive(org, ids[0]!)).toBe(false);
    clock.time = sender.nextAttemptAt()!;
    expect(await worker().drain({ batchSize: 5 })).toMatchObject({ claimed: 1, sent: 1 });
    expect(bus.stored.at(-1)?.id).toBe(ids[3]);
    await addMany(2);
    expect(await worker({ current: () => null }).drain({ batchSize: 2 })).toMatchObject({ dead: 2 });
    expect(bus.tokens).toHaveLength(2);
  });

  it.each(["lost", "missing", "partial", "extra", "repeated", "reversed"])("recovers from a bad acknowledgement (%s) with identical event identities", async (mode) => {
    const { addMany, worker, bus, ids, clock, sizes } = setup();
    await addMany(3);
    const sender = worker({ fetch: async (url, init) => {
      const response = await bus.fetch(url, init);
      if (!String(url).endsWith("/v1/events")) return response;
      if (mode === "lost") throw new Error("reply lost");
      const accepted = mode === "missing" ? undefined : mode === "partial" ? ids.slice(0, 2) :
        mode === "extra" ? [...ids, "other"] : mode === "repeated" ? [ids[0], ids[1], ids[1]] : [...ids].reverse();
      return Response.json({ accepted });
    } });
    expect(await sender.drain({ batchSize: 3 })).toMatchObject({ claimed: 3, pending: 3 });
    expect(await sender.drain({ batchSize: 3 })).toMatchObject({ claimed: 0 });
    expect(sizes()).toEqual([3]);
    clock.time = sender.nextAttemptAt()!;
    expect(await worker().drain({ batchSize: 3 })).toMatchObject({ claimed: 3, sent: 3 });
    expect(sizes()).toEqual([3, 3]);
    expect(bus.sent.slice(0, 3).map((e) => e.event)).toEqual(bus.sent.slice(3).map((e) => e.event));
    expect(bus.stored.map((e) => e.id)).toEqual(ids);
  });

  it("marks the entire refused request dead and sends redriven rows singly even next to fresh work", async () => {
    const { addMany, worker, bus, ids, sizes } = setup();
    await addMany(3);
    const sender = worker();
    bus.setMode("refuse");
    expect(await sender.drain({ batchSize: 3 })).toMatchObject({ dead: 3, pending: 0 });
    expect(sender.nextAttemptAt()).toBeUndefined();
    expect(sender.deadLetters(org).letters.map((r) => r.error)).toEqual(Array(3).fill("events_http_422"));
    bus.setMode("ok");
    await addMany(2);
    for (const id of ids.slice(0, 3)) expect(sender.redrive(org, id)).toBe(true);
    expect(await sender.drain({ batchSize: 5 })).toMatchObject({ sent: 5 });
    expect(sizes().slice(1).filter((s) => s > 1).every((s) => s === 2)).toBe(true);
    const fresh = new Set(ids.slice(3));
    for (const accepted of bus.sent.slice(3)) {
      if (!fresh.has((accepted.event as { id: string }).id)) {
        expect(bus.sent.filter((other) => other.request === accepted.request)).toHaveLength(1);
      }
    }
    expect(bus.stored).toHaveLength(5);
    expect(sender.deadLetters(org).letters).toEqual([]);
  });

  it("honors the service's retry delay, classifies token refusal and never claims on prior cancellation", async () => {
    const { addMany, worker, bus, clock } = setup();
    await addMany(3);
    const sender = worker({ fetch: async (url, init) => String(url).endsWith("/v1/events")
      ? Response.json({}, { status: 429, headers: { "retry-after": "120" } }) : bus.fetch(url, init) });
    expect(await sender.drain({ batchSize: 3, signal: AbortSignal.abort() })).toMatchObject({ claimed: 0 });
    expect(await sender.drain({ batchSize: 3 })).toMatchObject({ pending: 3 });
    expect(sender.nextAttemptAt()).toBe(clock.time + 120_000);
    clock.time += 120_000;
    const denied = worker({ fetch: async () => Response.json({}, { status: 403 }) });
    expect(await denied.drain({ batchSize: 3 })).toMatchObject({ dead: 3 });
    expect(denied.deadLetters(org).letters.map((r) => r.error)).toEqual(Array(3).fill("token_http_403"));
    expect(bus.sent).toHaveLength(0);
  });

  it.each(["token", "publish"])("a stale %s cannot settle a lease or resend an expired group", async (phase) => {
    const { addMany, worker, bus, clock, ids, sizes } = setup();
    await addMany(3);
    let overtook = false;
    const stale = worker({ fetch: async (url, init) => {
      const response = await bus.fetch(url, init);
      if (String(url).endsWith(phase === "token" ? "/oauth2/token" : "/v1/events")) {
        expect(await worker().drain()).toMatchObject({ claimed: 0 });
        clock.time = worker().nextAttemptAt()!;
        const rival = await worker().drain({ batchSize: 2, limit: 2 });
        overtook = rival.sent === 2;
      }
      return response;
    } });
    expect(await stale.drain({ batchSize: 3, limit: 3 })).toEqual({ claimed: 3, sent: 0, dead: 0, pending: 0, superseded: 3 });
    expect(overtook).toBe(true);
    expect(await worker().drain({ batchSize: 100 })).toMatchObject({ claimed: 1, sent: 1 });
    expect(sizes()).toEqual(phase === "token" ? [2, 1] : [3, 2, 1]);
    expect(bus.stored.map((e) => e.id)).toEqual(ids);
  });
});
