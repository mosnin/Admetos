import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { ACCOUNTS_EVENT_TYPES, accountsUrn, type GrantRevision, preparedOperationKey } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { address, geometry } from "@admetos/sdk/geometry";
import { lifecycle } from "@admetos/sdk/lifecycle";
import { initializeOwner, openOwner, ownerIndex, splitOwner, type OwnerBinding } from "@admetos/sdk/owners";
import { compareReceipt, expectCommit, PreparedOperationKey, records, retireReceipts } from "@admetos/sdk/records";
import { storeKey, type AtomicStore, type Transaction } from "@admetos/sdk/storage";
import { config, context, grant, local, note, org, sqlite } from "./sdk-record-fixture.js";
import { app, urn } from "./sdk-fixture.js";

const start = 1_800_000_000_000;
const duration = 60_000;
const later = start + duration;
const person = "usr_test0001";
const pending = storeKey("pending", "demo");
const due = storeKey("receipt-retirements", "demo");
const personal = storeKey("person-receipts", "demo", org, person);
const op = (key: string) => storeKey("operation", org, urn, "person", person, key);
const sweep = (store: AtomicStore, time = later, limit = 100) =>
  retireReceipts({ appId: "demo", store, now: () => time, limit });
const queue = (store: AtomicStore, name: string) =>
  store.transaction((tx) => tx.due(name, Number.MAX_SAFE_INTEGER, 500));
const settings = { ...config, event: "changed", retainPreparedForMs: duration, now: () => start };

