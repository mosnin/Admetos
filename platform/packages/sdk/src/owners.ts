/**
 * Dedicated SQLite record owners. An immutable physical subdivision is
 * independent of admission groups. All maintenance calls are private.
 */
import {
  AppId, HOME_BITS, OwnerBinding, OwnerReview, OwnerSplit, canonicalJson,
} from "@admetos/contracts";
import { freezeJson } from "./definition.js";
import type { RecordAddress } from "./geometry.js";
import { classify, guard, headerKey, homeBits, type Migration } from "./owner-rows.js";
import { RangeBinding, RangeCut, RangeSplit, WriterBinding, WriterSplit, rangeChild } from "./owner-range.js";
import { compare } from "./range-order.js";
import { storageSchema, type DatabaseName } from "./sqlite-schema.js";
import { sqliteStore, type AtomicStore, type SQLiteConnection, type Transaction } from "./storage.js";

export { OwnerBinding, OwnerReview, OwnerSplit, RangeBinding, RangeCut, RangeSplit, WriterBinding, WriterSplit };
export { writerIndex, type WriterIndex } from "./owner-range.js";
export { JoinReview, WriterJoin, WriterPair } from "@admetos/contracts";
export { replayWriters, type WriterChange, type WriterHistory } from "./owner-history.js";

export class OwnerUnavailable extends Error {
  constructor() { super("Physical owner changed or unavailable"); }
}

export interface OwnerIndex {
  readonly leaves: readonly OwnerBinding[];
  locate(point: RecordAddress): OwnerBinding;
}

/** Reconstruct a complete, non-overlapping directory from trusted decisions in any order. */
export function ownerIndex(root: OwnerBinding, changes: readonly OwnerSplit[] = []): OwnerIndex {
  const initial = freezeJson(OwnerBinding.parse(root));
  if (initial.prefix !== "") throw new TypeError("Expected a root owner");
  const leaves = new Map([[initial.prefix, initial]]);
  const ids = new Set([initial.ownerId]);
  const confirmed = changes.map((c) => OwnerSplit.parse(c)).sort((a, b) => a.parent.prefix.length - b.parent.prefix.length);
  for (const { parent, left, right } of confirmed) {
    if (leaves.get(parent.prefix)?.ownerId !== parent.ownerId || parent.treeId !== initial.treeId ||
        parent.appId !== initial.appId || ids.has(left.ownerId) || ids.has(right.ownerId)) {
      throw new TypeError("Inconsistent owner history");
    }
    leaves.delete(parent.prefix);
    for (const child of [left, right]) {
      leaves.set(child.prefix, freezeJson(child));
      ids.add(child.ownerId);
    }
  }
  return Object.freeze<OwnerIndex>({
    leaves: Object.freeze([...leaves.values()].sort((a, b) => a.prefix < b.prefix ? -1 : 1)),
    locate({ orgId, subject, home }) {
      const bits = homeBits(initial.appId, orgId, subject);
      if (parseInt(bits, 2) !== home) throw new TypeError("Unexpected home");
      for (let i = 0; i <= HOME_BITS; i++) {
        const leaf = leaves.get(bits.slice(0, i));
        if (leaf) return leaf;
      }
      throw new OwnerUnavailable();
    },
  });
}

type DB = SQLiteConnection;
type Side = "adm_left" | "adm_right";
interface Row { k: string; v: string; queue: string | null; at: number | null }

function databases(db: DB) {
  return db.prepare("PRAGMA database_list").all() as { name: string; file: string }[];
}

function dedicated(db: DB) {
  const files = databases(db);
  if (!files.find((d) => d.name === "main")?.file || files.some((d) => d.name !== "main" && d.name !== "temp") ||
      db.prepare("SELECT 1 FROM sqlite_temp_schema LIMIT 1").all().length) {
    throw new TypeError("Use a dedicated connection to one on-disk database");
  }
}

function objects(db: DB, name: DatabaseName) {
  return db.prepare("SELECT sql FROM " + name + ".sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type DESC").all() as { sql: string }[];
}

