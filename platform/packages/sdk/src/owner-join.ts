/** Offline coalescing of two private SQLite writers on the same host. */
import { canonicalJson, JoinReview, WriterBinding, WriterJoin, WriterPair } from "@admetos/contracts";
import { freezeJson } from "./json.js";
import {
  assertSchema, attach, count, insertHead, objects, OwnerUnavailable, readChange, requireJournal, write, writerChange,
} from "./owner-db.js";
import type { WriterChange } from "./owner-history.js";
import { classify, headerKey } from "./owner-rows.js";
import { storageSchema } from "./sqlite-schema.js";
import type { SQLiteConnection as DB } from "./storage.js";

export interface JoinOptions {
  review: JoinReview;
  /** Trusted absolute path on this host. Called for the parent, right and replacement files. */
  pathFor(binding: WriterBinding): string;
}

function successor(parent: WriterBinding): WriterBinding {
  const ownerId = crypto.randomUUID();
  const treeId = parent.ownerVersion === 1 && parent.prefix === "" ? ownerId : parent.treeId;
  return freezeJson(WriterBinding.parse({ ...parent, ownerId, treeId }));
}

function sameRegion(old: WriterBinding, active: WriterBinding) {
  // A direct child can be the result of an earlier consolidation. Only
  // its physical id may have changed since the parent's recorded split.
  return canonicalJson({ ...old, ownerId: active.ownerId }) === canonicalJson(active);
}

function checkParent(db: DB, pair: WriterPair, target: WriterBinding) {
  const fact = readChange(db, pair.parent, "adm_parent");
  if (!fact || !("splitVersion" in fact) || count(db, "adm_parent") !== 1 ||
      !sameRegion(fact.left, pair.left) || !sameRegion(fact.right, pair.right) ||
      [target.ownerId, pair.right.ownerId].includes(fact.left.ownerId) ||
      [target.ownerId, pair.left.ownerId].includes(fact.right.ownerId)) {
    throw new OwnerUnavailable();
  }
}

function exact(decision: WriterChange, pair: WriterPair, review: JoinReview): WriterJoin {
  if (!("joinVersion" in decision) || canonicalJson(pair) !== canonicalJson(decision.pair) ||
      canonicalJson(review) !== canonicalJson(decision.review)) throw new OwnerUnavailable();
  return decision;
}

type Source = "main" | "adm_right";
const resultTable = "adm_target.admetos_sdk_v1";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decode(bytes: Uint8Array, limit: number) {
  if (!(bytes instanceof Uint8Array) || bytes.length > limit) throw new TypeError("Unexpected owner field");
  const text = utf8.decode(bytes);
  if (text.includes("\0")) throw new TypeError("Unexpected owner field");
  return text;
}

interface Raw {
  k: Uint8Array;
  v: Uint8Array;
  q: Uint8Array | null;
  at: number | null;
  valid: number;
}

/** Read bounded raw bytes. No implicit replacement of invalid UTF-8 or truncation at NUL. */
function copy(db: DB, from: Source, binding: WriterBinding, review: JoinReview, allowance: number) {
  const table = from + ".admetos_sdk_v1";
  const page = db.prepare(
    "SELECT substr(CAST(k AS BLOB),1,4097) AS k, substr(CAST(v AS BLOB),1,262145) AS v," +
    " substr(CAST(queue AS BLOB),1,4097) AS q, at, (typeof(k)='text' AND typeof(v)='text'" +
    " AND ((queue IS NULL AND at IS NULL) OR (typeof(queue)='text' AND typeof(at)='integer'))) AS valid" +
    " FROM " + table + " AS src WHERE src.k>? AND src.k<>? ORDER BY src.k LIMIT 32");
  const insert = db.prepare("INSERT INTO " + resultTable + " SELECT * FROM " + table + " WHERE k=?");
  const equal = db.prepare("SELECT 1 FROM " + table + " s JOIN " + resultTable +
    " d ON d.k=s.k AND d.v=s.v AND d.queue IS s.queue AND d.at IS s.at WHERE s.k=?");
  let cursor = "", rows = 0, bytes = 0, shared = 0, sharedBytes = 0;
  for (;;) {
    const batch = page.all(cursor, headerKey) as Raw[];
    if (!batch.length) break;
    for (const row of batch) {
      const { k, v, q, at } = row;
      if (row.valid !== 1 || !k.length ||
          (q !== null && (!q.length || at === null || !Number.isSafeInteger(at) || at < 0))) {
        throw new Error("Unexpected owner row or schedule");
      }
      const key = decode(k, 4096), value = decode(v, 262144);
      const schedule = q === null ? undefined : { queue: decode(q, 4096), at: at! };
      const size = k.length + v.length + (q?.length ?? 0);
      if (++rows > review.maxRows || size > allowance - bytes) throw new Error("Join exceeds reviewed copy limits");
      bytes += size;
      const common = classify(binding, key, value, schedule, {}) === "shared";
      if (common) {
        sharedBytes += size;
        if (++shared > review.maxSharedRows) throw new Error("Join exceeds shared row limit");
      }
      // Never upsert. A duplicate record, event or operation is an error.
      // The right shared image must already be present from the left copy.
      if (!(common && from === "adm_right")) insert.run(key);
      if (equal.all(key).length !== 1) throw new Error("Writer images disagree");
      cursor = key;
    }
  }
  return { rows, bytes, shared, sharedBytes };
}

