/** Writer transfer v1. Private data contracts only. No message is proof of permission to serve. */
import * as z from "zod";
import { WriterJoin } from "./contraction.js";
import { RangeBinding, RangeCut, WriterBinding, WriterSplit, type RangeBoundary } from "./intervals.js";
import { OwnerBinding, OwnerReview, OwnerSplit } from "./owners.js";
import { canonicalJson } from "./policy.js";

export const transferLimits = Object.freeze({
  maxRows: 1024, baseRows: 32, maxRequestBytes: 2 ** 21, maxReplyBytes: 65536, maxPayloadBytes: 2_000_000,
});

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

/** A tuple has a single JSON spelling. Queue and due time are null together. */
export type TransferRow = [key: string, value: string, queue: string | null, at: number | null];

export interface TransferCursor {
  /** Exclusive. Empty string starts a pass. Null closes the final, unbounded interval. */
  readonly after: string | null;
  readonly scanned: number;
  readonly sourceBytes: number;
  readonly shared: number;
  readonly rows: number;
  readonly bytes: number;
}

export interface TransferWindow {
  readonly after: string;
  readonly through: string | null;
  /** Omission uses the original bound of 32. Larger frames require both endpoints to support them. */
  readonly limit?: number;
  readonly scanned: number;
  readonly sourceBytes: number;
  readonly shared: number;
  readonly image: TransferImage;
}

export interface TransferAddress {
  readonly transferVersion: 1;
  readonly slot: string;
  readonly session: string;
}

export type TransferRequest = TransferAddress & (
  | { readonly kind: "start" | "seal" }
  | { readonly kind: "compare" | "match"; readonly window: TransferWindow }
  | { readonly kind: "replace"; readonly window: TransferWindow; readonly rows: TransferRow[] }
  | { readonly kind: "patch"; readonly window: TransferWindow; readonly rows: (number | TransferRow)[] }
);

export type TransferReply = TransferAddress & (
  | { readonly kind: "basis"; readonly references: string[] }
  | { readonly kind: "position"; readonly cursor: TransferCursor; readonly seeded: boolean }
  | { readonly kind: "accepted" | "trimmed" | "different" | "sealed" }
);

function interval(parent: WriterBinding) {
  if (parent.ownerVersion === 2) return parent;
  return { anchorId: parent.ownerId, lower: null, upper: null };
}

/** Derive an interval binding. A proposed address cannot activate a writer. */
export function rangeChild(parent: WriterBinding, at: RangeBoundary, side: TransferSide, ownerId: string) {
  if (side !== "left" && side !== "right") throw new TypeError("Invalid interval side");
  const { anchorId, lower, upper } = interval(parent);
  return RangeBinding.parse({
    ...parent, ownerVersion: 2, ownerId, anchorId,
    lower: side === "left" ? lower : at, upper: side === "right" ? upper : at,
  });
}

export const TransferSlot = z.uuidv4().refine(id => id === id.toLowerCase());
const amount = z.number().int().nonnegative();
const digest = z.string().regex(/^[0-9a-f]{64}$/);

export function transferChild(plan: TransferPlan, side: TransferSide): WriterBinding {
  const { parent, cut } = plan;
  if (side !== "left" && side !== "right") throw new TypeError("Invalid transfer side");
  if (cut) return rangeChild(parent, cut.at, side, plan[side]);
  if (parent.ownerVersion !== 1) throw new TypeError("Interval writers require an explicit cut");
  return OwnerBinding.parse({ ...parent, prefix: parent.prefix + (side === "left" ? "0" : "1"), ownerId: plan[side] });
}

function split(plan: TransferPlan, counts: OwnerSplit["counts"], recordedAt: string) {
  const { parent, review, cut } = plan;
  return WriterSplit.parse({
    ...(cut ? { splitVersion: 2, cut } : { splitVersion: 1 }),
    parent, left: transferChild(plan, "left"), right: transferChild(plan, "right"), counts, recordedAt, review,
  });
}

