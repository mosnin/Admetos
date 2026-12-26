import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_TYPES, accountsUrn, toolAction, type GrantRevision } from "@admetos/contracts";
import { z, type ToolContext } from "@admetos/sdk/app";
import { geometry, type Geometry } from "@admetos/sdk/geometry";
import { compareReceipt, expectCommit, records, recordEtag } from "@admetos/sdk/records";
import { lifecycle, ACCESS_EVENTS } from "@admetos/sdk/lifecycle";
import { createEvent } from "@admetos/sdk/events";
import { outbox } from "@admetos/sdk/outbox";
import { StoreFull, memoryStore, sqliteStore, type AtomicStore, type Transaction } from "@admetos/sdk/storage";
import { checkDelivery, DELIVERY_RULES } from "../src/delivery.js";
import { recordingBus } from "../src/bus.js";
import { app, urn } from "./sdk-fixture.js";

const grant = { installationId: "install.demo.1", revision: 1 };
const org = "org_example1";
const schema = z.strictObject({ title: z.string() });
const note = { title: "Hello" };
const config = { app, kind: "profile", schema, schemaVersion: 1, current: () => grant };
const publish = { app, current: () => grant, clientId: "demo", clientSecret: "test-only", onRequest: () => {} };
const traceparent = "00-11111111111111111111111111111111-2222222222222222-01";

async function context(tool: "read" | "write" | "remove", key = "one", options: {
  orgId?: string; subject?: string; cut?: Geometry; id?: string; agent?: boolean; version?: number;
} = {}): Promise<ToolContext> {
  const { orgId = org, subject = urn, cut = geometry(), id = "usr_test0001", agent = false, version = 0 } = options;
  const args = tool === "read" ? { urn: subject } : { urn: subject, ...note, version };
  const declaration = app.manifest.mcp.tools.find((d) => d.name === tool);
  const action = await toolAction("demo", tool, declaration, args);
  return {
    action, appId: "demo", grant, traceparent, idempotencyKey: key, signal: new AbortController().signal,
    route: cut.route(orgId, subject),
    principal: {
      ...(agent ? { kind: "agent" as const, role: "agent" as const, id: "agt_test0001" } :
        { kind: "person" as const, role: "member" as const, id }),
      org: { id: orgId, slug: "example" }, delegation: [], scopes: ["context:read", "context:write"],
      issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 300,
    },
  };
}

function sqlite() {
  const db = new DatabaseSync(":memory:");
  return { store: sqliteStore(db), close: () => db.close() };
}
function local() { return { store: memoryStore(), close: () => {} }; }