function combine(db: DB, pair: WriterPair, review: JoinReview): WriterJoin["counts"] {
  if (objects(db, "adm_target").length) throw new Error("Expected a fresh destination");
  const left = count(db, "main") - 1, right = count(db, "adm_right") - 1;
  if (left > review.maxRows - right) throw new Error("Join exceeds reviewed row limit");
  for (const sql of storageSchema("adm_target")) db.exec(sql);
  assertSchema(db, "adm_target");
  const a = copy(db, "main", pair.left, review, review.maxBytes);
  const b = copy(db, "adm_right", pair.right, review, review.maxBytes - a.bytes);
  const { shared, sharedBytes } = a;
  const target = left + right - shared, sourceBytes = a.bytes + b.bytes;
  if (a.rows !== left || b.rows !== right || b.shared !== shared || b.sharedBytes !== sharedBytes ||
      count(db, "adm_target") !== target) throw new Error("Writer images disagree");
  return { left, right, shared, target, sourceBytes, sharedBytes, targetBytes: sourceBytes - sharedBytes };
}

/**
 * Join a reviewed pair from replayWriters. Call on a dedicated connection to
 * the left file. Stop both writers and schedulers, drain claims and back up
 * the files first. Requires local DELETE journals, FULL or EXTRA sync and one
 * reliable volume. Keep the retired parent and all prior decisions.
 *
 * After interruption reopen the original files. Repeating this exact review
 * checks both source decisions and the target identity. A returned fact is
 * never permission to enable a writer or to undo a later change.
 */
export function joinWriters(db: DB, expected: WriterPair, options: JoinOptions): WriterJoin {
  const pair = freezeJson(WriterPair.parse(expected));
  const review = freezeJson(JoinReview.parse(options.review));
  const prior = writerChange(db, pair.left);
  const target = prior ? exact(prior, pair, review).target : successor(pair.parent);
  requireJournal(db, "main");
  return attach(db, [
    ["adm_parent", options.pathFor(pair.parent)],
    ["adm_right", options.pathFor(pair.right)],
    ["adm_target", options.pathFor(target)],
  ], () => write(db, () => {
    for (const name of ["main", "adm_parent", "adm_right", "adm_target"] as const) {
      requireJournal(db, name);
      if (name !== "adm_target") assertSchema(db, name);
    }
    const encoding = db.prepare("PRAGMA main.encoding").all()[0] as { encoding: string };
    if (encoding.encoding !== "UTF-8") throw new Error("Join requires UTF-8 databases");
    checkParent(db, pair, target);
    const left = readChange(db, pair.left), right = readChange(db, pair.right, "adm_right");
    if (prior || left || right) {
      // A competitor can commit between initial inspection and BEGIN.
      // Reopen using the committed target, never the loser's proposed path.
      if (!prior || !left || !right || count(db, "main") !== 1 || count(db, "adm_right") !== 1 ||
          canonicalJson(prior) !== canonicalJson(left) || canonicalJson(left) !== canonicalJson(right)) {
        throw new OwnerUnavailable();
      }
      assertSchema(db, "adm_target");
      if (readChange(db, target, "adm_target")) throw new OwnerUnavailable();
      return exact(left, pair, review);
    }
    const counts = combine(db, pair, review);
    const fact = freezeJson(WriterJoin.parse({
      joinVersion: 1, pair, review, target, counts, recordedAt: new Date().toISOString(),
    }));
    insertHead(db, "adm_target", target);
    for (const name of ["main", "adm_right"] as const) {
      db.exec("DELETE FROM " + name + ".admetos_sdk_v1");
      insertHead(db, name, fact);
    }
    return fact;
  }));
}
