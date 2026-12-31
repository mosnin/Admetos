/** Offline coalescing of two private SQLite writers on the same host. */
import { canonicalJson, JoinReview, WriterBinding, WriterJoin, WriterPair } from "@admetos/contracts";
import { freezeJson } from "./json.js";
import {
  assertSchema, attach, count, insertHead, objects, ownerRows, OwnerUnavailable, readChange, requireJournal, write, writerChange,
  type Source,
} from "./owner-db.js";
import type { WriterChange } from "./owner-history.js";
import { classify } from "./owner-rows.js";
import { storageSchema } from "./sqlite-schema.js";
import { proof } from "./transfer-facts.js";
import type { SQLiteConnection as DB } from "./storage.js";

export interface JoinOptions {
  review: JoinReview;
  /** Optional exact plan totals. Checked before retirement and on replay. Does not pin row contents. */
  expectedCounts?: Readonly<WriterJoin["counts"]>;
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
  if (!fact || !("splitVersion" in fact) ||
      !sameRegion(fact.left, pair.left) || !sameRegion(fact.right, pair.right) ||
      [target.ownerId, pair.right.ownerId].includes(fact.left.ownerId) ||
      [target.ownerId, pair.left.ownerId].includes(fact.right.ownerId)) {
    throw new OwnerUnavailable();
  }
  proof(db, "adm_parent", fact);
}

function exact(decision: WriterChange, pair: WriterPair, review: JoinReview): WriterJoin {
  if (!("joinVersion" in decision) || canonicalJson(pair) !== canonicalJson(decision.pair) ||
      canonicalJson(review) !== canonicalJson(decision.review)) throw new OwnerUnavailable();
  return decision;
}

const resultTable = "adm_target.admetos_sdk_v1";

function copy(db: DB, from: Source, binding: WriterBinding, review: JoinReview, allowance: number) {
  const table = from + ".admetos_sdk_v1";
  const insert = db.prepare("INSERT INTO " + resultTable + " SELECT * FROM " + table + " WHERE k=?");
  const equal = db.prepare("SELECT 1 FROM " + table + " s JOIN " + resultTable +
    " d ON d.k=s.k AND d.v=s.v AND d.queue IS s.queue AND d.at IS s.at WHERE s.k=?");
  let rows = 0, bytes = 0, shared = 0, sharedBytes = 0;
  for (const { key, value, schedule, size } of ownerRows(db, from)) {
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
  const expectedCounts = options.expectedCounts === undefined ? null : canonicalJson(options.expectedCounts);
  function checkEstimate(counts: WriterJoin["counts"]) {
    if (expectedCounts !== null && canonicalJson(counts) !== expectedCounts) {
      throw new Error("Join totals differ from the expected counts");
    }
  }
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
      const decision = exact(left, pair, review);
      checkEstimate(decision.counts);
      return decision;
    }
    const counts = combine(db, pair, review);
    checkEstimate(counts);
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
