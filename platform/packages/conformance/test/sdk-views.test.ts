import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { RECORD_VIEW_PATH, recordViewOf, type EventEnvelope, type GrantRevision } from "@admetos/contracts";
import { defineApp, z } from "@admetos/sdk/app";
import { eventsClient } from "@admetos/sdk/events";
import { address } from "@admetos/sdk/geometry";
import { outbox } from "@admetos/sdk/outbox";
import { initializeOwner, openOwner, ownerIndex, splitOwner, type OwnerBinding } from "@admetos/sdk/owners";
import { records, retireReceipts, RECORD_VIEW_SCHEMA, type PublishView, type RecordProjection } from "@admetos/sdk/records";
import { memoryStore, storeKey, type AtomicStore } from "@admetos/sdk/storage";
import { recordingBus } from "../src/bus.js";
import { app as legacy, manifest, urn } from "./sdk-fixture.js";
import { config, context, grant, local, note, org, publish, sqlite } from "./sdk-record-fixture.js";

const events = { ...manifest.events, publishes: ["changed", "deleted"].map(verb => ({
  type: "com.admetos.demo.profile." + verb, schema: RECORD_VIEW_SCHEMA,
})) };
const app = defineApp({ manifest: { ...manifest, events }, tools: legacy.tools });
const schema = z.strictObject({ title: z.string(), privateBody: z.string() });
const value = { title: "Onboarding", privateBody: "Never publish the source paragraph" };
const ref = { urn: "urn:admetos:sales:lead:7", rel: "about", is: "person" } as const;
const select: PublishView<typeof value> = (v, r) => {
  expect(Object.isFrozen(v) && Object.isFrozen(r)).toBe(true);
  return { visibility: "workspace", object: { is: "document", title: v.title }, links: [ref] };
};
const properties = { ...config, app, schema, event: "changed", publishView: select };
function queued(store: AtomicStore) {
  return store.transaction(tx => tx.due(storeKey("pending", "demo"), Number.MAX_SAFE_INTEGER, 100)
    .map(({ key }) => JSON.parse(tx.get(key)!) as { event: EventEnvelope })
    .map(({ event }) => event));
}
const data = (e: EventEnvelope) => recordViewOf(e, "demo", org);

for (const fixture of [local, sqlite]) describe("publishing views using " + fixture.name, () => {
  it("publishes exactly the selected fields, checks intent, deletes privately and restores", async () => {
    const { store, close } = fixture();
    onTestFinished(close);
    const db = records({ ...properties, store, now: () => 2000 });
    const a = await context("write", "save", { agent: true });
    const receipt = await db.change(a, 0, value);
    await expect(db.change(a, 0, value)).resolves.toEqual(receipt);
    expect(queued(store)).toHaveLength(1);
    const first = queued(store)[0]!;
    expect(first).toMatchObject({ dataschema: RECORD_VIEW_SCHEMA, id: receipt.eventId, actortype: "system", actorid: "demo", subject: urn });
    expect(data(first)).toEqual({
      viewVersion: 1, visibility: "workspace", version: 1, revision: 1, agentId: a.principal.id,
      object: { is: "document", title: value.title }, links: [ref],
    });
    expect(JSON.stringify(first)).not.toContain(value.privateBody);
    expect(db.read(await context("read"))).toEqual({ version: 1, value, etag: '"admetos-v1-1"' });
    const changed = records({ ...properties, store, publishView: () => ({
      visibility: "restricted", audience: { principals: [], teams: [] }, object: { is: "document", title: value.title }, links: [],
    }) });
    await expect(changed.change(a, 0, value)).rejects.toThrow("conflict");
    await db.change(await context("remove", "remove"), 1, null);
    await changed.change(await context("write", "restore"), 2, value);
    const orders = queued(store).map(data).sort((x, y) => x!.revision - y!.revision);
    expect(orders[1]).toEqual({ viewVersion: 1, visibility: "deleted", links: [], revision: 2, version: 2,
      audience: { principals: [], teams: [] } });
    expect(orders[2]).toMatchObject({ visibility: "restricted", links: [], revision: 3, version: 3 });
    expect(db.receipt(await context("read", "read", { agent: true }), "save")).toEqual(receipt);
    expect(queued(store).find(e => e.data?.revision === 2)?.type).toBe("com.admetos.demo.profile.deleted");
  });

  it("keeps the publication sequence beyond a new installation, a regressing clock and a denied send", async () => {
    const { store, close } = fixture();
    onTestFinished(close);
    let current: GrantRevision | null = grant;
    let at = 8000;
    const db = records({ ...properties, store, now: () => at--, current: () => current });
    await db.change(await context("write", "save"), 0, value);
    await db.change(await context("remove", "drop"), 1, null);
    current = { installationId: "install.demo.2", revision: 1 };
    const next = { ...await context("write", "again"), grant: current };
    await expect(db.change(next, 0, value)).resolves.toMatchObject({ version: 1 });
    expect(queued(store).map(e => data(e)?.revision)).toEqual([3, 2, 1]);
    await expect(db.change(await context("write", "stale"), 2, value)).rejects.toThrow("forbidden");
    const bus = recordingBus({ app: "demo" });
    const worker = outbox({ ...publish, app, store, fetch: bus.fetch, eventsUrl: bus.eventsUrl, current: () => current });
    expect(await worker.drain({ batchSize: 10 })).toMatchObject({ sent: 1, dead: 2 });
    expect(bus.stored.map(data)).toMatchObject([{ version: 1, revision: 3 }]);
    current = null;
    await expect(db.change(next, 0, value)).rejects.toThrow("forbidden");
  });

  it("does not reissue a retained revision without a matching active installation row", async () => {
    const { store, close } = fixture();
    onTestFinished(close);
    const db = records({ ...properties, store });
    await db.change(await context("write", "save"), 0, value);
    const next = await context("write", "later");
    const legacyWriter = records({ ...properties, app: legacy, publishView: undefined, store });
    await expect(legacyWriter.change(next, 1, value)).rejects.toThrow("conflict");
    const key = storeKey("view", org, urn);
    store.transaction(tx => tx.delete(key));
    await expect(db.change(next, 1, value)).rejects.toThrow("conflict");
    const last = { viewVersion: 1, revision: 1, installationId: grant.installationId, version: 1 };
    store.transaction(tx => tx.put(key, JSON.stringify({ ...last, revision: 7 })));
    await expect(db.change(next, 1, value)).rejects.toThrow("conflict");
    expect(queued(store).map(data)).toMatchObject([{ revision: 1 }]);
    expect(db.read(await context("read")).version).toBe(1);
    store.transaction(tx => {
      tx.put(key, JSON.stringify(last));
      tx.delete(storeKey("record", org, urn, grant.installationId));
    });
    await expect(db.change(next, 0, value)).rejects.toThrow("conflict");
    expect(queued(store).map(data)).toMatchObject([{ revision: 1 }]);
  });
});