export const TransferPlan: z.ZodType<TransferPlan> = z.strictObject({
  transferVersion: z.literal(1), parent: WriterBinding, review: OwnerReview,
  left: TransferSlot, right: TransferSlot, cut: RangeCut.optional(), maxBytes: amount,
}).refine(plan => {
  const { parent, left, right, cut } = plan;
  const existing = [parent.treeId, parent.ownerId, ...(parent.ownerVersion === 2 ? [parent.anchorId] : [])];
  if (left === right || existing.some(id => [left, right].includes(id.toLowerCase()))) return false;
  // Reuse every binding and interval constraint, before sending any pre-copy data.
  if (cut && cut.leftRecords > plan.review.maxRows - cut.rightRecords) return false;
  try {
    transferChild(plan, "left");
    transferChild(plan, "right");
    return true;
  } catch { return false; }
}, "Invalid writer split plan");

/** Every stored tuple has at least one byte of key. This holds for every disjoint subset. */
function possible(rows: number, bytes: number) {
  return rows === 0 ? bytes === 0 : rows > 0 && bytes >= rows;
}

export const TransferImage: z.ZodType<TransferImage> = z.strictObject({
  rows: amount, bytes: amount, sha256: digest,
}).refine(v => possible(v.rows, v.bytes));

export const StoppedTransfer: z.ZodType<StoppedTransfer> = z.strictObject({
  plan: TransferPlan, attempt: TransferSlot, stoppedAt: z.string().datetime(),
  counts: OwnerSplit.shape.counts, bytes: amount, sharedBytes: amount, left: TransferImage, right: TransferImage,
}).refine(v => {
  const { counts, plan, left, right, bytes, sharedBytes } = v;
  if (left.rows !== counts.left || right.rows !== counts.right || bytes > plan.maxBytes ||
      left.bytes > bytes || right.bytes > bytes || sharedBytes > Math.min(left.bytes, right.bytes) ||
      !possible(counts.shared, sharedBytes) ||
      !possible(left.rows - counts.shared, left.bytes - sharedBytes) ||
      !possible(right.rows - counts.shared, right.bytes - sharedBytes) ||
      (counts.shared === counts.parent && left.sha256 !== right.sha256) ||
      left.bytes - sharedBytes !== bytes - right.bytes) return false;
  try { split(plan, counts, v.stoppedAt); return true; } catch { return false; }
}, "Inconsistent stopped writer images");

const encoder = new TextEncoder();

// SQLite BINARY over valid UTF-8 has scalar order, including supplementary characters.
function earlier(a: string, b: string) {
  const x = encoder.encode(a), y = encoder.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i]! < y[i]!;
  }
  return x.length < y.length;
}

const { maxRows: maximumRows, baseRows: chunk } = transferLimits;
const headerKey = JSON.stringify(["admetos", 1, "physical-owner"]);
const field = (max: number, min: number) => z.string().min(min).max(max)
  .refine(s => !/[\u0000\ud800-\udfff]/u.test(s) && encoder.encode(s).length <= max);
const key = field(4096, 1).refine(s => s !== headerKey);
const start = z.union([key, z.literal("")]);
export const TransferRow: z.ZodType<TransferRow> = z.tuple([key, field(262144, 0), field(4096, 1).nullable(), amount.nullable()])
  .refine(([, , queue, at]) => (queue === null) === (at === null));
const address = { transferVersion: z.literal(1), slot: TransferSlot, session: digest };
export const TransferWindow: z.ZodType<TransferWindow> = z.strictObject({
  after: start, through: key.nullable(), limit: amount.min(chunk + 1).max(maximumRows).optional(),
  scanned: amount.max(maximumRows), sourceBytes: amount,
  shared: amount.max(maximumRows), image: TransferImage,
}).refine(w => w.scanned <= (w.limit ?? chunk) && w.scanned <= w.sourceBytes &&
    w.shared <= w.image.rows && w.image.rows <= w.scanned && w.image.bytes <= w.sourceBytes &&
    possible(w.scanned - w.image.rows, w.sourceBytes - w.image.bytes) &&
    (w.through === null || (w.scanned > 0 && earlier(w.after, w.through))),
  "Invalid transfer window");

