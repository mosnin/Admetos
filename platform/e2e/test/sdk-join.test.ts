import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import BetterSQLite from "better-sqlite3";
import { describe, expect, it, onTestFinished } from "vitest";
import { createEvent } from "@admetos/sdk/events";
import { address } from "@admetos/sdk/geometry";
import {
  OwnerUnavailable, initializeOwner, inspectWriter, joinWriters, openWriter, replayWriters, splitOwner, splitRange,
  writerChange, writerDecision, type WriterBinding, type WriterPair,
} from "@admetos/sdk/owners";
import { storeKey, type SQLiteConnection } from "@admetos/sdk/storage";

interface DB extends SQLiteConnection { close(): void }
const drivers: Record<string, (path: string) => DB> = {
  builtin: p => new DatabaseSync(p),
  native: p => new BetterSQLite(p),
};
const org = "org_example1";
const point = (id: number) => address(org, "urn:admetos:demo:profile:" + id);
const [a, b, c] = [point(136335), point(165658), point(29029)] as const;
const record = (id: number, era = 0) => storeKey("record", org, point(id).subject, "installation-" + era);
const row = (i: number) => JSON.stringify({ schemaVersion: 1, version: 1 + i,
  value: i ? { i, text: "西 · 🏔️" } : null });
const revoked = storeKey("agent", "demo", org, "agt_12345678");
const erased = storeKey("member", "demo", org, "usr_12345678");
const removal = JSON.stringify({ installationId: "i", role: null, teams: [], erased: true, validFrom: 1 });
const schedule = { queue: storeKey("person-erasure", "demo"), at: 0 };
const header = storeKey("physical-owner");
const split = { reference: "grow", maxRows: 100, maxSharedRows: 5 };
const review = { reference: "quiet", maxRows: 128, maxSharedRows: 5, maxBytes: 65536 };

function image(db: DB) {
  return db.prepare("SELECT k,v,queue,at FROM admetos_sdk_v1 WHERE k<>? ORDER BY k").all(header) as
    { k: string; v: string; queue: string | null; at: number | null }[];
}
const bytes = (db: DB) => image(db).reduce((n, r) => n + Buffer.byteLength(r.k + r.v + (r.queue ?? "")), 0);