for (const create of [local, sqlite]) describe(create.name, () => {
  it("rolls back on exceptions and async work, rejects escaped and nested transactions, and indexes due rows in order", async () => {
    const { store, close } = create();
    try {
      let leak!: Transaction;
      expect(() => store.transaction((tx) => { leak = tx; tx.put("x", "a"); throw new Error("abort"); })).toThrow(/abort/);
      expect(() => leak.put("x", "b")).toThrow(/ended/);
      expect(() => store.transaction((tx) => { tx.put("x", "a"); store.transaction(() => 0); })).toThrow(/Nested/);
      expect(() => store.transaction(async (tx) => { tx.put("x", "a"); await Promise.resolve(); tx.put("x", "b"); })).toThrow(/synchronous/);
      await Promise.resolve();
      store.transaction((tx) => {
        expect(tx.get("x")).toBeUndefined();
        for (const [key, at] of [["𐀀", 1], ["a", 2], ["\ue011", 1], ["b", 2], ["other", 5]] as const) {
          tx.put(key, key, { queue: "pending", at });
        }
        tx.put("elsewhere", "z", { queue: "another", at: 1 });
        tx.delete("b");
        expect(tx.due("pending", 2, 10)).toEqual([{ key: "\ue011", at: 1 }, { key: "𐀀", at: 1 }, { key: "a", at: 2 }]);
        expect(tx.due("pending", 2, 1, { at: 1, key: "\ue011" })).toEqual([{ key: "𐀀", at: 1 }]);
        tx.put("a", "x");
        expect(tx.due("pending", 2, 10)).toHaveLength(2);
      });
    } finally { close(); }
  });

  it("commits once under races, returns the original receipt after later writes and refuses changed intent", async () => {
    const { store, close } = create();
    const db = records({ ...config, store, event: "changed" });
    try {
      const read = await context("read"), write = await context("write");
      expect(db.read(read)).toEqual({ value: null, etag: recordEtag(0), version: 0 });
      const repeated = await Promise.all(Array.from({ length: 8 }, () => db.change(write, 0, note)));
      expect(new Set(repeated.map((r) => r.id))).toHaveLength(1);
      expect(repeated[0]).toMatchObject({ version: 1, eventId: expect.any(String), principal: { kind: "person" } });
      await expect(db.change(write, 0, { title: "new" })).rejects.toMatchObject({ code: "conflict" });
      await expect(db.change({ ...write, action: { ...write.action, argumentsHash: "sha256:" + "0".repeat(64) } }, 0, note)).rejects.toMatchObject({ code: "conflict" });
      const two = await context("write", "two", { version: 1 });
      const three = await context("write", "three", { version: 1 });
      await expect(db.change({ ...two, ifMatch: recordEtag(0) }, 1, note)).rejects.toMatchObject({ code: "precondition_failed" });
      const race = await Promise.allSettled([db.change(two, 1, note), db.change(three, 1, note)]);
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(race.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "precondition_failed" } });
      expect(db.read(read).version).toBe(2);
      const again = await context("write", "one", { cut: geometry().split("") });
      expect(await db.change(again, 0, note)).toEqual(repeated[0]);
      expect(db.receipt(read, "one")).toEqual(repeated[0]);
      expect(db.receipt(await context("read", "", { agent: true }), "one")).toBeNull();
      expect(db.receipt(await context("read", "", { id: "usr_another1" }), "one")).toBeNull();
    } finally { close(); }
  });

  it("compares a post-loss read with the original intention and treats missing or mismatched evidence separately", async () => {
    const { store, close } = create();
    try {
      const db = records({ ...config, store });
      const caller = { orgId: org, principal: { kind: "person" as const, id: "usr_test0001" } };
      const scope = { ...caller, expectedVersion: 0, idempotencyKey: "operation-1", ifMatch: recordEtag(0) };
      const args = { title: "Hello", urn, version: 0 };
      const expected = await expectCommit(app, "write", args, scope);
      expect(JSON.stringify(expected)).not.toContain(scope.idempotencyKey);
      const read = await context("read");
      expect(compareReceipt(expected, db.receipt(read, scope.idempotencyKey)).kind).toBe("missing");
      const write = { ...await context("write", scope.idempotencyKey), ifMatch: scope.ifMatch };
      const received = await db.change(write, 0, note);
      const actual = db.receipt(read, scope.idempotencyKey);
      expect(compareReceipt(expected, actual)).toEqual({ kind: "match", receipt: received });
      expect(compareReceipt(expected, { ...actual, receiptVersion: 2 }).kind).toBe("invalid");
      expect(compareReceipt(expected, { ...actual, subject: urn + "x" }).kind).toBe("mismatch");
      for (const other of [
        { orgId: "org_another1" }, { principal: { kind: "person" as const, id: "usr_test0002" } },
        { principal: { kind: "agent" as const, id: "agt_test0001" } }, { expectedVersion: 1 },
        { idempotencyKey: "different" }, { ifMatch: undefined }, { ifMatch: recordEtag(1) },
      ]) {
        const otherRequest = await expectCommit(app, "write", args, { ...scope, ...other });
        expect(compareReceipt(otherRequest, actual).kind).toBe("mismatch");
      }
      const changed = await expectCommit(app, "write", { ...args, title: "reused key" }, scope);
      expect(compareReceipt(changed, actual).kind).toBe("mismatch");
      await expect(expectCommit(app, "change", { ...args, requestId: "other" }, scope)).rejects.toThrow();
      await expect(expectCommit(app, "write", args, { ...scope, idempotencyKey: undefined })).rejects.toThrow();
      await expect(expectCommit(app, "read", { urn }, scope)).rejects.toThrow();
      expect(Object.isFrozen(expected.principal)).toBe(true);
    } finally { close(); }
  });

  it("never mistakes a colliding coordinate, another workspace or a new installation for the original subject", async () => {
    const { store, close } = create();
    try {
      const db = records({ ...config, store });
      const a = await context("write");
      const b = await context("write", "one", { subject: "urn:admetos:demo:profile:6899" });
      const c = await context("write", "one", { orgId: "org_another1" });
      expect(a.route.home).toBe(b.route.home);
      const subjects = [a, b, c];
      for (const [i, write] of subjects.entries()) await db.change(write, 0, { title: String(i) });
      const receipts = new Set();
      for (const [i, write] of subjects.entries()) {
        const read = await context("read", "", write.route);
        expect(db.read(read).value?.title).toBe(String(i));
        receipts.add(db.receipt(read, "one")?.id);
      }
      expect(receipts.size).toBe(3);
      const newGrant = { ...grant, installationId: "new" };
      const installed = records({ ...config, store, current: () => newGrant });
      const read = { ...await context("read"), grant: newGrant };
      expect(installed.read(read).value).toBeNull();
      expect(installed.receipt(read, "one")).toBeNull();
      await expect(installed.change({ ...a, grant: newGrant }, 0, note)).rejects.toMatchObject({ code: "conflict" });
      await expect(db.change({ ...a, route: c.route }, 0, note)).rejects.toMatchObject({ code: "forbidden" });
    } finally { close(); }
  });

  it("erases only the specified person's receipts in resumable batches and retains shared work", async () => {
    const { store, close } = create();
    try {
      const registry = lifecycle(app), userId = "usr_test0001", second = "org_another1", other = "usr_test0002";
      expect(ACCESS_EVENTS).toContain(ACCOUNTS_EVENT_TYPES.personErased);
      const provision = (orgId: string) => store.transaction((tx) => {
        const issued = registry.install(tx, { orgId, expectedRevision: 0, accountsId: "ins_" + orgId, scopes: app.manifest.auth.scopes });
        for (const id of [userId, other]) registry.enroll(tx, { orgId, userId: id, role: "member" });
        registry.admitAgent(tx, orgId, "agt_test0001");
        return issued;
      });
      const a = provision(org), b = provision(second);
      const db = records({ ...config, store, current: registry.authorize });
      const input = async (tool: "read" | "write", key: string, props: Parameters<typeof context>[2]) => ({
        ...await context(tool, key, props), grant: props?.orgId === second ? b : a,
      });
      for (let n = 0; n < 5; n++) await db.change(await input("write", "p" + n, { version: n }), n, note);
      const secondOrg = await db.change(await input("write", "p0", { orgId: second }), 0, note);
      const otherUser = await db.change(await input("write", "p0", { id: other, version: 5 }), 5, note);
      const agent = await db.change(await input("write", "p0", { agent: true, version: 6 }), 6, note);
      const event = createEvent({
        source: "adm://accounts", type: ACCOUNTS_EVENT_TYPES.personErased, subject: accountsUrn("person", userId),
        orgid: org, actortype: "system", actorid: "accounts", data: { org, userId, by: userId },
      });
      const page = () => store.transaction((tx) => registry.eraseReceipts(tx, 2));
      expect(page()).toEqual({ deleted: 0, more: false });
      expect(store.transaction((tx) => registry.apply(tx, event))).toEqual({ kind: "person_erased", orgId: org, userId });
      const erased = await input("read", "p0", {});
      expect(() => db.receipt(erased, "p0")).toThrow(/forbidden/);
      expect(store.transaction((tx) => registry.enroll(tx, { orgId: org, userId, role: "admin", membershipVersion: 100 }))).toBe(false);
      expect(() => store.transaction((tx) => { registry.eraseReceipts(tx, 2); throw new Error("interrupted"); })).toThrow(/interrupted/);
      expect(page()).toEqual({ deleted: 2, more: true });
      expect(store.transaction((tx) => registry.apply(tx, event))).toBeUndefined();
      expect(page()).toEqual({ deleted: 2, more: true });
      expect(page()).toEqual({ deleted: 1, more: false });
      expect(page()).toEqual({ deleted: 0, more: false });
      const survivor = await input("read", "p0", { id: other });
      expect(db.read(survivor)).toMatchObject({ version: 7, value: note });
      expect(db.receipt(survivor, "p0")).toEqual(otherUser);
      expect(db.receipt(await input("read", "p0", { orgId: second }), "p0")).toEqual(secondOrg);
      expect(db.receipt(await input("read", "p0", { agent: true }), "p0")).toEqual(agent);
    } finally { close(); }
  });

  it("checks authorization inside the writer lock after a withdrawal, regrant, expiry or cancellation", async () => {
    const { store, close } = create();
    const authorize = (stamp: GrantRevision | null) => store.transaction((tx) => tx.put("app/grant", JSON.stringify(stamp)));
    const db = records({ ...config, store, current: (tx) => JSON.parse(tx.get("app/grant")!) as GrantRevision | null });
    try {
      const write = await context("write"), read = await context("read");
      authorize(grant);
      const stale = db.change(write, 0, note);
      authorize(null);
      expect(() => db.read(read)).toThrow(/forbidden/);
      const revised = { ...grant, revision: 3 };
      authorize(revised);
      await expect(stale).rejects.toMatchObject({ code: "forbidden" });
      expect(db.read({ ...read, grant: revised }).version).toBe(0);
      expect(() => db.receipt(read, "one")).toThrow(/forbidden/);
      const next = { ...write, grant: revised };
      await expect(db.change({ ...next, principal: { ...write.principal, expiresAt: 10 } }, 0, note)).rejects.toMatchObject({ code: "forbidden" });
      const ctrl = new AbortController();
      const aborted = db.change({ ...next, signal: ctrl.signal }, 0, note);
      ctrl.abort();
      await expect(aborted).rejects.toThrow();
      expect(db.read({ ...read, grant: revised }).version).toBe(0);
      await expect(db.change(next, 0, note)).resolves.toMatchObject({ version: 1 });
    } finally { close(); }
  });

  it("retains tombstone versions and refuses accidental migrations or deletion through a write tool", async () => {
    const { store, close } = create();
    try {
      const db = records({ ...config, store });
      const write = await context("write"), read = await context("read");
      await db.change(write, 0, note);
      await expect(db.change(write, 1, null)).rejects.toMatchObject({ code: "forbidden" });
      await db.change(await context("remove", "delete"), 1, null);
      expect(db.read(read)).toMatchObject({ version: 2, value: null });
      const stale = await context("write", "stale");
      await expect(db.change(stale, 0, note)).rejects.toMatchObject({ code: "precondition_failed" });
      expect(() => records({ ...config, store, schemaVersion: 2 }).read(read)).toThrow(/migration/);
    } finally { close(); }
  });
});

