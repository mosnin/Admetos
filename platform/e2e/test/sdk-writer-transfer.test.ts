import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import BetterSQLite from "better-sqlite3";
import { describe, expect, it, onTestFinished } from "vitest";
import { createEvent } from "@admetos/sdk/events";
import { address } from "@admetos/sdk/geometry";
import {
  initializeOwner, inspectWriter, joinWriters, openWriter, OwnerUnavailable, recoverWriters, splitOwner,
  writerChange, writerDecision, type WriterBinding, type RangeCut,
} from "@admetos/sdk/owners";
import { storeKey, type SQLiteConnection } from "@admetos/sdk/storage";
import {
  activateTransfer, cancelTransfer, commitTransfer, copyTransfer, inspectTransfer, planTransfer,
  receiveTransfer, reserveTransferTarget, stopTransfer, type TransferExchange, type TransferRequest,
  type StoppedTransfer, type TransferPlan,
} from "@admetos/sdk/writer-transfer";

interface DB extends SQLiteConnection { close(): void }
const drivers: Record<string, (path: string) => DB> = {
  builtin: p => new DatabaseSync(p),
  native: p => new BetterSQLite(p),
};
const org = "org_example1";
const point = (id: number) => address(org, "urn:admetos:demo:profile:" + id);
const record = (id: number, era = 0) => storeKey("record", org, point(id).subject, "installation-" + era);
const row = (i: number) => JSON.stringify({ schemaVersion: 1, version: 1 + i, value: i ? { i, text: "西 · 🏔️" } : null });
const agent = (i: string) => storeKey("agent", "demo", org, "agt_" + i);
const erased = storeKey("member", "demo", org, "usr_12345678");
const removal = JSON.stringify({ installationId: "i", role: null, teams: [], erased: true, validFrom: 1 });
const schedule = { queue: storeKey("person-erasure", "demo"), at: 0 };
const header = storeKey("physical-owner");
const review = { reference: "grow", maxRows: 2000, maxSharedRows: 500 };
const maxBytes = 16 * 1024 * 1024;
const many = { maxPages: 100 };
const sides = ["left", "right"] as const;
const [a,b,c] = [136335,165658,29029] as const;

function image(db: DB) {
  return db.prepare("SELECT k,v,queue,at FROM admetos_sdk_v1 WHERE k<>? ORDER BY k").all(header) as
    { k: string; v: string; queue: string | null; at: number | null }[];
}
const wire = <T>(message: T): T => JSON.parse(JSON.stringify(message));