function assertSchema(db: DB, name: DatabaseName) {
  const current = objects(db, name);
  const expected = storageSchema().map((s) => s.replace(" IF NOT EXISTS", ""));
  if (current.length !== expected.length || expected.some((sql, i) => current[i]?.sql !== sql)) {
    throw new Error("Unexpected schema for a dedicated owner");
  }
}

function requireJournal(db: DB, name: DatabaseName) {
  const mode = db.prepare("PRAGMA " + name + ".journal_mode").all()[0] as { journal_mode: string };
  const sync = db.prepare("PRAGMA " + name + ".synchronous").all()[0] as { synchronous: number };
  if (mode.journal_mode !== "delete" || ![2, 3].includes(sync.synchronous)) {
    throw new Error("Offline subdivision requires DELETE journals and FULL or EXTRA sync");
  }
}

function write<T>(db: DB, action: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // An ambiguous commit must be resolved from the original database, never inferred from an exception.
    try { db.exec("ROLLBACK"); } catch { /* The engine may already have rolled back or committed. */ }
    throw error;
  }
}

function insertHead(db: DB, name: DatabaseName, state: WriterBinding | WriterSplit) {
  db.prepare("INSERT INTO " + name + ".admetos_sdk_v1 (k,v) VALUES (?,?)").run(headerKey, canonicalJson(state));
}

function count(db: DB, name: DatabaseName) {
  const row = db.prepare("SELECT count(*) AS n FROM " + name + ".admetos_sdk_v1").all()[0] as { n: number };
  return row.n;
}

/** Authorize once on a fresh, empty, dedicated file. Retain the root binding outside this file. */
export function initializeOwner(db: DB, appId: string): OwnerBinding {
  dedicated(db);
  const id = crypto.randomUUID();
  const root = freezeJson(OwnerBinding.parse({
    ownerVersion: 1, geometryVersion: 1, appId: AppId.parse(appId), treeId: id, ownerId: id, prefix: "",
  }));
  return write(db, () => {
    if (objects(db, "main").length) throw new Error("Expected a new empty owner database");
    for (const sql of storageSchema("main")) db.exec(sql);
    insertHead(db, "main", root);
    return root;
  });
}

function readHead(db: DB, binding: WriterBinding): WriterSplit | null {
  const raw = db.prepare("SELECT v, queue, at FROM main.admetos_sdk_v1 WHERE k = ?").all(headerKey)[0] as Row | undefined;
  if (!raw || raw.queue !== null || raw.at !== null) throw new OwnerUnavailable();
  if (raw.v === canonicalJson(binding)) return null;
  let value: unknown;
  try { value = JSON.parse(raw.v); } catch { throw new OwnerUnavailable(); }
  const decision = WriterSplit.safeParse(value);
  if (!decision.success || raw.v !== canonicalJson(decision.data) ||
      canonicalJson(decision.data.parent) !== canonicalJson(binding)) throw new OwnerUnavailable();
  return freezeJson(decision.data);
}

/** Read a retained decision using the expected binding. Null means the exact owner is still a leaf. */
export function ownerDecision(db: DB, binding: OwnerBinding): OwnerSplit | null {
  const decision = writerDecision(db, OwnerBinding.parse(binding));
  if (decision?.splitVersion === 2) throw new OwnerUnavailable();
  return decision;
}

/** Read the exact decision, including an opt-in transition from prefix to range ownership. */
export function writerDecision(db: DB, binding: WriterBinding): WriterSplit | null {
  dedicated(db);
  assertSchema(db, "main");
  return readHead(db, WriterBinding.parse(binding));
}

/** Only for records, their outbox and local lifecycle state. Keep the raw connection private. */
export function openOwner(db: DB, expected: OwnerBinding): AtomicStore {
  return openWriter(db, OwnerBinding.parse(expected));
}

/** Guard every transaction against a stale identity and every row against a foreign interval. */
export function openWriter(db: DB, expected: WriterBinding): AtomicStore {
  const binding = freezeJson(WriterBinding.parse(expected));
  if (writerDecision(db, binding)) throw new OwnerUnavailable();
  const header = canonicalJson(binding);
  const store = sqliteStore(db);
  return Object.freeze<AtomicStore>({
    transaction<T>(work: (tx: Transaction) => T): T {
      return store.transaction((tx) => {
        // Check inside BEGIN IMMEDIATE, even for a cached handle or a scheduled retry.
        if (tx.get(headerKey) !== header) throw new OwnerUnavailable();
        return work(guard(binding, tx));
      });
    },
  });
}

