/** Private administrative wire types. Presence of a valid fact grants no authority. */
import * as z from "zod";
import { CellPrefix } from "./geometry.js";
import { AppId } from "./ids.js";
import { OwnerBinding, OwnerReview, OwnerSplit } from "./owners.js";
import {
  HOME_BITS, MAX_RANGE_POSITIONS, compareRangeBounds as compare, copyRangeBoundary as copyBound,
  rangeLimits as limits, type RangeBoundary, type RangePartition as Partition,
} from "./placement.js";

export type { RangeBoundary };
export type RangePartition = Partition;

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

/** Validate membership and order in addition to the structural fields. */
export const RangePartition: z.ZodType<RangePartition> = z.strictObject({
  rangeVersion: z.literal(1), appId: AppId, prefix: CellPrefix,
  boundaries: z.array(boundary).max(MAX_RANGE_POSITIONS - 1),
}).superRefine(({ appId, prefix, boundaries }, ctx) => {
  for (let i = 0; i < boundaries.length; i++) {
    const at = boundaries[i]!;
    if (!validBound(appId, prefix, at) || (i && compare(boundaries[i-1]!, at) >= 0)) {
      ctx.addIssue({ code: "custom", path: ["boundaries", i], message: "Invalid or unordered boundary" });
      return;
    }
  }
});

function same(a: RangeBoundary | null, b: RangeBoundary | null) {
  return a && b ? compare(a, b) === 0 : a === b;
}

export const RangeSplit: z.ZodType<RangeSplit> = z.strictObject({
  splitVersion: z.literal(2), parent: WriterBinding, left: RangeBinding, right: RangeBinding,
  cut: RangeCut, review: OwnerReview, recordedAt: z.string().datetime(),
  counts: OwnerSplit.shape.counts,
}).superRefine(({ parent, left, right, cut, review, counts }, ctx) => {
  const inherited = parent.ownerVersion === 1
    ? { anchorId: parent.ownerId, lower: null, upper: null }
    : parent;
  const child = (c: RangeBinding, lower: RangeBoundary | null, upper: RangeBoundary | null) =>
    c.appId === parent.appId && c.treeId === parent.treeId && c.anchorId === inherited.anchorId &&
    c.prefix === parent.prefix && same(c.lower, lower) && same(c.upper, upper);
  if (new Set([parent.ownerId.toLowerCase(), left.ownerId, right.ownerId]).size !== 3 ||
      !child(left, inherited.lower, cut.at) || !child(right, cut.at, inherited.upper)) {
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
