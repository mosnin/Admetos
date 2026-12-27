/** Private physical consolidation. A recorded decision does not authorize routing. */
import * as z from "zod";
import { WriterBinding } from "./intervals.js";
import { compareRangeBounds, type RangeBoundary } from "./placement.js";
import { OperationKey } from "./records.js";

export interface WriterPair {
  /** The retired writer whose actual split established these two spans. */
  parent: WriterBinding;
  /** Current leaf on each side. Either may itself be the result of a join. */
  left: WriterBinding;
  right: WriterBinding;
}

export interface JoinReview {
  reference: string;
  /** Sum of both inputs, excluding headers. Shared rows count twice. */
  maxRows: number;
  /** Maximum number of distinct grant or lifecycle rows in either input. */
  maxSharedRows: number;
  /** Total UTF-8 bytes of input keys, values and queue names, excluding headers. */
  maxBytes: number;
}

export interface WriterJoin {
  joinVersion: 1;
  pair: WriterPair;
  /** Fresh physical identity with precisely the parent's former coverage. */
  target: WriterBinding;
  review: JoinReview;
  recordedAt: string;
  counts: {
    left: number; right: number; shared: number; target: number;
    sourceBytes: number; sharedBytes: number; targetBytes: number;
  };
}

function equal(a: RangeBoundary | null, b: RangeBoundary | null) {
  return a && b ? compareRangeBounds(a, b) === 0 : a === b;
}

function canonical(b: WriterBinding) {
  return b.treeId === b.treeId.toLowerCase() && b.ownerId === b.ownerId.toLowerCase();
}

function siblings({ parent, left, right }: WriterPair): boolean {
  if (![parent, left, right].every(canonical) ||
      new Set([parent.ownerId, left.ownerId, right.ownerId]).size !== 3 ||
      [left, right].some(child => child.treeId !== parent.treeId || child.appId !== parent.appId)) return false;
  if (left.ownerVersion === 1 || right.ownerVersion === 1) {
    return parent.ownerVersion === 1 && left.ownerVersion === 1 && right.ownerVersion === 1 &&
      left.prefix === parent.prefix + "0" && right.prefix === parent.prefix + "1";
  }
  const old = parent.ownerVersion === 1 ? { anchorId: parent.ownerId, lower: null, upper: null } : parent;
  return left.prefix === parent.prefix && right.prefix === parent.prefix &&
    left.anchorId === old.anchorId && right.anchorId === old.anchorId &&
    equal(left.lower, old.lower) && equal(right.upper, old.upper) &&
    left.upper !== null && equal(left.upper, right.lower);
}

export const WriterPair: z.ZodType<WriterPair> = z.strictObject({
  parent: WriterBinding, left: WriterBinding, right: WriterBinding,
}).refine(siblings, "Expected two ordered sibling spans of the retired parent");

const units = z.number().int().nonnegative();
export const JoinReview: z.ZodType<JoinReview> = z.strictObject({
  reference: OperationKey, maxRows: units, maxSharedRows: units, maxBytes: units,
}).refine(r => r.maxSharedRows <= Math.floor(r.maxRows / 2), "Each shared row occurs in both inputs");

function replacement({ pair: { parent, left, right }, target }: WriterJoin): boolean {
  if (!canonical(target) || target.appId !== parent.appId || target.prefix !== parent.prefix ||
      [parent.ownerId, left.ownerId, right.ownerId, parent.treeId].includes(target.ownerId)) return false;
  if (parent.ownerVersion === 1) {
    // A complete return to the root starts a new tree. Otherwise the outer tree must be unchanged.
    return target.ownerVersion === 1 && (!parent.prefix || target.treeId === parent.treeId);
  }
  return target.ownerVersion === 2 && target.treeId === parent.treeId && target.anchorId === parent.anchorId &&
    equal(target.lower, parent.lower) && equal(target.upper, parent.upper);
}

/** A single fact stored identically at both permanently retired sources. */
export const WriterJoin: z.ZodType<WriterJoin> = z.strictObject({
  joinVersion: z.literal(1), pair: WriterPair, target: WriterBinding, review: JoinReview,
  recordedAt: z.string().datetime(),
  counts: z.strictObject({
    left: units, right: units, shared: units, target: units,
    sourceBytes: units, sharedBytes: units, targetBytes: units,
  }),
}).superRefine((fact, ctx) => {
  if (!replacement(fact)) ctx.addIssue({ code: "custom", message: "Expected a fresh writer for the exact former span" });
  const { left, right, shared, target, sourceBytes, sharedBytes, targetBytes } = fact.counts;
  const { maxRows, maxSharedRows, maxBytes } = fact.review;
  if (left > maxRows - right || shared > Math.min(left, right, maxSharedRows) ||
      target - left !== right - shared || sourceBytes > maxBytes || sourceBytes - sharedBytes !== targetBytes ||
      sharedBytes < shared || targetBytes - sharedBytes < target - shared ||
      (shared === 0) !== (sharedBytes === 0) || (target === shared) !== (targetBytes === sharedBytes)) {
    ctx.addIssue({ code: "custom", message: "Inconsistent consolidation totals or exceeded review" });
  }
});