export interface SplitOptions {
  /** Admin-approved reference and caps. The reference is scoped to this parent. */
  review: OwnerReview;
  /** Private absolute path for a fresh file on this host. Preserve a deterministic mapping for recovery. */
  pathFor(child: OwnerBinding): string;
}

function target(db: DB, name: Side) {
  if (objects(db, name).length) throw new Error("Expected a fresh destination");
  for (const sql of storageSchema(name)) db.exec(sql);
  assertSchema(db, name);
  const into = name + ".admetos_sdk_v1";
  const insert = db.prepare("INSERT INTO " + into + " SELECT * FROM main.admetos_sdk_v1 WHERE k = ?");
  const compare = db.prepare("SELECT 1 FROM main.admetos_sdk_v1 s JOIN " + into +
    " d ON d.k=s.k AND d.v=s.v AND d.queue IS s.queue AND d.at IS s.at WHERE s.k=?");
  return {
    copy(key: string) {
      insert.run(key);
      if (compare.all(key).length !== 1) throw new Error("Incomplete physical copy");
    },
  };
}

function copyRows(db: DB, parent: WriterBinding, review: OwnerReview, cut?: RangeCut) {
  // Canonical array keys and ORDER BY k keep all lifetimes of the same
  // record adjacent. Count each exact address once, across page boundaries.
  let previous: RecordAddress | undefined, matched = false;
  const distinct = { left: 0, right: 0 };
  const migration: Migration = !cut ? {} : {
    at: cut.at,
    record(point, side) {
      if (previous && !compare(previous, point)) return;
      previous = point;
      distinct[side]++;
      if (!compare(cut.at, point)) matched = true;
    },
  };
  const counts = { parent: count(db, "main") - 1, left: 0, right: 0, shared: 0 };
  if (counts.parent > review.maxRows) throw new Error("Owner exceeds reviewed row limit");
  const left = target(db, "adm_left"), right = target(db, "adm_right");
  const page = db.prepare("SELECT k,v,queue,at FROM main.admetos_sdk_v1 WHERE k>? AND k<>? ORDER BY k LIMIT 32");
  let cursor = "", seen = 0;
  for (;;) {
    const rows = page.all(cursor, headerKey) as Row[];
    if (!rows.length) break;
    for (const { k, v, queue, at } of rows) {
      if (typeof k !== "string" || !k || typeof v !== "string" ||
          (queue === null ? at !== null : typeof queue !== "string" || at === null || !Number.isSafeInteger(at) || at < 0)) {
        throw new Error("Unexpected owner row");
      }
      const side = classify(parent, k, v, queue === null ? undefined : { queue, at: at! }, migration);
      if (side === "shared" && ++counts.shared > review.maxSharedRows) throw new Error("Owner exceeds shared row limit");
      if (side !== "right") { left.copy(k); counts.left++; }
      if (side !== "left") { right.copy(k); counts.right++; }
      cursor = k;
      if (++seen > counts.parent) throw new Error("Inconsistent source ordering");
    }
  }
  if (seen !== counts.parent || count(db, "adm_left") !== counts.left || count(db, "adm_right") !== counts.right) {
    throw new Error("Physical row count mismatch");
  }
  if (cut && (distinct.left !== cut.leftRecords || distinct.right !== cut.rightRecords ||
      (cut.at.subject !== undefined && !matched))) throw new Error("Records do not match the reviewed range cut");
  return counts;
}

/**
 * One offline, on-host SQLite subdivision. All three files must be dedicated, on reliable local storage,
 * with DELETE journals and FULL or EXTRA sync. Stop ingress and schedulers, drain leases and make a
 * consistent backup first. A committed split permanently retires this writer and moves its data.
 * Reopen and read ownerDecision after any interruption. Never activate a child by file existence.
 */