describe("durability", () => {
  it("rolls the whole change back on outbox capacity failure, without evicting another row", async () => {
    const store = memoryStore({ maxRows: 2 });
    const db = records({ ...config, store, event: "changed" });
    await expect(db.change(await context("write"), 0, note)).rejects.toMatchObject({ code: "capacity_exhausted" });
    expect(store.stats()).toEqual({ rows: 0, bytes: 0 });
    const read = await context("read");
    expect(db.receipt(read, "one")).toBeNull();
    expect(db.read(read).version).toBe(0);
    expect(() => memoryStore({ maxBytes: 1 }).transaction((tx) => tx.put("k", "large"))).toThrow(StoreFull);
  });

  it("recovers after closing the actual database and replays the same event after a lost acknowledgement", async () => {
    const dir = mkdtempSync(join(tmpdir(), "admetos-sdk-"));
    const file = join(dir, "records.db");
    let raw = new DatabaseSync(file);
    try {
      const write = await context("write", "one", { agent: true });
      const db = records({ ...config, store: sqliteStore(raw), event: "changed" });
      const committed = await db.change(write, 0, note);
      raw.close();
      raw = new DatabaseSync(file);
      const reopened = sqliteStore(raw);
      const retry = records({ ...config, store: reopened, event: "changed" });
      expect(await retry.change(write, 0, note)).toEqual(committed);
      const bus = recordingBus({ app: app.manifest.id });
      let now = Date.now();
      const worker = outbox({
        ...publish, store: reopened, now: () => now, eventsUrl: bus.eventsUrl,
        fetch: async (url, init) => {
          const response = await bus.fetch(url, init);
          if (String(url).endsWith("/v1/events") && bus.sent.length === 1) throw new Error("reply lost");
          return response;
        },
      });
      expect(await worker.drain()).toMatchObject({ claimed: 1, pending: 1 });
      expect(await worker.drain()).toMatchObject({ claimed: 0 });
      now = worker.nextAttemptAt()!;
      expect(await worker.drain()).toMatchObject({ claimed: 1, sent: 1 });
      expect(worker.nextAttemptAt()).toBeUndefined();
      expect(bus.stored).toHaveLength(1);
      expect(bus.sent[0]!.event).toEqual(bus.sent[1]!.event);
      expect(bus.stored[0]).toMatchObject({
        id: committed.eventId, orgid: org, subject: urn, actortype: "system", actorid: "demo",
        data: { version: 1, agentId: "agt_test0001" },
      });
      const state = JSON.stringify(raw.prepare("SELECT * FROM admetos_sdk_v1").all());
      expect(state).not.toContain(publish.clientSecret);
      expect(state).not.toContain(bus.tokens[0]!.accessToken);
      expect(state).not.toContain("traceparent");
    } finally {
      raw.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

async function queued(store: AtomicStore, key = "one", subject = urn, now = Date.now) {
  const db = records({ ...config, store, event: "changed", now });
  return db.change(await context("write", key, { subject }), 0, note);
}

describe("outbox", () => {
  it("passes the platform's entire delivery suite", async () => {
    const start = Date.now();
    const result = await checkDelivery({
      app: app.manifest.id, now: start,
      fresh() {
        const store = memoryStore();
        const worker = () => outbox({ ...publish, store });
        return {
          async change() { await queued(store, "one", urn, () => start); },
          async recover(platform, now) {
            await outbox({ ...publish, ...platform, store, now: () => now, onRequest: (m) => console.info(JSON.stringify(m)) }).drain();
          },
          async deadLetters() { return worker().deadLetters(org).letters; },
          async redrive(id, now) { outbox({ ...publish, store, now: () => now }).redrive(org, id); },
        };
      },
    });
    expect(result).toEqual(DELIVERY_RULES.map((id) => ({ id, ok: true })));
  });

  it("never publishes if a grant changes during token acquisition or redrives it on a new grant", async () => {
    const store = memoryStore(), receipt = await queued(store);
    const bus = recordingBus({ app: "demo" });
    let revision = 1;
    const worker = outbox({
      ...publish, store, eventsUrl: bus.eventsUrl, current: () => ({ ...grant, revision }),
      fetch: async (url, init) => { revision = 3; return bus.fetch(url, init); },
    });
    expect(await worker.drain()).toMatchObject({ claimed: 1, dead: 1 });
    expect(bus.sent).toHaveLength(0);
    expect(worker.deadLetters(org).letters[0]).toMatchObject({ eventId: receipt.eventId, error: "grant_changed" });
    expect(worker.redrive(org, receipt.eventId!)).toBe(false);
    expect(worker.deadLetters("another").letters).toEqual([]);
  });

  it("allows one lease holder, recovers an abandoned claim and ignores a late settlement", async () => {
    const store = memoryStore();
    await queued(store);
    const bus = recordingBus({ app: "demo" });
    let signal!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => { signal = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    let now = Date.now();
    const worker = outbox({
      ...publish, store, now: () => now, eventsUrl: bus.eventsUrl,
      fetch: async (url, init) => {
        const result = await bus.fetch(url, init);
        if (String(url).endsWith("/v1/events") && bus.sent.length === 1) { signal(); await wait; }
        return result;
      },
    });
    const stale = worker.drain();
    await started;
    try {
      expect((await worker.drain()).claimed).toBe(0);
      now = worker.nextAttemptAt()!;
      expect((await worker.drain()).sent).toBe(1);
    } finally { release(); }
    expect((await stale).superseded).toBe(1);
    expect(bus.sent).toHaveLength(2);
    expect(bus.stored).toHaveLength(1);
  });

  it("bounds a sweep, requires an event-specific acknowledgement and pages only the workspace's dead letters", async () => {
    const store = memoryStore();
    for (let i = 1; i <= 3; i++) await queued(store, String(i), urn + i);
    const bus = recordingBus({ app: "demo" });
    const worker = outbox({
      ...publish, store, eventsUrl: bus.eventsUrl, policy: { maxAttempts: 1 },
      fetch: async (url, init) => String(url).endsWith("/v1/events") ? Response.json({ accepted: ["other"] }) : bus.fetch(url, init),
    });
    expect(await worker.drain({ limit: 2 })).toMatchObject({ dead: 2 });
    expect(await worker.drain()).toMatchObject({ dead: 1 });
    const first = worker.deadLetters(org, { limit: 2 });
    expect(first.letters).toHaveLength(2);
    expect(first.letters[0]!.error).toBe("missing_acknowledgement");
    const last = worker.deadLetters(org, { limit: 2, after: first.next });
    expect(last.letters).toHaveLength(1);
    expect(last.next).toBeUndefined();
    expect(worker.redrive("other", last.letters[0]!.eventId)).toBe(false);
    expect(worker.redrive(org, last.letters[0]!.eventId)).toBe(true);
    expect(worker.redrive(org, last.letters[0]!.eventId)).toBe(false);
  });
});
