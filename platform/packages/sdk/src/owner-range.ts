/**
 * Versioned facts for a private, immutable writer tree. Version 1 splits a
 * prefix. Version 2 keeps that prefix and refines a half-open interval.
 */
import * as z from "zod";
import { AppId, CellPrefix, HOME_BITS, OwnerBinding, OwnerReview, OwnerSplit, canonicalJson } from "@admetos/contracts";
import type { RecordAddress } from "./geometry.js";
import { freezeJson } from "./json.js";
import { maximum, rangeDirectory } from "./range-map.js";
import { compare, copyBound, limits, type RangeBoundary } from "./range-order.js";

export interface RangeBinding extends Omit<OwnerBinding, "ownerVersion"> {
  ownerVersion: 2;
  /** The v1 writer that first divided its prefix into private intervals. */
  anchorId: string;
  /** Inclusive. Null begins at the start of this prefix. */
  lower: RangeBoundary | null;
  /** Exclusive. Null runs through the end of this prefix. */
  upper: RangeBoundary | null;
}

export type WriterBinding = OwnerBinding | RangeBinding;
export interface RangeCut {
  /** First key or whole home on the right. */
  at: RangeBoundary;
  /** Count each distinct record once, including tombstones, across all installation lifetimes. */
  leftRecords: number;
  rightRecords: number;
}

export interface RangeSplit {
  splitVersion: 2;
  parent: WriterBinding;
  left: RangeBinding;
  right: RangeBinding;
  cut: RangeCut;
  review: OwnerReview;
  recordedAt: string;
  counts: OwnerSplit["counts"];
}

export type WriterSplit = OwnerSplit | RangeSplit;
export interface WriterIndex {
  readonly leaves: readonly WriterBinding[];
  locate(point: RecordAddress): WriterBinding;
}

const home = z.number().int().min(0).max(2 ** HOME_BITS - 1);
const boundary: z.ZodType<RangeBoundary> = z.union([
  z.strictObject({ home }),
  z.strictObject({ home, orgId: z.string().min(1).max(128), subject: z.string().max(256) }),
]);
const uuid = z.uuidv4().refine(id => id === id.toLowerCase());

function validBound(appId: string, prefix: string, value: RangeBoundary) {
  try {
    const { start, end } = limits(appId, prefix);
    const bound = copyBound(appId, value);
    return bound.home < end && compare({ home: start }, bound) < 0;
  } catch {
    return false;
  }
}

export const RangeBinding: z.ZodType<RangeBinding> = z.strictObject({
  ownerVersion: z.literal(2), geometryVersion: z.literal(1), appId: AppId,
  prefix: CellPrefix, treeId: uuid, anchorId: uuid, ownerId: uuid,
  lower: boundary.nullable(), upper: boundary.nullable(),
}).refine(({ appId, prefix, treeId, anchorId, ownerId, lower, upper }) =>
  (prefix === "") === (treeId === anchorId) && ownerId !== treeId && ownerId !== anchorId &&
  (lower !== null || upper !== null) &&
  (!lower || validBound(appId, prefix, lower)) && (!upper || validBound(appId, prefix, upper)) &&
  (!lower || !upper || compare(lower, upper) < 0), "Invalid private interval");

export const WriterBinding: z.ZodType<WriterBinding> = z.union([OwnerBinding, RangeBinding]);
export const RangeCut: z.ZodType<RangeCut> = z.strictObject({
  at: boundary, leftRecords: z.number().int().positive(), rightRecords: z.number().int().positive(),
});

function interval(parent: WriterBinding) {
  if (parent.ownerVersion === 2) return parent;
  return { anchorId: parent.ownerId, lower: null, upper: null };
}

export function rangeChild(parent: WriterBinding, at: RangeBoundary, side: "left" | "right", ownerId: string) {
  const { anchorId, lower, upper } = interval(parent);
  return freezeJson(RangeBinding.parse({
    ...parent, ownerVersion: 2, ownerId, anchorId,
    lower: side === "left" ? lower : at, upper: side === "right" ? upper : at,
  }));
}