for (const [name, open] of Object.entries(drivers)) describe("reunite physical writers · " + name, () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), "admetos-join-"));
    const live = new Set<DB>();
    function connect(path: string) {
      const db = open(path);
      live.add(db);
      db.exec("PRAGMA synchronous=FULL");
      return db;
    }
    onTestFinished(() => {
      for (const handle of live) handle.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const initial = join(dir, "first.db");
    const db = connect(initial);
    const root = initializeOwner(db, "demo");
    const pathFor = (w: WriterBinding) => w.ownerId === root.ownerId ? initial : join(dir, w.ownerId + ".db");
    const host = (w: WriterBinding) => connect(pathFor(w));
    const cached = openWriter(host(root), root);
    const options = { pathFor, review };
    function grow() {
      const change = splitOwner(db, root, { review: split, pathFor });
      const pair = replayWriters(root, [change]).pairs[0]!;
      return { change, pair, left: host(pair.left), right: host(pair.right) };
    }
    return { dir, db, root, pathFor, connect, host, cached, options, grow };
  }

  it("permanently retires both leaves and returns to one new root, even after another split", () => {
    const { root, cached, host, grow, options, pathFor, db } = setup();
    cached.transaction(tx => {
      for (let i = 0; i < 70; i++) tx.put(record(i), row(i));
      tx.put(revoked, "revoked");
      tx.put(erased, removal, schedule);
    });
    const before = image(db);
    const { change, pair, left, right } = grow();
    const stale = [cached, openWriter(left, pair.left), openWriter(right, pair.right)];
    const sourceBytes = bytes(left) + bytes(right);
    const fact = joinWriters(left, pair, options);
    const target = host(fact.target);
    expect(image(target)).toEqual(before);
    expect(fact.counts).toEqual({ left: change.counts.left, right: change.counts.right, shared: 2,
      target: 72, sourceBytes, sharedBytes: sourceBytes - bytes(target), targetBytes: bytes(target) });
    expect(fact.target.ownerId).toBe(fact.target.treeId);
    expect(fact.target.treeId).not.toBe(root.treeId);
    expect(Object.isFrozen(fact.pair)).toBe(true);
    expect(writerChange(db, root)).toEqual(change);
    for (const original of [pair.left, pair.right]) {
      const old = host(original);
      expect(writerChange(old, original)).toEqual(fact);
      expect(() => writerDecision(old, original)).toThrow(OwnerUnavailable);
      expect(image(old)).toEqual([]);
    }
    for (const handle of stale) expect(() => handle.transaction(() => {})).toThrow(OwnerUnavailable);
    expect(() => openWriter(target, root)).toThrow(OwnerUnavailable);
    const store = openWriter(target, fact.target);
    store.transaction(tx => {
      expect(tx.get(revoked)).toBe("revoked");
      expect(tx.get(record(0))).toBe(row(0));
      expect(tx.due(schedule.queue, 0, 1)).toEqual([{ key: erased, at: 0 }]);
      tx.put(record(70), row(70));
    });
    expect(joinWriters(left, pair, options)).toEqual(fact);
    expect(image(target)).toHaveLength(73);
    expect(fact.target.ownerVersion).toBe(1);
    if (fact.target.ownerVersion !== 1) throw new Error("Expected a root");
    const again = splitOwner(target, fact.target, { review: split, pathFor });
    const view = replayWriters(root, [again, fact, change, fact]);
    expect(view.leaves).toEqual([again.left, again.right]);
    const current = view.locate(point(70));
    expect(openWriter(host(current), current).transaction(tx => tx.get(record(70)))).toBe(row(70));
    expect(() => joinWriters(left, pair, options)).toThrow(OwnerUnavailable);
    for (const handle of stale) expect(() => handle.transaction(() => {})).toThrow(OwnerUnavailable);
  });

  it("recombines nested intervals inside one home without losing another lifetime or a later edit", () => {
    const { db, root, cached, host, pathFor, options } = setup();
    expect([a.home, b.home, c.home]).toEqual([8010548, 8010548, 8010548]);
    cached.transaction(tx => {
      for (let i=0;i<36;i++) tx.put(record(136335, i), row(i));
      tx.put(record(165658), row(1));
      tx.put(record(29029), row(2));
    });
    const outer = splitRange(db, root, { review: split, pathFor, cut: { at: b, leftRecords: 1, rightRecords: 2 } });
    const inner = splitRange(host(outer.right), outer.right, {
      review: split, pathFor, cut: { at: c, leftRecords: 1, rightRecords: 1 },
    });
    const active = replayWriters(root, [inner, outer]);
    openWriter(host(inner.left), inner.left).transaction(tx => tx.put(record(165658), row(99)));
    const loads = active.leaves.map(w => ({
      ...inspectWriter(host(w), w, review), snapshot: "active", units: 1, agreement: "same",
    }));
    expect(loads.map(w => w.records)).toEqual([1,1,1]);
    expect(loads.map(w => w.rows)).toEqual([36,1,1]);
    const plan = active.planJoins({
      loads, snapshot: "active", maxCopiedBytes: 100_000, maxRows: 100, maxBytes: 65_536,
      maxSharedRows: 5, targetWriters: 1, maxUnits: 3,
    });
    expect(plan.after).toBe(1);
    expect(plan.recordCopies).toBe(5);
    expect(plan.copiedRows).toBe(40);
    const pair = active.pairs[0]!;
    const first = joinWriters(host(pair.left), pair, options);
    expect(first.counts).toEqual(plan.steps[0]!.counts);
    expect(first.counts.target).toBe(2);
    const half = replayWriters(root, [inner, first, outer]);
    expect(half.locate(a)).toEqual(outer.left);
    expect(half.locate(c)).toEqual(first.target);
    const right = openWriter(host(first.target), first.target);
    expect(() => right.transaction(tx => tx.get(record(136335)))).toThrow(/another physical/);
    const finish = joinWriters(host(outer.left), half.pairs[0]!, options);
    expect(finish.counts.target).toBe(38);
    expect(finish.counts).toEqual(plan.steps[1]!.counts);
    expect(inspectWriter(host(finish.target), finish.target, review).records).toBe(3);
    const recovered = openWriter(host(finish.target), finish.target);
    recovered.transaction(tx => {
      for (let i=0; i<36; i++) expect(tx.get(record(136335, i))).toBe(row(i));
      expect(tx.get(record(165658))).toBe(row(99));
      expect(tx.get(record(29029))).toBe(row(2));
    });
    expect(() => right.transaction(() => {})).toThrow(OwnerUnavailable);
  });

  it("checks the exact estimate under lock, including a change after review and stale recovery", () => {
    const { root, grow, options, host, pathFor } = setup();
    const { pair, left, right, change } = grow();
    const index = replayWriters(root, [change]);
    const price = () => {
      const loads = index.leaves.map(w => ({
        ...inspectWriter(host(w), w, review), snapshot: "price", agreement: "checked", units: 1,
      }));
      return index.planJoins({
        snapshot: "price", loads, maxCopiedBytes: 5000, maxBytes: 10000,
        maxRows: 32, maxSharedRows: 0, maxUnits: 2, targetWriters: 1,
      }).steps[0]!.counts;
    };
    const before = price();
    expect(before.target).toBe(0);
    const writer = index.locate(point(9));
    const store = openWriter(host(writer), writer);
    let edited = false;
    expect(() => joinWriters(left, pair, {
      review, expectedCounts: before, pathFor(w) {
        if (!edited) {
          store.transaction(tx => tx.put(record(9), row(9)));
          edited = true;
        }
        return pathFor(w);
      },
    })).toThrow(/expected counts/);
    expect(writerChange(left, pair.left)).toBeNull();
    expect(writerChange(right, pair.right)).toBeNull();
    expect(store.transaction(tx => tx.get(record(9)))).toBe(row(9));
    const after = price();
    expect(after.target).toBe(1);
    const result = joinWriters(left, pair, { ...options, expectedCounts: after });
    expect(result.counts).toEqual(after);
    expect(joinWriters(left, pair, { ...options, expectedCounts: after })).toEqual(result);
    expect(() => joinWriters(left, pair, { ...options, expectedCounts: before })).toThrow(/expected counts/);
    expect(writerChange(right, pair.right)).toEqual(result);
  });

  it("bounds a read-only inspection, measures Unicode schedules and refuses retired bindings", () => {
    const { cached, db, root, grow } = setup();
    cached.transaction(tx => {
      tx.put(revoked, "revoked");
      tx.put(erased, removal, schedule);
      tx.put(record(9), row(4));
    });
    const raw = image(db);
    const amount = bytes(db);
    const shared = Buffer.byteLength(revoked + "revoked" + erased + removal + schedule.queue);
    db.exec("PRAGMA query_only=ON");
    const limits = { maxRows: 3, maxBytes: amount };
    const inspect = (override: Partial<typeof limits>) => inspectWriter(db, root, { ...limits, ...override });
    expect(inspect({})).toEqual({ ownerId: root.ownerId, rows: 3, bytes: amount, sharedRows: 2, sharedBytes: shared, records: 1 });
    expect(Object.isFrozen(inspect({}))).toBe(true);
    for (const missing of [{ maxRows: 2 }, { maxBytes: amount - 1 }, { maxRows: -1 }, { maxBytes: Infinity }]) {
      expect(() => inspect(missing)).toThrow(/limit/i);
    }
    expect(image(db)).toEqual(raw);
    db.exec("PRAGMA query_only=OFF");
    grow();
    expect(() => inspect({})).toThrow(OwnerUnavailable);
  });

  it("holds on divergent revocation, scheduling, deleted authority or a different key at equal size", () => {
    const { cached, grow, options, host } = setup();
    cached.transaction(tx => {
      tx.put(revoked, "revoked");
      tx.put(erased, removal, schedule);
    });
    const { pair, left, right } = grow();
    const both = [openWriter(left, pair.left), openWriter(right, pair.right)] as const;
    const blocked = () => {
      const original = [image(left), image(right)];
      expect(() => joinWriters(left, pair, options)).toThrow(/disagree/);
      expect([image(left), image(right)]).toEqual(original);
      expect(writerChange(left, pair.left)).toBeNull();
      expect(writerChange(right, pair.right)).toBeNull();
    };
    both[1].transaction(tx => tx.put(revoked, "active!"));
    blocked();
    both[1].transaction(tx => { tx.put(revoked, "revoked"); tx.put(erased, removal); });
    blocked();
    both[1].transaction(tx => { tx.put(erased, removal, schedule); tx.delete(revoked); });
    blocked();
    const key = storeKey("retired", "demo", "key-1");
    both[1].transaction(tx => tx.put(key, "retired"));
    blocked();
    both[0].transaction(tx => tx.delete(revoked));
    blocked();
    // Only a verified reconciliation may restore agreement. Both deny here.
    for (const handle of both) handle.transaction(tx => {
      tx.put(key, "retired");
      tx.put(revoked, "revoked");
    });
    const change = joinWriters(left, pair, options);
    expect(change.counts).toMatchObject({ left: 3, right: 3, target: 3, shared: 3 });
    const restored = openWriter(host(change.target), change.target);
    expect(restored.transaction(tx => tx.get(revoked))).toBe("revoked");
  });

  it("prices both sources in UTF-8 bytes before discarding one shared copy", () => {
    const { cached, grow, options } = setup();
    cached.transaction(tx => {
      for (let i = 1; i <= 5; i++) tx.put(record(i), row(i));
      tx.put(erased, removal, schedule);
    });
    const { pair, left, right } = grow();
    const cap = { ...review, maxBytes: bytes(left) + bytes(right), maxRows: 7, maxSharedRows: 1 };
    const before = [image(left), image(right)];
    for (const tooSmall of [{ maxRows: 6 }, { maxBytes: cap.maxBytes - 1 }, { maxSharedRows: 0 }]) {
      expect(() => joinWriters(left, pair, { ...options, review: { ...cap, ...tooSmall } })).toThrow(/limit/);
      expect([image(left), image(right)]).toEqual(before);
    }
    const exact = joinWriters(left, pair, { ...options, review: cap });
    expect(exact.counts.sourceBytes).toBe(cap.maxBytes);
    expect(exact.counts.target).toBe(6);
  });

  it("refuses an outstanding delivery claim and duplicate event id, preserving the pending and dead queues", () => {
    const { cached, grow, options, host } = setup();
    const id = "event-0001", secondId = "event-0002";
    const leftSubject = Array.from({length: 50}, (_, i) => point(i)).find(p => p.home < 2 ** 23)!.subject;
    const rightSubject = Array.from({length: 50}, (_, i) => point(i)).find(p => p.home >= 2 ** 23)!.subject;
    const k = storeKey("event", "demo", org, id), k2 = storeKey("event", "demo", org, secondId);
    const at = 500, pending = { queue: storeKey("pending", "demo"), at };
    const dead = { queue: storeKey("dead", "demo", org), at };
    const entry = (subject: string, key: string, claimId?: string) => JSON.stringify({
      grant: { installationId: "installed", revision: 4 },
      delivery: key === id ? { status: "pending", attempts: 1, nextAttemptAt: at, claimId }
        : { status: "dead", attempts: 3, nextAttemptAt: at, deadAt: at, lastError: "rejected" },
      event: createEvent({ id: key, subject, orgid: org, source: "adm://demo", type: "com.admetos.demo.profile.changed",
        actortype: "system", actorid: "demo", idempotencykey: "sdk." + key, data: { version: 1 } }),
    });
    const original = entry(leftSubject, id);
    cached.transaction(tx => tx.put(k, original, pending));
    const { pair, left, right } = grow();
    const l = openWriter(left, pair.left), r = openWriter(right, pair.right);
    l.transaction(tx => tx.put(k, entry(leftSubject, id, "busy"), pending));
    expect(() => joinWriters(left, pair, options)).toThrow(/Drain/);
    l.transaction(tx => tx.put(k, original, pending));
    r.transaction(tx => tx.put(k, entry(rightSubject, id), pending));
    expect(() => joinWriters(left, pair, options)).toThrow();
    expect(l.transaction(tx => tx.get(k))).toBe(original);
    r.transaction(tx => { tx.delete(k); tx.put(k2, entry(rightSubject, secondId), dead); });
    const fact = joinWriters(left, pair, options);
    const merged = openWriter(host(fact.target), fact.target);
    merged.transaction(tx => {
      expect(tx.due(pending.queue, at, 2)).toEqual([{ key: k, at }]);
      expect(tx.due(dead.queue, at, 2)).toEqual([{ key: k2, at }]);
      expect(tx.get(k)).toBe(original);
    });
  });

  it("checks the actual parent, file modes and distinct paths, and refuses unexpected or damaged data", () => {
    const { grow, options, dir, pathFor, connect } = setup();
    const { pair, left, right } = grow();
    const attempt = () => joinWriters(left, pair, options);
    const fake: WriterPair = { ...pair, parent: { ...pair.parent, appId: "other" },
      left: { ...pair.left, appId: "other" }, right: { ...pair.right, appId: "other" } };
    expect(() => joinWriters(left, fake, options)).toThrow(OwnerUnavailable);
    const wrong = connect(join(dir, "wrong.db"));
    initializeOwner(wrong, "demo");
    expect(() => joinWriters(left, pair, {
      review, pathFor: w => w.ownerId === pair.parent.ownerId ? join(dir, "wrong.db") : pathFor(w),
    })).toThrow(OwnerUnavailable);
    expect(() => joinWriters(left, pair, { review, pathFor: () => "relative.db" })).toThrow(/absolute/);
    expect(() => joinWriters(left, pair, { review, pathFor: () => pathFor(pair.right) })).toThrow(/distinct/);
    left.exec("PRAGMA synchronous=NORMAL");
    expect(attempt).toThrow(/FULL/);
    left.exec("PRAGMA synchronous=FULL");
    right.exec("PRAGMA journal_mode=WAL");
    expect(attempt).toThrow(/DELETE/);
    right.exec("PRAGMA journal_mode=DELETE");
    right.exec("CREATE TABLE unrelated(counter INTEGER)");
    expect(attempt).toThrow(/schema/);
    right.exec("DROP TABLE unrelated");
    const stray = storeKey("future", "demo");
    for (const [k, v] of [[stray, "'x'"], [revoked, "CAST(x'410042' AS TEXT)"],
        [revoked, "CAST(x'FF' AS TEXT)"], [revoked, "x'41'"], [revoked, "CAST(zeroblob(262145) AS TEXT)"]] as const) {
      right.prepare("INSERT INTO admetos_sdk_v1(k,v) VALUES (?, " + v + ")").run(k);
      expect(attempt).toThrow();
      expect(writerChange(right, pair.right)).toBeNull();
      right.prepare("DELETE FROM admetos_sdk_v1 WHERE k=?").run(k);
    }
    expect(attempt().counts.target).toBe(0);
  });


  for (const [stage, committed] of [
    ["retire first", false], ["retire second", false], ["before commit", false], ["after commit", true],
  ] as const) it("recovers against the original files after " + stage, () => {
    const { cached, grow, options, host, pathFor } = setup();
    cached.transaction(tx => {
      tx.put(revoked, "revoked");
      for (let i = 0; i < 11; i++) tx.put(record(i), row(i));
    });
    const { pair, left, right } = grow();
    const before = [image(left), image(right)];
    const interrupted: SQLiteConnection = {
      prepare: sql => left.prepare(sql),
      exec: sql => {
        if (sql === "COMMIT" && stage === "before commit") throw new Error("interrupted");
        const result = left.exec(sql);
        if ((stage === "retire first" && sql.startsWith("DELETE FROM main.")) ||
            (stage === "retire second" && sql.startsWith("DELETE FROM adm_right.")) ||
            (stage === "after commit" && sql === "COMMIT")) throw new Error("interrupted");
        return result;
      },
    };
    const targets: WriterBinding[] = [];
    expect(() => joinWriters(interrupted, pair, {
      review, pathFor(w) {
        if (w.ownerId !== pair.parent.ownerId && w.ownerId !== pair.right.ownerId) targets.push(w);
        return pathFor(w);
      },
    })).toThrow(/interrupted/);
    expect(targets).toHaveLength(1);
    const witness = writerChange(host(pair.left), pair.left);
    expect(writerChange(host(pair.right), pair.right)).toEqual(witness);
    if (committed) {
      expect(witness).toMatchObject({ joinVersion: 1, pair, target: targets[0] });
      expect(image(host(targets[0]!))).toHaveLength(12);
    } else {
      expect(witness).toBeNull();
      expect([image(left), image(right)]).toEqual(before);
      expect(() => openWriter(host(targets[0]!), targets[0]!)).toThrow();
    }
    const recovered = joinWriters(host(pair.left), pair, options);
    expect(recovered.target.ownerId === targets[0]!.ownerId).toBe(committed);
    expect(writerChange(right, pair.right)).toEqual(recovered);
    expect(joinWriters(left, pair, options)).toEqual(recovered);
    expect(() => joinWriters(left, pair, { ...options, review: { ...review, reference: "other" } }))
      .toThrow(OwnerUnavailable);
    expect(image(host(recovered.target))).toHaveLength(12);
  });

  it("only recovers when both original files tell the same story", () => {
    const { grow, options } = setup();
    const { pair, left, right } = grow();
    const result = joinWriters(left, pair, options);
    const headerRow = right.prepare("SELECT v FROM admetos_sdk_v1 WHERE k=?").all(header)[0] as { v: string };
    const other = headerRow.v.replace('"reference":"quiet"', '"reference":"wrong"');
    expect(other).not.toBe(headerRow.v);
    right.prepare("UPDATE admetos_sdk_v1 SET v=? WHERE k=?").run(other, header);
    expect(writerChange(left, pair.left)).toEqual(result);
    expect(writerChange(right, pair.right)).not.toEqual(result);
    expect(() => joinWriters(left, pair, options)).toThrow(OwnerUnavailable);
  });

  it("gives one maintenance operation the first decision in a race to commit", () => {
    const { grow, host, pathFor, options } = setup();
    const { pair, left, right } = grow();
    let won = false;
    expect(() => joinWriters(left, pair, { review, pathFor(w) {
      if (!won) {
        won = true;
        joinWriters(host(pair.left), pair, options);
      }
      return pathFor(w);
    } })).toThrow(OwnerUnavailable);
    const first = writerChange(left, pair.left);
    expect(first).not.toBeNull();
    expect(writerChange(right, pair.right)).toEqual(first);
    expect(joinWriters(left, pair, options)).toEqual(first);
  });

});