for (const [driver, open] of Object.entries(drivers)) describe("independent writer files · " + driver, () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), "admetos-transfer-"));
    const live = new Set<DB>();
    const paths = new Map<string,string>();
    function connect(path: string) {
      const db = open(path);
      db.exec("PRAGMA synchronous=FULL");
      live.add(db);
      return db;
    }
    onTestFinished(() => {
      for (const handle of live) handle.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const main = join(dir, "first.db");
    const db = connect(main);
    const root = initializeOwner(db, "demo");
    paths.set(root.ownerId, main);
    const pathFor = (w: WriterBinding) => paths.get(w.ownerId) ?? join(dir, w.ownerId + ".db");
    const host = (w: WriterBinding) => connect(pathFor(w));
    const cached = openWriter(host(root), root);
    function split(parent: WriterBinding = root, cut?: RangeCut) {
      const files = new Map<string,DB>();
      const reserve = () => {
        const path = join(dir, crypto.randomUUID() + ".db");
        const target = connect(path);
        const slot = reserveTransferTarget(target);
        expect(reserveTransferTarget(target)).toBe(slot);
        files.set(slot, target);
        paths.set(slot, path);
        return slot;
      };
      const left = reserve(), right = reserve();
      const source = host(parent);
      const plan = planTransfer(parent, { left, right, review, maxBytes, ...(cut ? { cut } : {}) });
      const target = (slot: string) => files.get(slot)!;
      const exchange = (session: TransferPlan | StoppedTransfer): TransferExchange => async (slot, request) => {
        expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThanOrEqual(2 ** 21);
        return wire(receiveTransfer(target(slot), slot, wire(session), wire(request)));
      };
      const authority = async (w: WriterBinding) => wire(inspectTransfer(source, w));
      async function copy(session: TransferPlan | StoppedTransfer, rowsPerPage = 32) {
        const results = await Promise.all(sides.map(side =>
          copyTransfer(source, session, side, exchange(session), { ...many, rowsPerPage })));
        for (const report of results) expect(report.complete).toBe(true);
        return results;
      }
      async function finish(stop: StoppedTransfer) {
        const change = await commitTransfer(source, stop, exchange(stop));
        for (const slot of [left, right]) await activateTransfer(target(slot), slot, stop, authority);
        return change;
      }
      return { source, plan, left, right, exchange, target, authority, copy, finish };
    }
    const rebuild = () => recoverWriters(root, { maxFiles: 20, read: w => writerChange(host(w), w) });
    return { dir, db, root, cached, connect, pathFor, host, split, rebuild };
  }

  it("moves shared rows and schedules, keeps the previous history format and can later join locally", async () => {
    const { db, root, cached, split, host, pathFor, rebuild } = setup();
    cached.transaction(tx => {
      for (let n = 0; n < 73; n++) tx.put(record(n), row(n));
      tx.put(agent("1"), "revoked");
      tx.put(erased, removal, schedule);
    });
    const before = image(db);
    const { plan, target, copy, exchange, authority } = split();
    const frozen = stopTransfer(db, plan);
    expect(frozen.counts).toMatchObject({ parent: 75, shared: 2 });
    expect(frozen.bytes).toBe(inspectBytes(before));
    expect(inspectTransfer(db, root)).toEqual({ state: "stopped", transfer: frozen });
    expect(stopTransfer(host(root), plan)).toEqual(frozen);
    expect(() => writerChange(db, root)).toThrow(OwnerUnavailable);
    expect(() => cached.transaction(tx => tx.get(record(0)))).toThrow(OwnerUnavailable);
    expect(() => splitOwner(db, root, { review, pathFor })).toThrow(OwnerUnavailable);
    expect(() => rebuild()).toThrow(OwnerUnavailable);
    const send = exchange(frozen);
    const result = await copy(frozen, 7);
    expect(result.reduce((n, r) => n + r.sentRows, 0)).toBe(77);
    for (const slot of [plan.left, plan.right]) {
      await expect(activateTransfer(target(slot), slot, frozen, authority)).rejects.toThrow(OwnerUnavailable);
    }
    const change = await commitTransfer(db, frozen, send);
    expect(change.splitVersion).toBe(1);
    expect(writerDecision(db, root)).toEqual(change);
    expect(inspectTransfer(db, root)).toEqual({ state: "committed", transfer: frozen, decision: change });
    expect(() => cancelTransfer(db, frozen)).toThrow(OwnerUnavailable);
    expect(() => cached.transaction(() => {})).toThrow(OwnerUnavailable);
    expect(() => rebuild()).toThrow(OwnerUnavailable);
    for (const side of sides) {
      const file = target(plan[side]);
      expect(() => openWriter(file, change[side])).toThrow(OwnerUnavailable);
      const leaf = await activateTransfer(file, plan[side], frozen, authority);
      expect(leaf).toEqual(change[side]);
      expect(openWriter(file, leaf).transaction(tx => tx.due(schedule.queue, 0, 10))).toEqual([{ key: erased, at: 0 }]);
      expect(inspectWriter(file, leaf, { maxRows: 100, maxBytes }).bytes).toBe(frozen[side].bytes);
    }
    const history = rebuild();
    expect(history.leaves).toEqual([change.left, change.right]);
    for (let n = 0; n < 73; n++) {
      const leaf = history.locate(point(n));
      const file = target(leaf.ownerId);
      expect(openWriter(file, leaf).transaction(tx => tx.get(record(n)))).toBe(row(n));
    }
    const decision = joinWriters(target(plan.left), history.pairs[0]!, { pathFor, review: { ...review, maxBytes } });
    expect(image(host(decision.target))).toEqual(before);
    expect(rebuild().leaves).toEqual([decision.target]);
    await expect(activateTransfer(target(plan.left), plan.left, frozen, authority)).rejects.toThrow();
    expect(writerChange(db, root)).toEqual(change);
  });

  // This case deliberately copies one row per page with synchronous=FULL,
  // then transfers a second time. Disk flushes can outlast the unit-test timeout.
  it("separates three exact addresses sharing one home over two independent splits", { timeout: 30_000 }, async () => {
    const { db, cached, split, rebuild, root, host } = setup();
    expect([a,b,c].map(id => point(id).home)).toEqual([8010548,8010548,8010548]);
    cached.transaction(tx => {
      for (let era = 0; era < 36; era++) tx.put(record(a, era), row(era));
      tx.put(record(b), row(1));
      tx.put(record(c), row(2));
    });
    const first = split(root, { at: point(b), leftRecords: 1, rightRecords: 2 });
    expect(() => stopTransfer(db, { ...first.plan, cut: { ...first.plan.cut!, leftRecords: 2 } })).toThrow(/range/);
    const one = stopTransfer(db, first.plan);
    await first.copy(one, 1);
    const before = await first.finish(one);
    expect(before.splitVersion).toBe(2);
    expect(before.counts).toEqual({ parent: 38, left: 36, right: 2, shared: 0 });
    const next = split(before.right, { at: point(c), leftRecords: 1, rightRecords: 1 });
    const two = stopTransfer(next.source, next.plan);
    await next.copy(two);
    const after = await next.finish(two);
    const history = rebuild();
    expect(history.leaves).toEqual([before.left, after.left, after.right]);
    expect([a,b,c].map(n => history.locate(point(n)))).toEqual(history.leaves);
    expect(history.leaves.every(w => w.ownerVersion === 2 && w.anchorId === root.ownerId)).toBe(true);
    const left = openWriter(host(before.left), before.left);
    expect(left.transaction(tx => tx.get(record(a,35)))).toBe(row(35));
    expect(() => left.transaction(tx => tx.get(record(b)))).toThrow(/another physical/);
  });

  it("cancels while two promises are in flight and refuses all work from the old stop", async () => {
    const { db, root, cached, split } = setup();
    cached.transaction(tx => tx.put(record(a), row(1)));
    const first = split();
    const one = stopTransfer(db, first.plan);
    await first.copy(one);
    const send = first.exchange(one);
    let ready = 0;
    const attempt = commitTransfer(db, one, async (slot, request) => {
      const result = await send(slot, request);
      if (++ready === 2) cancelTransfer(db, one);
      return result;
    });
    await expect(attempt).rejects.toThrow(OwnerUnavailable);
    expect(inspectTransfer(db, root)).toEqual({ state: "active", binding: root });
    cached.transaction(tx => tx.put(record(a), row(2)));
    const again = stopTransfer(db, first.plan);
    expect(again.attempt).not.toBe(one.attempt);
    expect(() => cancelTransfer(db, one)).toThrow(OwnerUnavailable);
    await expect(commitTransfer(db, one, send)).rejects.toThrow(OwnerUnavailable);
    await expect(first.copy(again)).rejects.toThrow(OwnerUnavailable);
    cancelTransfer(db, again);
    const second = split();
    const two = stopTransfer(db, second.plan);
    await second.copy(two);
    const decision = await second.finish(two);
    await expect(activateTransfer(first.target(first.left), first.left, one, first.authority)).rejects.toThrow(OwnerUnavailable);
    expect(openWriter(second.target(second.left), decision.left).transaction(tx => tx.get(record(a)))).toBe(row(2));
  });

  it("resumes a committed page from the destination, rejects delayed replacements and repeats a lost seal", async () => {
    const { db, root, cached, split, host } = setup();
    const { plan, exchange, target, authority } = split();
    cached.transaction(tx => {
      for (let n = 0; n < 15; n++) tx.put(record(n), row(n));
    });
    const stop = stopTransfer(db, plan);
    const deliver = exchange(stop);
    const saved: TransferRequest[] = [];
    const drop: TransferExchange = async (slot, packet) => {
      const reply = await deliver(slot, packet);
      if (packet.kind === "replace") {
        saved.push(wire(packet));
        throw new Error("lost reply");
      }
      return reply;
    };
    await expect(copyTransfer(db, stop, "left", drop, { maxPages: 1, rowsPerPage: 4 })).rejects.toThrow("lost reply");
    const first = saved[0]!;
    const left = target(plan.left);
    expect(() => receiveTransfer(left, plan.left, stop, first)).toThrow(/window/);
    expect(() => receiveTransfer(left, plan.right, stop, first)).toThrow(OwnerUnavailable);
    await expect(commitTransfer(host(root), stop, deliver)).rejects.toThrow();
    const progress = await copyTransfer(host(root), stop, "left", deliver, { maxPages: 1, rowsPerPage: 2 });
    expect(progress).toMatchObject({ complete: false, scanned: 6, pages: 1 });
    expect((await copyTransfer(db, stop, "left", deliver, many)).complete).toBe(true);
    await expect(commitTransfer(db, stop, deliver)).rejects.toThrow();
    await expect(activateTransfer(left, plan.left, stop, authority)).rejects.toThrow(OwnerUnavailable);
    // The left is sealed. It remains inert while the right is unavailable.
    const again = await copyTransfer(db, stop, "left", deliver, many);
    expect(again).toMatchObject({ complete: true, scanned: 15, pages: 0 });
    await copyTransfer(db, stop, "right", deliver, many);
    const noReply: TransferExchange = async (slot, packet) => {
      await deliver(slot, packet);
      throw new Error("seal reply lost");
    };
    await expect(commitTransfer(db, stop, noReply)).rejects.toThrow("seal reply lost");
    expect(inspectTransfer(db, root).state).toBe("stopped");
    expect(() => receiveTransfer(left, plan.left, stop, first)).toThrow(OwnerUnavailable);
    const change = await commitTransfer(db, stop, deliver);
    await expect(commitTransfer(db, stop, noReply)).resolves.toEqual(change);
    await expect(activateTransfer(left, plan.left, stop, async () => change)).rejects.toThrow(OwnerUnavailable);
    const binding = await activateTransfer(left, plan.left, stop, authority);
    const active = openWriter(left, binding);
    active.transaction(tx => tx.put(record(a), row(20)));
    await expect(activateTransfer(left, plan.left, stop, authority)).resolves.toEqual(binding);
    expect(active.transaction(tx => tx.get(record(a)))).toBe(row(20));
  });

  it("recovers a lost parent commit without deleting the first decision or starting a new attempt", async () => {
    const { db, root, split, cached } = setup();
    const { plan, copy, exchange, target, authority } = split();
    cached.transaction(tx => tx.put(record(a), row(1)));
    const stop = stopTransfer(db, plan);
    await copy(stop);
    const lost = afterCommit(db, "DELETE FROM main.admetos_sdk_v1");
    await expect(commitTransfer(lost, stop, exchange(stop))).rejects.toThrow("reply lost");
    const status = inspectTransfer(db, root);
    if (status.state !== "committed") throw new Error("Expected a retained decision");
    expect(status.transfer).toEqual(stop);
    expect(status.decision).toEqual(writerChange(db, root));
    expect(() => stopTransfer(db, plan)).toThrow(OwnerUnavailable);
    expect(() => cancelTransfer(db, stop)).toThrow(OwnerUnavailable);
    await expect(commitTransfer(db, stop, async () => { throw new Error("no new seals"); })).resolves.toEqual(status.decision);
    const left = target(plan.left);
    await expect(activateTransfer(afterCommit(left, "UPDATE main.admetos_sdk_v1"), plan.left, stop, authority))
      .rejects.toThrow("reply lost");
    expect(openWriter(left, status.decision.left).transaction(tx => tx.get(record(a)))).toBe(row(1));
  });

  it("rechecks an active seed at the stop, including same-size edits behind its cursor and a deleted tail", async () => {
    const { db, cached, split } = setup();
    const { plan, exchange, copy, target, finish } = split();
    const names = ["a","b","c","d","é","𐀀","水","\ue000"];
    cached.transaction(tx => { for (const id of names) tx.put(agent(id), "old"); });
    const send = exchange(plan);
    const seed = await copyTransfer(db, plan, "left", send, { maxPages: 1, rowsPerPage: 3 });
    expect(seed.complete).toBe(false);
    cached.transaction(tx => {
      tx.put(agent("a"), "new");
      tx.put(agent("0"), "before cursor");
      tx.delete(agent("b"));
    });
    await copy(plan, 1);
    cached.transaction(tx => {
      tx.delete(agent("𐀀"));
      tx.delete(agent("\ue000"));
      tx.put(agent("d"), "new");
    });
    const expected = image(db);
    const stop = stopTransfer(db, plan);
    const reports = await copy(stop, 1);
    expect(reports[0]!.sentRows).toBeGreaterThan(reports[1]!.sentRows);
    for (const r of reports) {
      expect(r.reusedRows).toBeGreaterThan(0);
      expect(r.sentRows + r.reusedRows).toBe(expected.length);
      expect(r.sentBytes + r.reusedBytes).toBe(inspectBytes(expected));
    }
    const fact = await finish(stop);
    for (const side of sides) expect(image(target(fact[side].ownerId))).toEqual(expected);
  });

  it("limits stale-row cleanup per call when an entire pre-copy disappears", async () => {
    const { db, cached, split } = setup();
    const { plan, exchange, copy, target, finish } = split();
    cached.transaction(tx => { for (let i = 0; i < 98; i++) tx.put(agent(String(i)), "1"); });
    await copy(plan);
    cached.transaction(tx => { for (let i = 0; i < 98; i++) tx.delete(agent(String(i))); });
    const stop = stopTransfer(db, plan);
    const send = exchange(stop);
    const once = await copyTransfer(db, stop, "left", send, { maxPages: 1, rowsPerPage: 32 });
    expect(once).toMatchObject({ complete: false, trims: 1, pages: 0, scanned: 0 });
    expect(image(target(plan.left))).toHaveLength(66);
    const reports = await copy(stop);
    expect(reports.map(r => r.trims)).toEqual([2,3]);
    expect((await finish(stop)).counts).toEqual({ parent: 0, left: 0, right: 0, shared: 0 });
    for (const side of sides) expect(image(target(plan[side]))).toEqual([]);
  });

  it("splits large escaped rows and keeps the complete transport envelope below 2 MiB", async () => {
    const { db, cached, split } = setup();
    const { plan, copy, target, finish } = split();
    const text = "\u0001".repeat(262144);
    cached.transaction(tx => { for (let i = 0; i < 3; i++) tx.put(agent(String(i)), text); });
    const stop = stopTransfer(db, plan);
    const reports = await copy(stop);
    expect(reports.map(r => r.pages)).toEqual([3,3]);
    await finish(stop);
    for (const side of sides) expect(image(target(plan[side])).map(r => r.v.length)).toEqual([262144,262144,262144]);
  });

  it("compares local bytes at both promises, publication and opening, even when counts or lengths match", async () => {
    const { db, cached, split, root } = setup();
    const { plan, exchange, copy, target, authority } = split();
    cached.transaction(tx => tx.put(record(a), row(1)));
    const change = (file: DB, value: string) => file.prepare("UPDATE admetos_sdk_v1 SET v=? WHERE k=?").run(value, record(a));
    const stop = stopTransfer(db, plan);
    const send = exchange(stop);
    await copy(stop);
    const left = target(plan.left);
    change(left, row(2));
    expect(image(left)[0]!.v.length).toBe(row(1).length);
    await expect(commitTransfer(db, stop, send)).rejects.toThrow(/image/);
    change(left, row(1));
    change(db, row(2));
    await expect(commitTransfer(db, stop, send)).rejects.toThrow(/source changed/);
    expect(inspectTransfer(db, root).state).toBe("stopped");
    change(db, row(1));
    const fact = await commitTransfer(db, stop, send);
    change(left, row(2));
    await expect(activateTransfer(left, plan.left, stop, authority)).rejects.toThrow(/image/);
    expect(() => openWriter(left, fact.left)).toThrow(OwnerUnavailable);
    change(left, row(1));
    const other = { ...stop, attempt: crypto.randomUUID() };
    await expect(activateTransfer(left, plan.left, other, authority)).rejects.toThrow(OwnerUnavailable);
    await expect(activateTransfer(left, plan.left, stop, async () =>
      ({ state: "committed", transfer: stop, decision: { ...fact, review: { ...review, reference: "wrong" } } })))
      .rejects.toThrow(OwnerUnavailable);
    await expect(activateTransfer(left, plan.left, stop, authority)).resolves.toEqual(fact.left);
  });

  it("requires the exact observed pair and keeps the source stopped on an incomplete, stale or mismatched receipt", async () => {
    const { db, cached, split, root } = setup();
    const { plan, exchange, copy, target, authority } = split();
    cached.transaction(tx => tx.put(record(a), row(1)));
    const stopped = stopTransfer(db, plan);
    const send = exchange(stopped);
    await copy(stopped);
    let leftPromise: unknown;
    const wrong: TransferExchange = async (slot, request) => {
      const reply = await send(slot, request);
      if (slot === plan.left) leftPromise = reply;
      return leftPromise;
    };
    await expect(commitTransfer(db, stopped, wrong)).rejects.toThrow();
    const got = leftPromise as { slot: string; session: string };
    expect(got.slot).toBe(plan.left);
    for (const field of [{ session: "a".repeat(64) }, { transferVersion: 2 }, { kind: "accepted" }]) {
      await expect(commitTransfer(db, stopped, async slot => ({ ...got, slot, ...field }))).rejects.toThrow();
    }
    expect(inspectTransfer(db, root).state).toBe("stopped");
    await expect(activateTransfer(target(plan.right), plan.right, stopped, authority)).rejects.toThrow();
    const [x,y] = await Promise.all([commitTransfer(db,stopped,send), commitTransfer(db,stopped,send)]);
    expect(x).toEqual(y);
    expect(writerChange(db, root)).toEqual(x);
  });

  it("requires a matching ordered page with exact bytes before advancing and never uses a malformed progress reply", async () => {
    const { db, split, cached } = setup();
    const { plan, exchange, target } = split();
    cached.transaction(tx => { for (const id of ["a","b","c"]) tx.put(agent(id), "ok"); });
    const stop = stopTransfer(db, plan);
    const send = exchange(stop);
    const sent: TransferRequest[] = [];
    await expect(copyTransfer(db, stop, "left", async (slot, request) => {
      if (request.kind === "replace") {
        sent.push(request);
        throw new Error("before write");
      }
      return send(slot, request);
    }, many)).rejects.toThrow("before write");
    const request = sent[0]!;
    if (request.kind !== "replace") throw new Error("Expected a data page");
    const targetDb = target(plan.left);
    const next = { ...request, window: { ...request.window, through: request.window.after } };
    const cases = [
      { ...request, transferVersion: 3 }, { ...request, unknown: 1 }, next,
      { ...request, rows: [...request.rows].reverse() }, { ...request, rows: [request.rows[0], request.rows[0]] },
      { ...request, rows: request.rows.slice(1) }, { ...request, rows: [[header,"x",null,null]] },
      { ...request, rows: [[agent("a"), "ok", "queue", null]] },
      { ...request, window: { ...request.window, shared: 2 } },
      { ...request, window: { ...request.window, sourceBytes: maxBytes + 1 } },
    ];
    for (const message of cases) {
      expect(() => receiveTransfer(targetDb, plan.left, stop, wire(message))).toThrow();
      expect(image(targetDb)).toEqual([]);
    }
    await expect(copyTransfer(db, stop, "left", async (slot, message) => {
      const position = await send(slot, message) as { cursor: object };
      return { ...position, cursor: { ...position.cursor, scanned: 3 } };
    }, many)).rejects.toThrow(/progress/);
    const complete = await copyTransfer(db, stop, "left", send, many);
    expect(complete).toMatchObject({ complete: true, rows: 3 });
  });

  it("validates due times, refuses active claims and preserves pending and dead events at their exact owners", async () => {
    const { db, split, cached, root } = setup();
    const { plan, copy, target, finish, exchange } = split();
    const publish = (id: string, subject: string, dead: boolean, claimId?: string) => {
      const key = storeKey("event", "demo", org, id);
      const queue = dead ? storeKey("dead", "demo", org) : storeKey("pending", "demo");
      const value = JSON.stringify({
        grant: { installationId: "installed", revision: 1 },
        delivery: dead ? { status: "dead", attempts: 3, deadAt: 500, nextAttemptAt: 500, lastError: "rejected" }
          : { status: "pending", attempts: 1, nextAttemptAt: 500, claimId },
        event: createEvent({ id, subject, orgid: org, source: "adm://demo", type: "com.admetos.demo.profile.changed",
          actortype: "system", actorid: "demo", idempotencykey: "sdk." + id, data: { version: 1 } }),
      });
      cached.transaction(tx => tx.put(key, value, { queue, at: 500 }));
      return { key, queue, value };
    };
    publish("event-0001", point(a).subject, false, "active");
    expect(() => stopTransfer(db, plan)).toThrow(/Drain/);
    expect(writerDecision(db, root)).toBeNull();
    const pending = publish("event-0001", point(a).subject, false);
    const right = Array.from({length: 30}, (_, i) => point(i)).find(p => p.home >= 2 ** 23)!;
    const dead = publish("event-0002", right.subject, true);
    const stop = stopTransfer(db, plan);
    await copy(stop);
    const l = target(plan.left);
    l.prepare("UPDATE admetos_sdk_v1 SET at=501 WHERE k=?").run(pending.key);
    await expect(commitTransfer(db, stop, exchange(stop))).rejects.toThrow(/schedule/);
    l.prepare("UPDATE admetos_sdk_v1 SET at=500 WHERE k=?").run(pending.key);
    const result = await finish(stop);
    for (const [side, event] of [["left", pending],["right", dead]] as const) {
      const store = openWriter(target(plan[side]), result[side]);
      store.transaction(tx => {
        expect(tx.get(event.key)).toBe(event.value);
        expect(tx.due(event.queue, 500, 2)).toEqual([{ key: event.key, at: 500 }]);
      });
    }
  });

  it("checks operator limits, the dedicated file, routing and journal before changing ownership", async () => {
    const { db, split, cached, root, connect } = setup();
    const { plan, exchange, target } = split();
    expect(() => reserveTransferTarget(connect(":memory:"))).toThrow(/on-disk/);
    expect(() => reserveTransferTarget(db)).toThrow();
    for (const invalid of [
      { left: plan.right }, { right: root.ownerId }, { maxBytes: -1 }, { unknown: true },
      { cut: { at: { home: 0 }, leftRecords: 1, rightRecords: 1 } },
    ]) expect(() => stopTransfer(db, { ...plan, ...invalid })).toThrow();
    cached.transaction(tx => { tx.put(record(a), row(1)); tx.put(agent("a"), "ok"); });
    for (const limits of [
      { maxBytes: 2 }, { review: { ...review, maxSharedRows: 0 } }, { review: { ...review, maxSharedRows: 1, maxRows: 1 } },
    ]) {
      const small = { ...plan, ...limits };
      expect(() => stopTransfer(db, small)).toThrow(/limit/);
      expect(inspectTransfer(db, root).state).toBe("active");
    }
    db.exec("PRAGMA synchronous=NORMAL");
    expect(() => stopTransfer(db, plan)).toThrow(/FULL/);
    db.exec("PRAGMA synchronous=FULL");
    const stopped = stopTransfer(db, plan);
    const send = exchange(stopped);
    for (const options of [{ maxPages: 0 }, { maxPages: 4097 }, { ...many, rowsPerPage: 1025 }, { ...many, rowsPerPage: -1 }]) {
      await expect(copyTransfer(db, stopped, "left", send, options)).rejects.toThrow(/bounded/);
    }
    target(plan.left).exec("PRAGMA journal_mode=WAL");
    await expect(copyTransfer(db, stopped, "left", send, many)).rejects.toThrow(/DELETE/);
    await expect(copyTransfer(db, stopped, "right", async (_, request) =>
      receiveTransfer(target(plan.left), plan.left, stopped, request), many)).rejects.toThrow(OwnerUnavailable);
    cancelTransfer(db, stopped);
    expect(cached.transaction(tx => tx.get(record(a)))).toBe(row(1));
  });

  it("retains individual tuples in a changed window, independently verifies the positions and refuses stale patches", async () => {
    const { db, cached, split } = setup();
    const { plan, copy, exchange, target, finish } = split();
    cached.transaction(tx => { for (let n=0; n<300; n++) tx.put(agent(String(n).padStart(3, "0")), "A"); });
    // The live image and the stopped pass need not use the same page width.
    await copy(plan, 31);
    cached.transaction(tx => {
      tx.delete(agent("000"));
      tx.put(agent("232"),"B");
      tx.put(agent("300"),"C");
    });
    const expected = image(db);
    const stop = stopTransfer(db, plan);
    const send = exchange(stop);
    const seen: TransferRequest[] = [];
    const hold: TransferExchange = async (slot, request) => {
      if (request.kind === "patch") {
        seen.push(wire(request));
        throw new Error("paused before patch");
      }
      return send(slot,request);
    };
    await expect(copyTransfer(db, stop, "left", hold, many)).rejects.toThrow(/paused/);
    const patch = seen[0]!;
    if (patch.kind !== "patch") throw Error("Expected a patch");
    expect(patch.rows).toHaveLength(300);
    expect(patch.rows[0]).toBe(1);
    expect(patch.rows[231]).toEqual([agent("232"), "B", null, null]);
    expect(patch.rows.at(-1)).toEqual([agent("300"), "C", null, null]);
    const file = target(plan.left);
    const initial = image(file);
    for (const take of [0,2,301,-1]) {
      const rows = [take, ...patch.rows.slice(1)];
      expect(() => receiveTransfer(file, plan.left, stop, { ...patch, rows })).toThrow();
      expect(image(file)).toEqual(initial);
    }
    // A valid position alone is insufficient. The basis can change between the two calls.
    const substitute = (v: string) => file.prepare("UPDATE admetos_sdk_v1 SET v=? WHERE k=?").run(v, agent("001"));
    substitute("Z");
    expect(() => receiveTransfer(file, plan.left, stop, patch)).toThrow(/mismatch/);
    substitute("A");
    const done = await copyTransfer(db, stop, "left", send, many);
    expect(done).toMatchObject({ complete: true, pages: 1, sentRows: 2, reusedRows: 298 });
    expect(() => receiveTransfer(file, plan.left, stop, patch)).toThrow(/window/);
    expect(image(file)).toEqual(expected);
    const other = await copyTransfer(db, stop, "right", send, { ...many, strategy: "compare", rowsPerPage: 1024 });
    expect(other).toMatchObject({ complete: true, pages: 1, sentRows: 300, reusedRows: 0 });
    await finish(stop);
    expect(image(target(plan.right))).toEqual(expected);
  });

  it("keeps bounded positions across a lost patch response and accepts a direct replacement on another side", async () => {
    const { db, cached, split } = setup();
    const { plan, copy, exchange, target, finish } = split();
    cached.transaction(tx => { for (let i = 0; i < 1050; i++) tx.put(record(i), row(i)); });
    const before = await copy(plan, 1024);
    expect(before.map(r => r.pages)).toEqual([2,2]);
    cached.transaction(tx => tx.put(record(a),row(3)));
    // Put a change at the very start of primary key order as well.
    cached.transaction(tx => tx.put(agent("first"), "grant"));
    const stop = stopTransfer(db, plan);
    const send = exchange(stop);
    let patched = 0;
    const lose: TransferExchange = async (slot, packet) => {
      const result = await send(slot, packet);
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(65536);
      if (packet.kind === "patch" && !patched++) throw Error("lost patch");
      return result;
    };
    await expect(copyTransfer(db, stop, "left", lose, { maxPages: 1, rowsPerPage: 1024 })).rejects.toThrow("lost patch");
    const left = await copyTransfer(db, stop, "left", send, { maxPages: 1, rowsPerPage: 64 });
    expect(left).toMatchObject({ complete: true, pages: 1, scanned: 1052 });
    const right = await copyTransfer(db, stop, "right", send, { maxPages: 10, rowsPerPage: 256, strategy: "replace" });
    expect(right.sentRows).toBe(stop.right.rows);
    const decision = await finish(stop);
    expect(openWriter(target(plan.left), decision.left).transaction(tx => tx.get(record(a)))).toBe(row(3));
    for (const side of sides) {
      expect(openWriter(target(plan[side]), decision[side]).transaction(tx => tx.get(agent("first")))).toBe("grant");
    }
  });
});

function inspectBytes(rows: ReturnType<typeof image>) {
  return rows.reduce((total, r) => total + Buffer.byteLength(r.k + r.v + (r.queue ?? "")), 0);
}

function afterCommit(db: DB, match: string): SQLiteConnection {
  let seen = false;
  function mark(sql: string) { if (sql.startsWith(match)) seen = true; }
  return {
    prepare(sql) {
      mark(sql);
      return db.prepare(sql);
    },
    exec(sql) {
      mark(sql);
      const result = db.exec(sql);
      if (seen && sql === "COMMIT") throw new Error("reply lost");
      return result;
    },
  };
}