export const RangeSplit: z.ZodType<RangeSplit> = z.strictObject({
  splitVersion: z.literal(2), parent: WriterBinding, left: RangeBinding, right: RangeBinding,
  cut: RangeCut, review: OwnerReview, recordedAt: z.string().datetime(),
  counts: OwnerSplit.shape.counts,
}).superRefine(({ parent, left, right, cut, review, counts }, ctx) => {
  try {
    if (new Set([parent.ownerId,left.ownerId,right.ownerId]).size !== 3 ||
        canonicalJson(rangeChild(parent, cut.at, "left", left.ownerId)) !== canonicalJson(left) ||
        canonicalJson(rangeChild(parent, cut.at, "right", right.ownerId)) !== canonicalJson(right)) {
      throw new Error();
    }
  } catch {
    ctx.addIssue({ code: "custom", message: "Children must divide the parent at the reviewed boundary" });
  }
  if (counts.parent > review.maxRows || counts.shared > review.maxSharedRows ||
      counts.left > counts.parent || counts.right > counts.parent ||
      counts.left - counts.shared < cut.leftRecords || counts.right - counts.shared < cut.rightRecords ||
      counts.left - counts.shared !== counts.parent - counts.right) {
    ctx.addIssue({ code: "custom", message: "Inconsistent range counts or exceeded review" });
  }
});

export const WriterSplit: z.ZodType<WriterSplit> = z.union([OwnerSplit, RangeSplit]);

/** Test an already verified address in the writer's prefix. */
export function inside(binding: WriterBinding, point: RecordAddress) {
  return binding.ownerVersion === 1 || ((!binding.lower || compare(binding.lower, point) <= 0) &&
    (!binding.upper || compare(point, binding.upper) < 0));
}

/**
 * Compose up to 65,536 writers from a trusted v1 root or subtree. Replays
 * parent relations, not timestamps. Missing decisions can give a stale view.
 * Only the exact binding in the selected file can permit a transaction.
 */
export function writerIndex(root: OwnerBinding, changes: readonly WriterSplit[] = []): WriterIndex {
  const anchor = freezeJson(OwnerBinding.parse(root));
  if (!Array.isArray(changes) || changes.length >= maximum) throw new RangeError("Writer directory too large");
  const pending = new Map<string, WriterSplit>();
  for (const entry of changes) {
    const decision = freezeJson(WriterSplit.parse(entry));
    const id = decision.parent.ownerId;
    if (pending.has(id)) throw new TypeError("More than one decision for the same writer");
    pending.set(id, decision);
  }
  // Visit left before right, even at maximum depth. Never recurse through an
  // operator-supplied sequence of cuts.
  const leaves: WriterBinding[] = [];
  const ids = new Set<string>();
  const stack: WriterBinding[] = [anchor];
  while (stack.length) {
    const leaf = stack.pop()!;
    const id = leaf.ownerId.toLowerCase();
    if (ids.has(id)) throw new TypeError("Writer identity reused");
    ids.add(id);
    const change = pending.get(leaf.ownerId);
    if (!change) { leaves.push(leaf); continue; }
    if (canonicalJson(change.parent) !== canonicalJson(leaf)) throw new TypeError("Inconsistent parent binding");
    pending.delete(leaf.ownerId);
    stack.push(change.right, change.left);
  }
  if (pending.size) throw new TypeError("Unattached writer decisions");
  const { appId, prefix } = anchor;
  const boundaries = leaves.slice(1).map((leaf) =>
    (leaf.ownerVersion === 2 && leaf.lower) || { home: limits(appId, leaf.prefix).start });
  const directory = rangeDirectory({ rangeVersion: 1, appId, prefix, boundaries });
  return Object.freeze<WriterIndex>({
    leaves: Object.freeze(leaves),
    locate(point) { return leaves[directory.locate(point)]!; },
  });
}