export type TransferSession = TransferPlan | StoppedTransfer;
export const TransferSession: z.ZodType<TransferSession> = z.union([TransferPlan, StoppedTransfer]);
export const TransferCursor: z.ZodType<TransferCursor> = z.strictObject({
  after: start.nullable(), scanned: amount, sourceBytes: amount, shared: amount, rows: amount, bytes: amount,
}).refine(c => c.shared <= c.rows && c.rows <= c.scanned && c.scanned <= c.sourceBytes &&
    possible(c.rows, c.bytes) && possible(c.scanned - c.rows, c.sourceBytes - c.bytes) &&
    (c.after !== "" || c.scanned === 0) &&
    (c.scanned > 0 || (c.sourceBytes === 0 && !c.after)), "Invalid transfer progress");
export const TransferRequest: z.ZodType<TransferRequest> = z.discriminatedUnion("kind", [
  z.strictObject({ ...address, kind: z.enum(["start", "seal"]) }),
  z.strictObject({ ...address, kind: z.enum(["compare", "match"]), window: TransferWindow }),
  z.strictObject({ ...address, kind: z.literal("replace"), window: TransferWindow, rows: z.array(TransferRow).max(maximumRows) }),
  z.strictObject({ ...address, kind: z.literal("patch"), window: TransferWindow,
                   rows: z.array(z.union([amount.max(maximumRows - 1), TransferRow])).max(maximumRows) }),
]).refine(r => {
  if (!("rows" in r)) return true;
  if (r.rows.length !== r.window.image.rows) return false;
  let index = -1, previous = r.window.after, bytes = 0, missing = 0, stored = 0;
  for (const entry of r.rows) {
    if (typeof entry === "number") {
      if (entry <= index || entry >= (r.window.limit ?? chunk)) return false;
      index = entry;
      missing++;
    } else {
      if (!earlier(previous, entry[0]) || (r.window.through !== null && earlier(r.window.through, entry[0]))) return false;
      previous = entry[0];
      stored += encoder.encode(entry[0]).length + encoder.encode(entry[1]).length +
        (entry[2] === null ? 0 : encoder.encode(entry[2]).length);
    }
    bytes += encoder.encode(JSON.stringify(entry)).length + 1;
    if (bytes > transferLimits.maxPayloadBytes) return false;
  }
  return possible(missing, r.window.image.bytes - stored);
}, "Inconsistent transfer data or row references");
export const TransferReply: z.ZodType<TransferReply> = z.discriminatedUnion("kind", [
  z.strictObject({ ...address, kind: z.literal("basis"),
                   references: z.array(z.string().regex(/^[A-Za-z0-9_-]{43}$/)).max(maximumRows) }),
  z.strictObject({ ...address, kind: z.literal("position"), cursor: TransferCursor, seeded: z.boolean() }),
  z.strictObject({ ...address, kind: z.enum(["accepted", "trimmed", "different", "sealed"]) }),
]).refine(r => r.kind !== "basis" || new Set(r.references).size === r.references.length,
  "Duplicate transfer reference");

export type TransferState =
  | { readonly state: "active"; readonly binding: WriterBinding }
  | { readonly state: "stopped"; readonly transfer: StoppedTransfer }
  | { readonly state: "committed"; readonly transfer: StoppedTransfer; readonly decision: WriterSplit }
  | { readonly state: "retired"; readonly decision: WriterSplit | WriterJoin };

/** Recovery reads must still originate at the authenticated source. */
export const TransferState: z.ZodType<TransferState> = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("active"), binding: WriterBinding }),
  z.strictObject({ state: z.literal("stopped"), transfer: StoppedTransfer }),
  z.strictObject({ state: z.literal("committed"), transfer: StoppedTransfer, decision: WriterSplit }),
  z.strictObject({ state: z.literal("retired"), decision: z.union([WriterSplit, WriterJoin]) }),
]).refine(v => {
  if (v.state !== "committed") return true;
  try {
    const { plan, counts } = v.transfer;
    return canonicalJson(v.decision) === canonicalJson(split(plan, counts, v.decision.recordedAt));
  } catch { return false; }
}, "Committed decision must match the stopped source");
