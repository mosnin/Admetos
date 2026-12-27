import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import BetterSQLite from "better-sqlite3";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { canonicalJson, parseUrn } from "@admetos/contracts";
import { mockIssuer, TEST_AGENT, TEST_ORG } from "@admetos/conformance";
import { defineApp, serveApp } from "@admetos/sdk/app";
import { appAudience } from "@admetos/sdk/auth";
import { records } from "@admetos/sdk/records";
import { ArchiveError, portableRecords, type ArchiveWriters } from "@admetos/sdk/archive";
import { address } from "@admetos/sdk/geometry";
import { lifecycle } from "@admetos/sdk/lifecycle";
import {
  initializeOwner, joinWriters, openOwner, replayWriters, splitOwner, splitRange, writerIndex, type WriterBinding,
} from "@admetos/sdk/owners";
import { storeKey, type AtomicStore, type SQLiteConnection } from "@admetos/sdk/storage";
import { Note, notes } from "../../packages/conformance/templates/notes/src/contract.js";

interface DB extends SQLiteConnection { close(): void }
const drivers: Record<string, (path: string, read?: boolean) => DB> = {
  builtin: (p, read = false) => new DatabaseSync(p, { readOnly: read }),
  native: (p, read = false) => new BetterSQLite(p, { readonly: read }),
};

const app = defineApp({
  manifest: {
    ...notes.manifest, id: "demo", mcp: { url: notes.manifest.mcp.url }, events: { publishes: [] },
    objects: (["profile", "item"] as const).map(kind =>
      ({ kind, is: "document" as const, url: notes.manifest.homepage + "/" + kind + "/{id}" })),
  },
  tools: {
    ...notes.tools,
    remove: { ...notes.tools.save, description: "Remove one record.", agents: false,
      input: notes.tools.save.input.omit({ value: true }),
      policy: { effect: "destructive", target: { argument: "urn" } } },
  },
});
const registry = lifecycle(app);
const data = portableRecords(app, [
  { kind: "profile", schema: Note, schemaVersion: 1 },
  { kind: "item", schema: Note, schemaVersion: 3 },
]);
const orgId = "org_example1", snapshotId = "sample-17", scopes = app.manifest.auth.scopes;
const id = { orgId, snapshotId };
const people = [136335, 165658, 29029].map(n => address(orgId, "urn:admetos:demo:profile:"+n));
const review = { maxRecords: 12, maxBytes: 32_000, current: () => true, allow: () => true };
const split = { reference: "test", maxRows: 30, maxSharedRows: 5 };
const imported = { orgId: "org_example2", accountsId: "ins_new", expectedRevision: 0, scopes: ["context:read"] as const };
const stored = (value: string | null, version = 6) =>
  JSON.stringify({ schemaVersion: 1, version, value: value === null ? null : { text: value } });

