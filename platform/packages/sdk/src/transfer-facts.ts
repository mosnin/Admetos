/** Private facts. Parsing a fact does not grant authority to use a file. */
import * as z from "zod";
import {
  canonicalJson, OwnerBinding, OwnerReview, OwnerSplit, RangeCut, WriterBinding, WriterSplit,
} from "@admetos/contracts";
import { freezeJson } from "./json.js";
import { count, OwnerUnavailable, readMetadata } from "./owner-db.js";
import { rangeChild } from "./owner-range.js";
import type { DatabaseName } from "./sqlite-schema.js";
import { storeKey, type SQLiteConnection as DB } from "./storage.js";

export type TransferSide = "left" | "right";

export interface TransferOptions {
  /** UUIDs minted in two distinct, durable destination files. */
  readonly left: string;
  readonly right: string;
  readonly review: OwnerReview;
  /** One pass over UTF-8 keys, values and queue names, counting shared rows once. */
  readonly maxBytes: number;
  /** Omit for a one-bit prefix split. */
  readonly cut?: RangeCut;
}

export interface TransferPlan extends TransferOptions {
  readonly transferVersion: 1;
  readonly parent: WriterBinding;
}

export interface TransferImage {
  readonly rows: number;
  readonly bytes: number;
  /** SHA-256 over ordered, length-bounded rows including due times. */
  readonly sha256: string;
}

/** An exclusive stop at the source. Neither destination has permission to serve. */
export interface StoppedTransfer {
  readonly plan: TransferPlan;
  readonly attempt: string;
  readonly stoppedAt: string;
  readonly counts: OwnerSplit["counts"];
  readonly bytes: number;
  readonly sharedBytes: number;
  readonly left: TransferImage;
  readonly right: TransferImage;
}

export const proofKey = storeKey("writer-transfer");
export const idSchema = z.uuidv4().refine(id => id === id.toLowerCase());
export const amount = z.number().int().nonnegative();
export const digest = z.string().regex(/^[0-9a-f]{64}$/);

export function equal(a: unknown, b: unknown) {
  return canonicalJson(a) === canonicalJson(b);
}

export function child(plan: TransferPlan, side: TransferSide): WriterBinding {
  const { parent, cut } = plan;
  if (cut) return rangeChild(parent, cut.at, side, plan[side]);
  if (parent.ownerVersion !== 1) throw new TypeError("Interval writers require an explicit cut");
  return OwnerBinding.parse({ ...parent, prefix: parent.prefix + (side === "left" ? "0" : "1"), ownerId: plan[side] });
}

function split(plan: TransferPlan, counts: OwnerSplit["counts"], recordedAt: string) {
  const { parent, review, cut } = plan;
  return WriterSplit.parse({
    ...(cut ? { splitVersion: 2, cut } : { splitVersion: 1 }),
    parent, left: child(plan, "left"), right: child(plan, "right"), counts, recordedAt, review,
  });
}

export const planSchema: z.ZodType<TransferPlan> = z.strictObject({
  transferVersion: z.literal(1), parent: WriterBinding, review: OwnerReview,
  left: idSchema, right: idSchema, cut: RangeCut.optional(), maxBytes: amount,
}).refine(plan => {
  const { parent, left, right, cut } = plan;
  const existing = [parent.treeId, parent.ownerId, ...(parent.ownerVersion === 2 ? [parent.anchorId] : [])];
  if (left === right || existing.some(id => [left, right].includes(id.toLowerCase()))) return false;
  // Reuse every binding and interval constraint, before sending any pre-copy data.
  if (cut && cut.leftRecords > plan.review.maxRows - cut.rightRecords) return false;
  try {
    child(plan, "left");
    child(plan, "right");
    return true;
  } catch { return false; }
}, "Invalid writer split plan");

export const imageSchema: z.ZodType<TransferImage> = z.strictObject({
  rows: amount, bytes: amount, sha256: digest,
}).refine(v => v.rows === 0 ? v.bytes === 0 : v.bytes >= v.rows);

export const stopSchema: z.ZodType<StoppedTransfer> = z.strictObject({
  plan: planSchema, attempt: idSchema, stoppedAt: z.string().datetime(),
  counts: OwnerSplit.shape.counts, bytes: amount, sharedBytes: amount, left: imageSchema, right: imageSchema,
}).refine(v => {
  const { counts, plan, left, right, bytes, sharedBytes } = v;
  if (left.rows !== counts.left || right.rows !== counts.right || bytes > plan.maxBytes ||
      left.bytes > bytes || right.bytes > bytes || sharedBytes > Math.min(left.bytes, right.bytes) ||
      (counts.shared === 0 ? sharedBytes !== 0 : sharedBytes < counts.shared) ||
      left.bytes - sharedBytes !== bytes - right.bytes) return false;
  try { split(plan, counts, v.stoppedAt); return true; } catch { return false; }
}, "Inconsistent stopped writer images");

export function decision(stop: StoppedTransfer, at: string): WriterSplit {
  return freezeJson(split(stop.plan, stop.counts, at));
}

/** Local splits leave one row. Independent splits also retain the exact, private stop. */
export function proof(db: DB, name: DatabaseName, change: WriterSplit): StoppedTransfer | undefined {
  const rows = count(db, name);
  if (rows === 1) return undefined;
  if (rows !== 2) throw new OwnerUnavailable();
  const raw = readMetadata(db, name, proofKey);
  const result = stopSchema.safeParse(JSON.parse(raw));
  if (!result.success || raw !== canonicalJson(result.data) ||
      !equal(change, decision(result.data, change.recordedAt))) throw new OwnerUnavailable();
  return freezeJson(result.data);
}