it("requires the declared schema, explicit visibility, a matching kind and no unexpected fields", async () => {
  const store = memoryStore();
  const use = { ...properties, store };
  expect(() => records({ ...use, app: legacy })).toThrow(/Declare/);
  expect(() => records({ ...use, publishView: undefined })).toThrow(/publishView/);
  expect(() => records({ ...use, event: "deleted" })).toThrow(/Declare/);
  expect(() => records({ ...use, event: undefined })).toThrow(/Declare/);
  const a = await context("write");
  for (const item of [
    { object: { is: "document", title: "Implicit" }, links: [] },
    { visibility: "workspace", object: { is: "person", title: "Mismatch" }, links: [] },
    { visibility: "restricted", object: { is: "document", title: "Missing" }, links: [] },
    { visibility: "workspace", object: { is: "document", title: "Extra", privateBody: "Never" }, links: [] },
    { visibility: "workspace", object: { is: "document", title: "Extra" }, links: [ref, ref] },
    { visibility: "deleted", audience: { principals: [], teams: [] }, links: [] },
    { visibility: "workspace", object: { is: "document", title: "No set" } },
    { visibility: "workspace", object: { is: "document", title: "Derived" }, links: [], agentId: "agt_other123" },
    Promise.resolve({}),
  ]) {
    const bad = records({ ...use, publishView: () => item as unknown as RecordProjection });
    await expect(bad.change(a, 0, value)).rejects.toThrow("invalid_argument");
    expect(store.stats().rows).toBe(0);
  }
  const denied = records({ ...use, current: () => null });
  await expect(denied.change(a, 0, value)).rejects.toThrow("forbidden");
  expect(store.stats().rows).toBe(0);
  const full = memoryStore({ maxRows: 3 });
  await expect(records({ ...use, store: full }).change(a, 0, value)).rejects.toThrow("capacity_exhausted");
  expect(full.stats().rows).toBe(0);
});