for (const [driver, open] of Object.entries(drivers)) describe("portable records · " + driver, () => {
  function setup(empty = false) {
    const dir = mkdtempSync(join(tmpdir(), "admetos-archive-"));
    const live = new Set<DB>();
    const connect = (filename: string, read = false) => {
      const db = open(filename, read);
      if (!read) db.exec("PRAGMA synchronous=FULL");
      live.add(db);
      return db;
    };
    onTestFinished(() => {
      for (const handle of live) handle.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const original = join(dir, "source.db"), output = join(dir, "target.db");
    const db = connect(original);
    const root = initializeOwner(db, app.manifest.id);
    const store = openOwner(db, root);
    const pathFor = (b: WriterBinding) => b.ownerId === root.ownerId ? original : join(dir, b.ownerId+".db");
    const at = (b: WriterBinding) => connect(pathFor(b));
    const read = (b: WriterBinding) => connect(pathFor(b), true);
    const grant = store.transaction(tx => {
      const prior = registry.install(tx, { orgId, accountsId: "ins_prior", scopes, expectedRevision: 0 });
      tx.put(storeKey("record", orgId, people[0]!.subject, prior.installationId), stored("previous grant"));
      const granted = registry.install(tx, { orgId, accountsId: "ins_source", scopes, expectedRevision: 1 });
      tx.put(storeKey("record", orgId+"0", people[0]!.subject, granted.installationId), stored("unrelated"));
      registry.enroll(tx, { orgId, userId: "usr_sample123", role: "admin" });
      registry.admitAgent(tx, orgId, "agt_sample123");
      if (!empty) {
        for (const [i, point] of people.entries()) {
          tx.put(storeKey("record", orgId, point.subject, granted.installationId), stored(i === 1 ? null : "東京 "+i, 3+i));
        }
      }
      return granted;
    });
    const writers: ArchiveWriters = { writers: [root], connection: read, grant, maxWriters: 4, maxKeys: 4 };
    const scan = data.scanWriters(id, writers, review);
    const chunks: Uint8Array[] = [];
    const archive = data.exportWriters(scan, writers, bytes => { chunks.push(bytes); return bytes.length; }, review);
    const target = connect(output);
    const owner = initializeOwner(target, app.manifest.id);
    const plan = { owner, archive, installation: imported };
    return { db, root, grant, at, pathFor, read, output, connect, store, target, writers, scan, archive, chunks, plan };
  }

  it("exports just current data, in the same order through two cuts inside a single home", () => {
    const { db, root, writers, scan, archive, chunks, pathFor, at } = setup();
    expect(new Set(people.map(p => p.home)).size).toBe(1);
    expect(scan).toMatchObject({ keys: 4, writers: 1, inventory: { kinds: [
      { kind: "item", live: 0, deleted: 0 }, { kind: "profile", live: 2, deleted: 1 },
    ] } });
    const text = new TextDecoder().decode(Buffer.concat(chunks));
    expect(text).not.toMatch(/sample123|previous grant|unrelated|ins_source|installation|receipt/i);
    expect(text.split("\n").slice(1,-1).map(line => JSON.parse(line).subject)).toEqual(people.map(p => p.subject));
    // The unrelated organization's record is below the first boundary.
    expect(address(orgId+"0", people[0]!.subject).home).toBeLessThan(people[1]!.home);
    const first = splitRange(db, root, {
      review: split, cut: { at: people[1]!, leftRecords: 2, rightRecords: 2 }, pathFor,
    });
    const second = splitRange(at(first.right), first.right, {
      review: split, cut: { at: people[2]!, leftRecords: 1, rightRecords: 1 }, pathFor,
    });
    const cut = { ...writers, writers: writerIndex(root, [second, first]).leaves };
    expect(data.scanWriters(id, cut, review)).toEqual({ ...scan, writers: 3 });
    const next: Uint8Array[] = [];
    expect(data.exportWriters(scan, cut, bytes => { next.push(bytes); return bytes.length; }, review)).toEqual(archive);
    expect(Buffer.concat(next)).toEqual(Buffer.concat(chunks));
    for (const list of [writers.writers, [...cut.writers].reverse(), cut.writers.slice(1), cut.writers.slice(0,2),
      [cut.writers[0]!, cut.writers[2]!], [...cut.writers, cut.writers[0]!]]) {
      expect(() => data.scanWriters(id, { ...writers, writers: list }, review)).toThrow(ArchiveError);
    }
    expect(() => data.scanWriters(id, { ...cut, maxWriters: 2 }, review)).toThrow(/limit/);
  });

  it("checks key budgets, lifetime, compatible state and same-length content drift before releasing the file", () => {
    const { db, root, grant, writers, store, scan, pathFor, at } = setup();
    expect(() => data.scanWriters(id, { ...writers, maxKeys: 3 }, review)).toThrow(/limit/);
    expect(() => data.scanWriters(id, writers, { ...review, maxRecords: 2 })).toThrow(/limit/);
    expect(() => data.scanWriters(id, writers, { ...review, maxBytes: scan.bytes-1 })).toThrow(/limit/);
    expect(() => data.scanWriters(id, { ...writers, grant: { ...grant, revision: 1 } }, review)).toThrow(/source/);
    const key = storeKey("record", orgId, people[0]!.subject, grant.installationId);
    store.transaction(tx => tx.put(key, stored("東京 1", 3)));
    const changed = data.scanWriters(id, writers, review);
    expect(changed.bytes).toBe(scan.bytes);
    expect(changed.inventory).toEqual(scan.inventory);
    expect(changed.recordsDigest).not.toEqual(scan.recordsDigest);
    expect(() => data.exportWriters(scan, writers, chunk => chunk.length, review)).toThrow(/digest/);
    const { left, right } = splitOwner(db, root, { pathFor, review: split });
    const splitSource = { ...writers, writers: [left, right] };
    expect(data.scanWriters(id, splitSource, review)).toEqual({ ...changed, writers: 2 });
    openOwner(at(right), right).transaction(tx => {
      registry.install(tx, { orgId, accountsId: "ins_source", expectedRevision: grant.revision, scopes });
    });
    expect(() => data.scanWriters(id, splitSource, review)).toThrow(/source/);
  });

  it("checks the workspace, snapshot, grant and declared budgets before opening even one file", () => {
    const { writers, scan } = setup();
    let opened = 0;
    const source = { ...writers, connection(binding: WriterBinding) {
      opened++;
      return writers.connection(binding);
    } };
    const sink = (b: Uint8Array) => b.length;
    for (const input of [{ orgId, snapshotId: "" }, { ...id, orgId: "bad\nworkspace" }]) {
      expect(() => data.scanWriters(input, source, review)).toThrow(/inventory/);
    }
    const changed = { ...source, grant: { ...scan.grant, revision: 20 } };
    expect(() => data.exportWriters(scan, changed, sink, review)).toThrow(/source/);
    expect(() => data.exportWriters(scan, source, sink, { ...review, maxRecords: 1 })).toThrow(/limit/);
    const edited = { ...scan, inventory: { ...scan.inventory, appId: "other" } };
    expect(() => data.exportWriters(edited, source, sink, review)).toThrow(/inventory/);
    expect(() => data.exportWriters({ ...scan, recordsDigest: "" }, source, sink, review)).toThrow(/digest/);
    expect(() => data.scanWriters(id, source, { ...review, current: () => false })).toThrow(/decision/);
    expect(opened).toBe(0);
  });

  it("refuses unreadable rows, unreviewed schemas or raw encodings without leaving a lock behind", () => {
    const { db, writers, grant } = setup();
    const key = storeKey("record", orgId, people[0]!.subject, grant.installationId);
    const bound = { ...writers, connection: () => db };
    for (const value of ["{", "\0", '{"version":1,"version":3,"schemaVersion":1,"value":null}',
      stored("x".repeat(262144)), stored("x").replace('"schemaVersion":1','"schemaVersion":3')]) {
      db.prepare("UPDATE admetos_sdk_v1 SET v=? WHERE k=?").run(value, key);
      expect(() => data.scanWriters(id, bound, review)).toThrow(ArchiveError);
    }
    db.prepare("UPDATE admetos_sdk_v1 SET v=CAST(X'ff' AS TEXT) WHERE k=?").run(key);
    expect(() => data.scanWriters(id, bound, review)).toThrow(ArchiveError);
    db.prepare("UPDATE admetos_sdk_v1 SET v=? WHERE k=?").run(stored("ok"), key);
    expect(data.scanWriters(id, bound, review).keys).toBe(4);
  });

  for (const empty of [false, true]) it("atomically seeds and recovers an isolated root, empty = " + empty, () => {
    const { output, connect, target, plan, chunks, archive, grant } = setup(empty);
    const before = openOwner(target, plan.owner);
    expect(data.inspectImport(target, plan, review)).toBeNull();
    const installed = data.importOwner(target, plan, chunks, review);
    expect(installed.installationId).not.toEqual(grant.installationId);
    expect(installed.revision).toBe(1);
    expect(data.inspectImport(connect(output, true), plan, review)).toEqual(installed);
    expect(() => data.importOwner(target, plan, chunks, review)).toThrow(/destination/);
    expect(() => data.inspectImport(target,
      { ...plan, installation: { ...imported, accountsId: "different" } }, review)).toThrow(ArchiveError);
    expect(() => data.inspectImport(target, { ...plan, archive: { ...archive, digest: "sha256:"+"1".repeat(64) } },
      review)).toThrow(ArchiveError);
    before.transaction(tx => {
      expect(registry.state(tx, imported.orgId)).toMatchObject({ grant: installed, scopes: imported.scopes });
      expect(registry.grant(tx, orgId)).toBeNull();
      expect(registry.member(tx, imported.orgId, "usr_sample123")).toBeNull();
      for (const [i, p] of people.entries()) {
        const actual = tx.get(storeKey("record", imported.orgId, p.subject, installed.installationId));
        expect(actual).toBe(empty ? undefined : stored(i === 1 ? null : "東京 "+i, 3+i));
        expect(tx.get(storeKey("record", orgId, p.subject, grant.installationId))).toBeUndefined();
        expect(address(imported.orgId, p.subject).home).not.toBe(p.home);
      }
    });
    expect(target.prepare("SELECT k FROM admetos_sdk_v1").all().length).toBe(empty ? 3 : 6);
    if (!empty) {
      before.transaction(tx => tx.put(storeKey("record", imported.orgId, people[0]!.subject,
        installed.installationId), stored("東京 1", 3)));
      expect(() => data.inspectImport(target, plan, review)).toThrow(/digest/);
    }
    before.transaction(tx => registry.admitAgent(tx, imported.orgId, "agt_sample123"));
    expect(() => data.inspectImport(target, plan, review)).toThrow(/destination/);
  });

  for (const empty of [false, true]) it("identifies one accepted snapshot among two valid files with the same data, empty = " + empty, () => {
    const { target, plan, chunks, archive, writers } = setup(empty);
    const scan = data.scanWriters({ ...id, snapshotId: "sample-18" }, writers, review);
    const other = data.exportWriters(scan, writers, b => b.length, review);
    expect(archive.recordsDigest).toBe(other.recordsDigest);
    expect(archive.digest).not.toBe(other.digest);
    data.importOwner(target, plan, chunks, review);
    expect(() => data.inspectImport(target, { ...plan, archive: other }, review)).toThrow(ArchiveError);
    expect(data.inspectImport(target, plan, review)).toMatchObject({ revision: 1 });
  });

  it("moves two live kinds, a recreated subject and a deletion across actual application calls", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const { store, writers, target, plan } = setup(true);
    const issuer = await mockIssuer();
    const auth = { audience: appAudience("demo"), scope: "context:read context:write" };
    const human = () => issuer.accessToken({ ...auth, sub: "usr_sample123", org: { ...TEST_ORG, id: orgId } });
    const old = await human();
    vi.setSystemTime(Date.now() + 1000);
    const person = await human();
    const agent = await issuer.agentToken({ ...auth, org: orgId, agent: { id: "agt_sample123", name: "Author" } });
    function service(owner: AtomicStore) {
      const options = { app, store: owner, schema: Note, current: registry.authorize };
      const item = records({ ...options, kind: "item", schemaVersion: 3 });
      const profile = records({ ...options, kind: "profile", schemaVersion: 1 });
      const select = (urn: string) => parseUrn(urn)?.kind === "item" ? item : profile;
      return serveApp(app, {
        issuer: issuer.issuer, jwks: issuer.jwks,
        authorize: request => owner.transaction(tx => registry.authorize(tx, request)),
        handlers: {
          get(ctx, { urn }) {
            const { value, version } = select(urn).read(ctx);
            return { value, version };
          },
          save: (ctx, { urn, version, value }) => select(urn).change(ctx, version, value),
          remove: (ctx, { urn, version }) => select(urn).change(ctx, version, null),
          receipt: (ctx, { urn, requestId }) => ({ receipt: select(urn).receipt(ctx, requestId) }),
        },
      });
    }
    async function call(endpoint: ReturnType<typeof service>, token: string, name: string, args: object, status = 200) {
      const reply = await endpoint.fetch(new Request(app.manifest.mcp.url, {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }));
      expect(reply.status).toBe(status);
      if (status !== 200) return;
      const { result } = await reply.json() as { result: { isError?: boolean; structuredContent?: unknown } };
      expect(result?.structuredContent).toBeDefined();
      expect(result.isError).toBeFalsy();
      return result.structuredContent;
    }
    const from = service(store);
    const urn = "urn:admetos:demo:item:7", deleted = "urn:admetos:demo:item:8", other = people[0]!.subject;
    // A token from the reinstall second is still ineligible after the clock advances.
    await call(from, old, "get", { urn }, 403);
    for (const [i, name] of [urn, deleted, other].entries()) {
      await call(from, person, "save", { urn: name, version: 0, requestId: "save-" + i, value: { text: "First" } });
      if (i < 2) await call(from, person, "remove", { urn: name, version: 1, requestId: "remove-" + i });
    }
    const value = { text: "Reopened • 東京" };
    await call(from, agent, "save", { urn, version: 2, requestId: "recreate", value });
    const cut = data.scanWriters(id, writers, review);
    expect(cut.inventory.kinds).toMatchObject([
      { kind: "item", schemaVersion: 3, live: 1, deleted: 1 }, { kind: "profile", live: 1, deleted: 0 },
    ]);
    const file: Uint8Array[] = [];
    const archive = data.exportWriters(cut, writers, b => { file.push(b); return b.length; }, review);
    const approved = { ...plan, archive, installation: { ...imported, scopes } };
    const grant = data.importOwner(target, approved, file, review);
    expect(data.inspectImport(target, approved, review)).toEqual(grant);
    const copy = openOwner(target, plan.owner);
    copy.transaction(tx => registry.admitAgent(tx, imported.orgId, TEST_AGENT.id));
    const to = service(copy);
    const reader = await issuer.agentToken({ ...auth, org: imported.orgId });
    for (const name of [urn, deleted, other]) {
      expect(await call(to, reader, "get", { urn: name })).toEqual(await call(from, person, "get", { urn: name }));
    }
    expect(await call(to, reader, "get", { urn: deleted })).toEqual({ value: null, version: 2 });
    expect(await call(to, reader, "get", { urn })).toEqual({ value, version: 3 });
    expect(await call(to, reader, "save", {
      urn: deleted, version: 2, requestId: "fresh-edit", value,
    })).toMatchObject({ subject: deleted, version: 3 });
    expect(await call(from, person, "get", { urn: deleted })).toEqual({ value: null, version: 2 });
  });

  it("binds the destination grant even on an empty import", () => {
    const { target, plan, chunks } = setup(true);
    const grant = data.importOwner(target, plan, chunks, review);
    const key = storeKey("installation", app.manifest.id, imported.orgId);
    const other = { ...grant, installationId: "00000000-1111-4222-8333-444444444444" };
    openOwner(target, plan.owner).transaction(tx => {
      const state = registry.state(tx, imported.orgId)!;
      tx.put(key, JSON.stringify({ ...state, grant: other }));
    });
    expect(() => data.inspectImport(target, plan, review)).toThrow(/digest/);
  });

  it("keeps the private destination evidence across split and join, and out of later exports", () => {
    const { target, plan, chunks, output, connect, pathFor, at } = setup();
    const grant = data.importOwner(target, plan, chunks, review);
    const key = storeKey("record-import", app.manifest.id, imported.orgId);
    const accepted = { protocol: "admetos.record.import.v1", ...plan, grant };
    const digest = "sha256:" + createHash("sha256").update(canonicalJson(accepted)).digest("hex");
    const witness = canonicalJson({ importVersion: 1, digest });
    const file = (b: WriterBinding) => b.ownerId === plan.owner.ownerId ? output : pathFor(b);
    const change = splitOwner(target, plan.owner, { review: split, pathFor: file });
    const { pairs: [pair] } = replayWriters(plan.owner, [change]);
    for (const b of [change.left, change.right]) {
      expect(openOwner(at(b), b).transaction(tx => tx.get(key))).toEqual(witness);
    }
    const returned = joinWriters(at(change.left), pair!, { pathFor: file,
      review: { reference: "return", maxRows: 20, maxSharedRows: 4, maxBytes: 32000 } });
    expect(returned.counts.shared).toBe(2);
    const binding = returned.target;
    const source = { writers: [binding], grant, maxWriters: 1, maxKeys: 3, connection: () => connect(file(binding), true) };
    const scan = data.scanWriters({ ...id, orgId: imported.orgId }, source, review);
    const outputChunks: Uint8Array[] = [];
    const again = data.exportWriters(scan, source, b => { outputChunks.push(b); return b.length; }, review);
    expect(again.recordsDigest).toBe(plan.archive.recordsDigest);
    expect(again.digest).not.toBe(plan.archive.digest);
    expect(new TextDecoder().decode(Buffer.concat(outputChunks))).not.toContain(digest);
  });

  it("rolls back all staged rows at every prefix, including a terminal denial", () => {
    const { target, plan, chunks } = setup();
    const other = { ...plan, installation: { ...imported, orgId } };
    expect(() => data.importOwner(target, other, chunks, review)).toThrow(/destination/);
    for (let i = 0; i < chunks.length; i++) {
      expect(() => data.importOwner(target, plan, chunks.slice(0,i), review)).toThrow(ArchiveError);
      expect(data.inspectImport(target, plan, review)).toBeNull();
    }
    let current = true;
    function* changed() { yield* chunks; current = false; }
    expect(() => data.importOwner(target, plan, changed(), { ...review, current: () => current })).toThrow(/decision/);
    expect(data.inspectImport(target, plan, review)).toBeNull();
    expect(() => data.importOwner(target, plan, chunks, { ...review, allow: r => r.value !== null })).toThrow(/decision/);
    const wrong = { ...plan, archive: { ...plan.archive, digest: "sha256:"+"0".repeat(64) } };
    expect(() => data.importOwner(target, wrong, chunks, review)).toThrow(/digest/);
    expect(data.inspectImport(target, plan, review)).toBeNull();
    expect(target.prepare("SELECT k FROM admetos_sdk_v1").all()).toHaveLength(1);
  });
});
