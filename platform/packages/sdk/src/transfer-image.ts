/** Stable content comparison. Use only behind the private, authenticated host boundary. */
import { createHash } from "node:crypto";
import { canonicalJson } from "@admetos/contracts";
import {
  assertSchema, count, dedicated, OwnerUnavailable, ownerRows, requireJournal, requireUtf8, transaction,
} from "./owner-db.js";
import { classify, headerKey } from "./owner-rows.js";
import { scanSplit, type OwnerRow } from "./owner-scan.js";
import type { SQLiteConnection as DB } from "./storage.js";
import {
  child, equal, type StoppedTransfer, type TransferImage, type TransferPlan, type TransferSide,
} from "./transfer-facts.js";

/** A tuple has a single JSON spelling. Queue and due time are null together. */
export type TransferRow = [key: string, value: string, queue: string | null, at: number | null];

export function tuple({ key, value, schedule }: OwnerRow): TransferRow {
  return [key, value, schedule?.queue ?? null, schedule?.at ?? null];
}

export function rowBytes([key, value, queue]: TransferRow) {
  return Buffer.byteLength(key) + Buffer.byteLength(value) + (queue === null ? 0 : Buffer.byteLength(queue));
}

/** A hint about one exact tuple. It cannot certify a window or authorize a release. */
export function reference(row: TransferRow) {
  return createHash("sha256").update("admetos.writer-row/1\n").update(JSON.stringify(row)).digest("base64url");
}

export function image() {
  let rows = 0, bytes = 0;
  const hash = createHash("sha256").update("admetos.writer-transfer/1\n");
  return {
    add(row: TransferRow) {
      const size = rowBytes(row);
      if (size > Number.MAX_SAFE_INTEGER - bytes) throw new RangeError("Writer image too large");
      rows++;
      bytes += size;
      hash.update(JSON.stringify(row)).update("\n");
    },
    finish(): TransferImage {
      return { rows, bytes, sha256: hash.digest("hex") };
    },
  };
}

export function fingerprint(session: TransferPlan | StoppedTransfer) {
  return createHash("sha256").update("admetos.writer-session/1\n").update(canonicalJson(session)).digest("hex");
}

export function inventory(db: DB, plan: TransferPlan) {
  const left = image(), right = image();
  const totals = scanSplit(db, plan.parent, plan.review, plan.cut, (row, side) => {
    const data = tuple(row);
    if (side !== "right") left.add(data);
    if (side !== "left") right.add(data);
  }, plan.maxBytes);
  return { ...totals, left: left.finish(), right: right.finish() };
}

/** Final check from retained bytes, independently of any transfer cursor or sender's claim. */
export function verifyTarget(db: DB, stop: StoppedTransfer, side: TransferSide) {
  const expected = stop[side];
  if (count(db, "main") !== expected.rows + 1) throw new Error("Incomplete transfer");
  const binding = child(stop.plan, side);
  const actual = image();
  let shared = 0, common = 0;
  for (const row of ownerRows(db, "main")) {
    if (classify(binding, row.key, row.value, row.schedule, {}) === "shared") {
      shared++;
      common += row.size;
    }
    actual.add(tuple(row));
  }
  if (shared !== stop.counts.shared || common !== stop.sharedBytes || !equal(expected, actual.finish())) {
    throw new Error("Transferred writer image differs from source");
  }
}

export function metadata(db: DB, state: unknown) {
  const text = canonicalJson(state);
  if (Buffer.byteLength(text) > 262144) throw new RangeError("Writer metadata too large");
  db.prepare("UPDATE main.admetos_sdk_v1 SET v=? WHERE k=?").run(text, headerKey);
}

/** No data or locks survive a call to a host transport. */
export function local<T>(db: DB, mode: "read" | "write", action: () => T): T {
  dedicated(db);
  return transaction(db, mode === "read" ? "BEGIN" : "BEGIN IMMEDIATE", () => {
    assertSchema(db, "main");
    requireUtf8(db);
    requireJournal(db, "main");
    return action();
  });
}

export function sideOf(plan: TransferPlan, slot: string) {
  if (slot === plan.left) return "left";
  if (slot === plan.right) return "right";
  throw new OwnerUnavailable();
}
