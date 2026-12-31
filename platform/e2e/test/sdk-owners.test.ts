import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import BetterSQLite from "better-sqlite3";
import { describe, expect, it, onTestFinished } from "vitest";
import { address } from "@admetos/sdk/geometry";
import { initializeOwner, openOwner, ownerDecision, ownerIndex, splitOwner, OwnerUnavailable, type OwnerBinding } from "@admetos/sdk/owners";
import { storeKey, type SQLiteConnection } from "@admetos/sdk/storage";

const org = "org_example1";
const key = (i: number) => storeKey("record", org, subject(i), "installation");
const subject = (i: number) => "urn:admetos:demo:profile:" + i;
const value = (i: number) => JSON.stringify({ schemaVersion: 1, version: 1, value: { id: i } });
const review = { reference: "maintenance-1", maxRows: 20, maxSharedRows: 0 };

interface DB extends SQLiteConnection { close(): void }
const drivers: Record<string, (path: string) => DB> = {
  builtin: (p) => new DatabaseSync(p),
  native: (p) => new BetterSQLite(p),
};

for (const [driver, open] of Object.entries(drivers)) describe("physical owner · " + driver, () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), "admetos-owner-"));
    const live = new Set<DB>();
    const connect = (name: string) => {
      const connection = open(name);
      live.add(connection);
      return connection;
    };
    onTestFinished(() => {
      for (const handle of live) handle.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const source = join(dir, "root.db");
    const db = connect(source);
    const root = initializeOwner(db, "demo");
    const pathFor = (child: OwnerBinding) => join(dir, child.ownerId + ".db");
    const host = (b: OwnerBinding) => connect(b.prefix ? pathFor(b) : source);
    return { db, root, pathFor, host, connect, source, dir };
  }

  it("commits the owner header and every row together, recovers a lost result and fences cached handles", () => {
    const { db, root, host, pathFor } = setup();
    const cached = openOwner(host(root), root);
    const subjects = [0, 1, 2, 3, 4, 3642, 6899];
    cached.transaction((tx) => {
      for (const n of subjects) tx.put(key(n), value(n));
    });
    expect(ownerDecision(db, root)).toBeNull();
    const change = splitOwner(db, root, { review, pathFor });
    expect(change.counts.parent).toBe(subjects.length);
    expect(change.counts.left + change.counts.right).toBe(subjects.length);
    expect(ownerDecision(host(root), root)).toEqual(change);
    expect(splitOwner(host(root), root, { review, pathFor() { throw new Error("Cannot create new targets"); } })).toEqual(change);
    expect(() => splitOwner(db, root, { pathFor, review: { ...review, maxRows: 25 } })).toThrow(/another review/);
    expect(() => openOwner(db, root)).toThrow(OwnerUnavailable);
    let ran = false;
    expect(() => cached.transaction(() => { ran = true; })).toThrow(OwnerUnavailable);
    expect(ran).toBe(false);
    const index = ownerIndex(root, [change]);
    const children = index.leaves.map((b) => openOwner(host(b), b));
    for (const i of subjects) {
      const point = address(org, subject(i));
      const leaf = index.locate(point);
      const slot = point.home >>> 23;
      expect(leaf.prefix).toBe(String(slot));
      expect(children[slot]!.transaction((tx) => tx.get(key(i)))).toBe(value(i));
      expect(() => children[1-slot]!.transaction((tx) => tx.get(key(i)))).toThrow(/another physical owner/);
      expect(() => children[1-slot]!.transaction((tx) => tx.put(key(i), value(i)))).toThrow(/another physical owner/);
    }
    expect(() => openOwner(host(change.left), change.right)).toThrow(OwnerUnavailable);
    expect(() => ownerIndex(root, [change, change])).toThrow(/history/);
    expect(() => index.locate({ ...address(org, subject(1)), home: 0 })).toThrow(/home/);
    expect(() => index.locate(address(org, "urn:admetos:other:profile:0"))).toThrow(/application/);
  });
  it("rejects WAL, weak sync, memory files, aliases and occupied targets without replacing the source", () => {
    const { db, root, connect, dir, pathFor } = setup();
    const original = openOwner(db, root);
    original.transaction((tx) => tx.put(key(1), value(1)));
    expect(() => initializeOwner(db, "demo")).toThrow(/empty/);
    expect(() => initializeOwner(connect(":memory:"), "demo")).toThrow(/on-disk/);
    expect(() => splitOwner(db, root, { review, pathFor: () => join(dir, "both.db") })).toThrow(/distinct/);
    expect(() => splitOwner(db, root, { review, pathFor: (b) => b.prefix + ".db" })).toThrow(/absolute/);
    db.exec("PRAGMA journal_mode=WAL");
    expect(() => splitOwner(db, root, { review, pathFor })).toThrow(/DELETE journals/);
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=NORMAL");
    expect(() => splitOwner(db, root, { review, pathFor })).toThrow(/FULL/);
    db.exec("PRAGMA synchronous=FULL");
    const path = join(dir, "already.db");
    const target = connect(path);
    target.exec("CREATE TABLE occupied (v TEXT); INSERT INTO occupied VALUES ('keep')");
    expect(() => splitOwner(db, root, { review, pathFor: (b) => b.prefix === "1" ? path : pathFor(b) })).toThrow(/fresh/);
    expect(target.prepare("SELECT * FROM occupied").all()).toEqual([{ v: "keep" }]);
    expect(ownerDecision(db, root)).toBeNull();
    expect(original.transaction((tx) => tx.get(key(1)))).toBe(value(1));
  });

  it("keeps unrelated state out, checks schema drift, review limits and row schedules, and rolls back a late failure", () => {
    const { db, root, pathFor } = setup();
    const original = openOwner(db, root);
    original.transaction((tx) => tx.put(key(2), value(2)));
    for (const name of ["app/custom", storeKey("physical-owner"), storeKey("inbox", "demo", org, "item")]) {
      expect(() => original.transaction((tx) => tx.put(name, "bad"))).toThrow();
    }
    expect(() => splitOwner(db, root, { pathFor, review: { ...review, maxRows: 0 } })).toThrow(/limit/);
    const foreign = storeKey("future", "demo");
    db.prepare("INSERT INTO admetos_sdk_v1(k,v) VALUES (?,?)").run(foreign, "unknown");
    expect(() => splitOwner(db, root, { pathFor, review })).toThrow(/Unsupported/);
    db.prepare("DELETE FROM admetos_sdk_v1 WHERE k=?").run(foreign);
    db.prepare("UPDATE admetos_sdk_v1 SET queue='wrong',at=1 WHERE k=?").run(key(2));
    expect(() => splitOwner(db, root, { pathFor, review })).toThrow(/schedule/);
    db.prepare("UPDATE admetos_sdk_v1 SET queue=NULL,at=NULL WHERE k=?").run(key(2));
    db.exec("DROP INDEX admetos_sdk_due_v1");
    expect(() => splitOwner(db, root, { pathFor, review })).toThrow(/schema/);
    db.exec("CREATE INDEX admetos_sdk_due_v1 ON admetos_sdk_v1(queue, at, k) WHERE queue IS NOT NULL");
    const injected: SQLiteConnection = {
      prepare: (sql) => db.prepare(sql),
      exec: (sql) => {
        const result = db.exec(sql);
        if (sql.startsWith("DELETE FROM main.")) throw new Error("interrupted inside transaction");
        return result;
      },
    };
    expect(() => splitOwner(injected, root, { pathFor, review })).toThrow(/interrupted/);
    expect(original.transaction((tx) => tx.get(key(2)))).toBe(value(2));
    expect(ownerDecision(db, root)).toBeNull();
    expect(splitOwner(db, root, { review, pathFor }).counts.parent).toBe(1);
  });

  it("checks bounded raw bytes before a split and leaves corrupt fields untouched", () => {
    const { db, root, pathFor } = setup();
    const original = openOwner(db, root);
    original.transaction(tx => tx.put(key(9), value(9)));
    for (const expression of [
      "CAST(? AS BLOB)", "CAST(? || char(0) || 'redundant' AS TEXT)",
      "CAST(? || x'FF' AS TEXT)", "? || printf('%262145s','')",
    ]) {
      db.prepare("UPDATE admetos_sdk_v1 SET v=" + expression + " WHERE k=?").run(value(9), key(9));
      const raw = () => db.prepare("SELECT typeof(v),hex(v) FROM admetos_sdk_v1 WHERE k=?").all(key(9));
      const before = raw();
      expect(() => splitOwner(db, root, { pathFor, review })).toThrow();
      expect(raw()).toEqual(before);
      expect(ownerDecision(db, root)).toBeNull();
    }
    db.prepare("UPDATE admetos_sdk_v1 SET v=? WHERE k=?").run(value(9), key(9));
    expect(splitOwner(db, root, { pathFor, review }).counts.parent).toBe(1);
  });

  it("handles a lost COMMIT reply, permits one competing decision and validates the entire chain", () => {
    const { db, root, pathFor, host } = setup();
    const interrupted: SQLiteConnection = {
      prepare: (sql) => db.prepare(sql),
      exec: (sql) => {
        const result = db.exec(sql);
        if (sql === "COMMIT") throw new Error("lost result");
        return result;
      },
    };
    expect(() => splitOwner(interrupted, root, { pathFor, review })).toThrow(/lost result/);
    const change = ownerDecision(host(root), root)!;
    expect(change.review).toEqual(review);
    expect(splitOwner(db, root, { pathFor, review })).toEqual(change);
    const rival = { ...review, reference: "review-2" };
    const left = host(change.left);
    let won = false;
    expect(() => splitOwner(left, change.left, {
      review: rival,
      pathFor(b) {
        if (!won) {
          splitOwner(host(change.left), change.left, { pathFor, review });
          won = true;
        }
        return pathFor(b);
      },
    })).toThrow(/another review/);
    expect(won).toBe(true);
    const next = ownerDecision(left, change.left)!;
    expect(next.review).toEqual(review);
    expect(ownerIndex(root, [next, change]).leaves.map((c) => c.prefix)).toEqual(["00", "01", "1"]);
    expect(() => ownerIndex(root, [next])).toThrow(/history/);
    expect(() => ownerIndex(root, [change, { ...next, left: { ...next.left, ownerId: change.right.ownerId } }])).toThrow(/history/);
    expect(() => ownerIndex(root, [{ ...change, right: change.left }])).toThrow(/children/);
    expect(() => ownerIndex(root, [{ ...change, counts: { ...change.counts, parent: 1 } }])).toThrow(/counts/);
  });
});