it("keeps the default event small and pins the view protocol through retries and batch acknowledgement", async () => {
  const store = memoryStore();
  const base = records({ ...config, store, event: "changed", now: () => 1000 });
  const a = await context("write", "one");
  await base.change(a, 0, note);
  expect(queued(store)[0]!.data).toEqual({ version: 1 });
  expect(store.stats().rows).toBe(3);
  const other = memoryStore();
  const db = records({ ...properties, store: other, now: () => 2000 });
  await db.change(a, 0, value);
  await db.change(await context("write", "two"), 1, value);
  const bus = recordingBus({ app: "demo" });
  let clock = 3000;
  let confirm = false;
  const worker = outbox({ ...publish, app, store: other, eventsUrl: bus.eventsUrl, now: () => clock,
    async fetch(url, opts) {
      const response = await bus.fetch(url, opts);
      if (!confirm && String(url).endsWith(RECORD_VIEW_PATH)) {
        const { accepted } = await response.json() as { accepted: string[] };
        return Response.json({ accepted });
      }
      return response;
    },
  });
  expect(await worker.drain({ batchSize: 2 })).toMatchObject({ pending: 2 });
  confirm = true;
  clock = worker.nextAttemptAt()!;
  expect(await worker.drain({ batchSize: 2 })).toMatchObject({ sent: 2 });
  expect(bus.stored).toHaveLength(2);
  expect(bus.sent).toHaveLength(4);
  expect(bus.requests.filter(r => r.url.endsWith("/v1/events"))).toHaveLength(0);
  const client = eventsClient({ baseUrl: bus.eventsUrl, fetch: bus.fetch, token: "synthetic" });
  await expect(client.publish(bus.stored)).resolves.toMatchObject({ accepted: bus.stored.map(e => e.id) });
  await expect(client.publish([bus.stored[0]!, queued(store)[0]!])).rejects.toThrow(/separate/);
  const original = bus.stored[0]!;
  await expect(client.publish({ ...original, id: "unrelated", idempotencykey: "another" })).rejects.toThrow(/422/);
  expect(bus.stored).toHaveLength(2);
});

it("never falls back to an additive event on a missing view endpoint", async () => {
  const store = memoryStore();
  const db = records({ ...properties, store });
  await db.change(await context("write"), 0, value);
  const bus = recordingBus({ app: "demo" });
  const sends: string[] = [];
  const worker = outbox({ ...publish, app, store, eventsUrl: bus.eventsUrl, async fetch(url, options) {
    if (String(url).startsWith(bus.eventsUrl)) {
      sends.push(String(url));
      return Response.json({}, { status: 404 });
    }
    return bus.fetch(url, options);
  } });
  expect(await worker.drain()).toMatchObject({ dead: 1, pending: 0, sent: 0 });
  expect(sends).toEqual([bus.eventsUrl + RECORD_VIEW_PATH]);
});

it("keeps counter, record, receipt and view together after a split, then retires the receipt alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "record-view-"));
  const source = new DatabaseSync(join(dir, "parent.db"));
  const handles = [source];
  onTestFinished(() => {
    for (const db of handles) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const root = initializeOwner(source, "demo");
  const owner = openOwner(source, root);
  const db = records({ ...properties, store: owner, retainPreparedForMs: 200, now: () => 1000 });
  const cases = [];
  for (let i = 0; i < 10; i++) {
    const subject = urn + "." + i;
    const read = await context("read", "unused", { subject, agent: true });
    const { operationKey } = await db.prepare(read);
    const write = await context("write", operationKey, { subject, agent: true });
    const saved = await db.change(write, 0, value);
    cases.push({ subject, read, write, operationKey, saved });
  }
  const pathFor = (b: OwnerBinding) => join(dir, b.ownerId + ".db");
  const decision = splitOwner(source, root, { pathFor, review: { reference: "views-01", maxRows: 40, maxSharedRows: 0 } });
  expect(decision.counts.parent).toBe(40);
  const directory = ownerIndex(root, [decision]);
  const stores = new Map(directory.leaves.map(leaf => {
    const file = new DatabaseSync(pathFor(leaf));
    handles.push(file);
    return [leaf.ownerId, openOwner(file, leaf)];
  }));
  const at = (subject: string) => stores.get(directory.locate(address(org, subject)).ownerId)!;
  const current = records({ ...properties, store: p => at(p.subject) });
  for (const { subject, read, operationKey, saved } of cases) {
    expect(current.receipt(read, operationKey)).toEqual(saved);
    expect(queued(at(subject)).find(e => e.subject === subject)?.data?.revision).toBe(1);
  }
  for (const store of stores.values()) {
    expect(retireReceipts({ appId: "demo", store, now: () => 1200 }).deleted).toBeGreaterThan(0);
  }
  for (const { subject, read, operationKey } of cases) {
    expect(current.receipt(read, operationKey)).toBeNull();
    const save = await context("write", "later", { subject });
    await current.change(save, 1, value);
    const rows = queued(at(subject)).filter(e => e.subject === subject);
    expect(rows.map(e => e.data?.revision)).toEqual([1, 2]);
  }
});