export function splitOwner(db: DB, expected: OwnerBinding, options: SplitOptions): OwnerSplit {
  const parent = freezeJson(OwnerBinding.parse(expected));
  const review = freezeJson(OwnerReview.parse(options.review));
  if (parent.prefix.length === HOME_BITS) throw new RangeError("Cannot subdivide a single home");
  const result = subdivide(db, parent, review, undefined, () => {
    const child = (bit: string) => freezeJson(OwnerBinding.parse({ ...parent, prefix: parent.prefix + bit, ownerId: crypto.randomUUID() }));
    const left = child("0"), right = child("1");
    return { left, right, paths: [options.pathFor(left), options.pathFor(right)] };
  });
  if (result.splitVersion !== 1) throw new OwnerUnavailable();
  return result;
}

export interface RangeSplitOptions {
  /** Same reviewed row and replication limits as for a prefix split. */
  review: OwnerReview;
  /** Private pivot and exact counts from a closed inventory of this parent. */
  cut: RangeCut;
  pathFor(child: RangeBinding): string;
}

/**
 * Irreversible subdivision at a reviewed private boundary. Same offline
 * prerequisites as splitOwner. The ranges keep the parent's v1 prefix.
 * Use writerDecision on the original file to resolve any uncertainty.
 */
export function splitRange(db: DB, expected: WriterBinding, options: RangeSplitOptions): RangeSplit {
  const parent = freezeJson(WriterBinding.parse(expected));
  const review = freezeJson(OwnerReview.parse(options.review));
  const cut = freezeJson(RangeCut.parse(options.cut));
  if (cut.leftRecords > review.maxRows - cut.rightRecords) throw new RangeError("Cut exceeds reviewed row limit");
  const result = subdivide(db, parent, review, cut, () => {
    const left = rangeChild(parent, cut.at, "left", crypto.randomUUID());
    const right = rangeChild(parent, cut.at, "right", crypto.randomUUID());
    return { left, right, paths: [options.pathFor(left), options.pathFor(right)] };
  });
  if (result.splitVersion !== 2) throw new OwnerUnavailable();
  return result;
}

function subdivide(db: DB, parent: WriterBinding, review: OwnerReview, cut: RangeCut | undefined,
                   prepare: () => { left: WriterBinding; right: WriterBinding; paths: [string, string] }): WriterSplit {
  function recover(decision: WriterSplit) {
    if ((decision.splitVersion === 2) !== !!cut) throw new OwnerUnavailable();
    if (canonicalJson(decision.review) !== canonicalJson(review) ||
        (decision.splitVersion === 2 && canonicalJson(decision.cut) !== canonicalJson(cut))) {
      throw new Error("Parent already retired under another review");
    }
    return decision;
  }
  const prior = writerDecision(db, parent);
  if (prior) return recover(prior);
  requireJournal(db, "main");
  const { left, right, paths } = prepare();
  if (new Set(paths).size !== 2 || paths.some((p) => typeof p !== "string" || !/^(?:\/|[a-z]:[\\/])/i.test(p) || p.includes("\0"))) {
    throw new TypeError("Expected two distinct absolute destination paths");
  }
  const attached: Side[] = [];
  try {
    for (const name of ["adm_left", "adm_right"] as const) {
      db.prepare("ATTACH DATABASE ? AS " + name).run(paths[attached.length]!);
      attached.push(name);
    }
    const files = databases(db).filter((f) => f.name !== "temp");
    if (files.length !== 3 || files.some((d) => !d.file) || new Set(files.map((d) => d.file)).size !== 3) {
      throw new Error("Expected distinct on-disk files");
    }
    return write(db, () => {
      const existing = readHead(db, parent);
      if (existing) return recover(existing);
      assertSchema(db, "main");
      for (const name of ["main", "adm_left", "adm_right"] as const) requireJournal(db, name);
      const counts = copyRows(db, parent, review, cut);
      const proposed = { parent, left, right, review, counts, recordedAt: new Date().toISOString() };
      const change = freezeJson(cut ? RangeSplit.parse({ ...proposed, splitVersion: 2, cut })
                                    : OwnerSplit.parse({ ...proposed, splitVersion: 1 }));
      insertHead(db, "adm_left", left);
      insertHead(db, "adm_right", right);
      db.exec("DELETE FROM main.admetos_sdk_v1");
      insertHead(db, "main", change);
      return change;
    });
  } finally {
    for (const name of attached.reverse()) db.exec("DETACH DATABASE " + name);
  }
}