for (const create of [local, sqlite]) describe("prepared receipts · " + create.name, () => {
  function testStore() {
    const { store, close } = create();
    onTestFinished(close);
    return store;
  }

  for (const agent of [false, true]) it("keeps exactly one effect before and after retirement, agent=" + agent, async () => {
    const store = testStore();
    const db = records({ ...settings, store });
    const read = await context("read", "", { agent });
    const ready = await db.prepare(read);
    const key = ready.operationKey;
    expect(PreparedOperationKey.parse(key)).toBe(key);
    expect(key).not.toContain(grant.installationId);
    expect(ready).toMatchObject({ version: 0, value: null });
    expect((await db.prepare(read)).operationKey).not.toBe(key);
    const input = await context("write", key, { agent });
    const expected = await expectCommit(app, "write", { title: "Hello", urn, version: 0 }, {
      orgId: org, principal: { kind: input.principal.kind, id: input.principal.id },
      expectedVersion: 0, idempotencyKey: key,
    });
    const results = await Promise.all(Array.from({ length: 8 }, () => db.change(input, 0, note)));
    expect(new Set(results.map((row) => row.id)).size).toBe(1);
    expect(queue(store, personal)).toHaveLength(agent ? 0 : 1);
    expect(queue(store, pending)).toHaveLength(1);
    expect(queue(store, due)).toHaveLength(1);
    expect(queue(store, due)[0]!.at).toBe(later);
    expect(sweep(store, later - 1)).toEqual({ deleted: 0, more: false });
    expect(compareReceipt(expected, db.receipt(read, key))).toEqual({ kind: "match", receipt: results[0] });
    await expect(db.change(input, 0, { title: "edited" })).rejects.toThrow(/conflict/);
    const permanent = records({ ...config, store, event: "changed" });
    expect(await permanent.change(input, 0, note)).toEqual(results[0]);
    expect(sweep(store)).toEqual({ deleted: 1, more: false });
    expect(sweep(store)).toEqual({ deleted: 0, more: false });
    expect(compareReceipt(expected, db.receipt(read, key))).toEqual({ kind: "missing" });
    expect(queue(store, personal)).toHaveLength(0);
    expect(queue(store, due)).toHaveLength(0);
    for (const writer of [db, permanent]) {
      await expect(writer.change(input, 0, note)).rejects.toThrow(/precondition_failed/);
      await expect(writer.change({ ...input, ifMatch: '"admetos-v1-1"' }, 1, note)).rejects.toThrow(/conflict/);
      await expect(writer.change(await context("remove", key, { agent, version: 1 }), 1, null)).rejects.toThrow(/conflict/);
    }
    expect(queue(store, pending)).toHaveLength(1);
    expect(db.read(read)).toMatchObject({ version: 1, value: note });
  });

  it("binds every dimension, including a colliding record and another lifetime at version zero", async () => {
    const store = testStore();
    let current: GrantRevision | null = grant;
    const db = records({ ...settings, store, current: () => current });
    const read = await context("read");
    const { operationKey: key } = await db.prepare(read);
    const original = await context("write", key);
    await expect(db.prepare(original)).rejects.toThrow(/forbidden/);
    current = null;
    await expect(db.change(original, 0, note)).rejects.toThrow(/forbidden/);
    current = grant;
    await db.change(original, 0, note);
    sweep(store);
    for (const target of [{ orgId: "org_another1" }, { subject: "urn:admetos:demo:profile:6899" },
      { id: "usr_test0002" }, { agent: true }]) {
      await expect(db.change(await context("write", key, target), 0, note)).rejects.toThrow(/conflict/);
    }
    for (const replacement of [{ ...grant, revision: 2 }, { ...grant, installationId: "replacement" }]) {
      current = replacement;
      await expect(db.change({ ...original, grant: replacement }, 0, note)).rejects.toThrow(/conflict/);
    }
    const replacement = { ...grant, installationId: "replacement" };
    expect(db.read({ ...read, grant: replacement }).version).toBe(0);
    const fresh = await db.prepare({ ...read, grant: replacement });
    expect((await db.change({ ...original, grant: replacement, idempotencyKey: fresh.operationKey }, 0, note)).version).toBe(1);
    expect(queue(store, pending)).toHaveLength(2);
  });

  it("rejects malformed keys and times without mutating the owner", async () => {
    const store = testStore();
    for (const n of [-1, 0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => records({ ...settings, store, retainPreparedForMs: n })).toThrow(/retention/);
      expect(() => sweep(store, start, n)).toThrow();
    }
    for (const n of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(() => sweep(store, n)).toThrow();
    const db = records({ ...settings, store });
    const read = await context("read");
    const { operationKey: key } = await db.prepare(read);
    for (const spelling of ["adm.r1.", key.slice(0, -1), key + "a", key.replace(key.split(".")[2]!, "X".repeat(32))]) {
      await expect(db.change(await context("write", spelling), 0, note)).rejects.toThrow(/invalid_argument/);
    }
    const changed = key.slice(0,-1) + (key.at(-1) === "a" ? "b" : "a");
    await expect(db.change(await context("write", changed), 0, note)).rejects.toThrow(/conflict/);
    const absurd = records({ ...settings, store, retainPreparedForMs: Number.MAX_SAFE_INTEGER });
    await expect(absurd.change(await context("write", key), 0, note)).rejects.toThrow(/retirement/);
    expect(db.read(read).version).toBe(0);
    expect(queue(store, due)).toHaveLength(0);
  });

  it("retires in bounded pages and preserves ordinary keys, unscheduled prepared keys and tombstones", async () => {
    const store = testStore();
    const db = records({ ...settings, store });
    const read = await context("read");
    const original = (await db.prepare(read)).operationKey;
    const one = await context("write", original);
    await db.change(one, 0, note);
    const permanent = records({ ...config, store });
    const issued = await permanent.prepare(read);
    const second = await permanent.change(await context("write", issued.operationKey), 1, note);
    const legacy = await db.change(await context("write", "legacy"), 2, note);
    const keys = [original];
    for (let i = 3; i < 7; i++) {
      const { operationKey: k } = await db.prepare(read);
      keys.push(k);
      const remove = i === 6;
      await db.change(await context(remove ? "remove" : "write", k, { version: i }), i, remove ? null : note);
    }
    expect(await db.change(one, 0, note)).toMatchObject({ version: 1 });
    expect(sweep(store, later, 2)).toEqual({ deleted: 2, more: true });
    expect(sweep(store, later, 2)).toEqual({ deleted: 2, more: true });
    expect(sweep(store, later, 2)).toEqual({ deleted: 1, more: false });
    expect(db.read(read)).toMatchObject({ version: 7, value: null });
    expect(db.receipt(read, "legacy")).toEqual(legacy);
    expect(db.receipt(read, issued.operationKey)).toEqual(second);
    for (const k of keys) expect(db.receipt(read, k)).toBeNull();
    await expect(db.change(one, 0, note)).rejects.toThrow(/precondition_failed/);
    await expect(db.change(one, 7, note)).rejects.toThrow(/conflict/);
    expect(queue(store, personal)).toHaveLength(2);
  });

  it("removes an erased person's pointer or lets the time sweep win without leaving personal state", async () => {
    for (const eraseFirst of [true, false]) {
      const store = testStore();
      const registry = lifecycle(app);
      const issued = store.transaction((tx) => {
        const stamp = registry.install(tx, {
          orgId: org, expectedRevision: 0, accountsId: "ins_demo1", scopes: app.manifest.auth.scopes,
        });
        registry.enroll(tx, { orgId: org, userId: person, role: "member" });
        return stamp;
      });
      const db = records({ ...settings, store, current: registry.authorize });
      const read = { ...await context("read"), grant: issued };
      const { operationKey: k } = await db.prepare(read);
      await db.change({ ...await context("write", k), grant: issued }, 0, note);
      const event = createEvent({
        source: "adm://accounts", type: ACCOUNTS_EVENT_TYPES.personErased, subject: accountsUrn("person", person),
        orgid: org, actortype: "system", actorid: "accounts", data: { org, userId: person, by: person },
      });
      store.transaction((tx) => registry.apply(tx, event));
      await expect(db.prepare(read)).rejects.toThrow(/forbidden/);
      expect(() => db.receipt(read, k)).toThrow(/forbidden/);
      if (!eraseFirst) expect(sweep(store).deleted).toBe(1);
      expect(store.transaction((tx) => registry.eraseReceipts(tx, 1))).toEqual({ deleted: eraseFirst ? 1 : 0, more: false });
      expect(sweep(store)).toEqual({ deleted: 0, more: false });
      expect(queue(store, due)).toHaveLength(0);
      expect(queue(store, personal)).toHaveLength(0);
      expect(store.transaction((tx) => tx.get(op(k)))).toBeUndefined();
      expect(queue(store, pending)).toHaveLength(1);
    }
  });

  it("rolls back an interrupted retirement and refuses a bad second pointer or missing record", async () => {
    const store = testStore();
    const db = records({ ...settings, store });
    const read = await context("read");
    const keys: string[] = [];
    for (let v = 0; v < 2; v++) {
      const k = (await db.prepare(read)).operationKey;
      await db.change(await context("write", k, { version: v }), v, note);
      keys.push(k);
    }
    const racing: AtomicStore = { transaction<T>(work: (tx: Transaction) => T) {
      return store.transaction((tx) => {
        const wrapped = { ...tx, delete(k: string) { tx.delete(k); throw new Error("stopped"); } };
        return work(wrapped);
      });
    } };
    expect(() => sweep(racing)).toThrow(/stopped/);
    expect(queue(store, due)).toHaveLength(2);
    const pointer = queue(store, due)[1]!;
    const raw = store.transaction((tx) => tx.get(pointer.key))!;
    const point = (value: string) => store.transaction((tx) => tx.put(pointer.key, value, { queue: due, at: later }));
    point(JSON.stringify({ ...JSON.parse(raw), id: "rec_different" }));
    expect(() => sweep(store)).toThrow(/Inconsistent/);
    expect(queue(store, due)).toHaveLength(2);
    for (const k of keys) expect(db.receipt(read, k)).not.toBeNull();
    point(raw);
    const key = storeKey("record", org, urn, grant.installationId);
    const record = store.transaction((tx) => tx.get(key))!;
    store.transaction((tx) => tx.delete(key));
    expect(() => sweep(store)).toThrow(/Inconsistent/);
    store.transaction((tx) => tx.put(key, JSON.stringify({ ...JSON.parse(record), version: 1 })));
    expect(() => sweep(store)).toThrow(/Inconsistent/);
    expect(queue(store, due)).toHaveLength(2);
    store.transaction((tx) => tx.put(key, record));
    expect(sweep(store).deleted).toBe(2);
  });

  it("makes scheduling, state and the queued event one commit", async () => {
    const store = testStore();
    const broken: AtomicStore = { transaction<T>(work: (tx: Transaction) => T) {
      return store.transaction((tx) => work({ ...tx, put(key, value, schedule) {
        tx.put(key, value, schedule);
        if (schedule?.queue === pending) throw new Error("interrupted after insert");
      } }));
    } };
    const db = records({ ...settings, store: broken });
    const read = await context("read");
    const { operationKey: key } = await db.prepare(read);
    await expect(db.change(await context("write", key), 0, note)).rejects.toThrow(/interrupted/);
    expect(db.read(read).version).toBe(0);
    expect(db.receipt(read, key)).toBeNull();
    for (const q of [pending, personal, due]) expect(queue(store, q)).toHaveLength(0);
  });
});

it("matches the independent seven-dimensional position rule for all 16,384 binary pairs", async () => {
  const values = Array.from({ length: 128 }, (_, i) => ({
    orgId: i & 1 ? org : "org_another1",
    subject: i & 2 ? urn : "urn:admetos:demo:profile:6899",
    principal: { kind: i & 4 ? "person" as const : "agent" as const, id: i & 8 ? "one" : "two" },
    grant: { installationId: i & 16 ? "first" : "second", revision: i & 32 ? 1 : 2 },
    expectedVersion: i & 64 ? 1 : 0,
    nonce: "8".repeat(32),
  }));
  const keys = await Promise.all(values.map(preparedOperationKey));
  let comparisons = 0;
  for (let i = 0; i < keys.length; i++) for (let j = 0; j < keys.length; j++) {
    if ((i === j) !== (keys[i] === keys[j])) throw Error("Position mismatch");
    comparisons++;
  }
  expect(comparisons).toBe(16_384);
  await expect(preparedOperationKey({ ...values[0]!, expectedVersion: Number.MAX_SAFE_INTEGER })).rejects.toThrow();
  await expect(preparedOperationKey({ ...values[0]!, nonce: "secret" })).rejects.toThrow();
});

it("keeps each maintenance decision with its record across physical subdivision, restart and other writers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "producer-retention-"));
  const handles = new Set<DatabaseSync>();
  const open = (path: string) => {
    const db = new DatabaseSync(path);
    handles.add(db);
    return db;
  };
  const closeAll = () => {
    for (const db of handles) db.close();
    handles.clear();
  };
  onTestFinished(() => { closeAll(); rmSync(dir, { recursive: true, force: true }); });
  const file = join(dir, "source.db"), writer = open(file);
  const root = initializeOwner(writer, "demo");
  const pathFor = (binding: OwnerBinding) => join(dir, binding.ownerId + ".db");
  const store = openOwner(writer, root);
  const original = records({ ...settings, store });
  const samples = [];
  for (let i = 0; i < 12; i++) {
    const subject = "urn:admetos:demo:profile:" + i;
    const read = await context("read", "", { subject, agent: i % 2 === 0 });
    const { operationKey: key } = await original.prepare(read);
    const send = await context("write", key, { subject, agent: i % 2 === 0, cut: geometry().split("") });
    const receipt = await original.change(send, 0, note);
    samples.push({ subject, read, send, receipt, key });
  }
  expect(queue(store, due)).toHaveLength(12);
  const decision = splitOwner(writer, root, { review: { reference: "retention", maxRows: 60, maxSharedRows: 0 }, pathFor });
  expect(() => sweep(store)).toThrow(/Physical owner/);
  closeAll();
  const cut = ownerIndex(root, [decision]);
  const reader = (leaf: OwnerBinding) => openOwner(open(pathFor(leaf)), leaf);
  const home = (subject: string) => cut.locate(address(org, subject));
  const live = (subject: string) => records({ ...settings, store: reader(home(subject)) });
  for (const row of samples) expect(live(row.subject).receipt(row.read, row.key)).toEqual(row.receipt);
  let deleted = 0, events = 0;
  for (const leaf of cut.leaves) {
    const a = reader(leaf), b = reader(leaf);
    const n = queue(a, due).length;
    expect(n).toBeGreaterThan(0);
    expect(sweep(a, later-1).deleted).toBe(0);
    expect(sweep(a, later, 1).deleted).toBe(1);
    expect(sweep(b).deleted).toBe(n - 1);
    expect(sweep(a).deleted).toBe(0);
    expect(queue(b, personal)).toHaveLength(0);
    events += queue(b, pending).length;
    deleted += n;
  }
  closeAll();
  expect(deleted).toBe(12);
  expect(events).toBe(12);
  for (const { read, key, subject, send } of samples) {
    const db = live(subject);
    expect(db.read(read).version).toBe(1);
    expect(db.receipt(read, key)).toBeNull();
    await expect(db.change(send, 0, note)).rejects.toThrow(/precondition_failed/);
  }
});
