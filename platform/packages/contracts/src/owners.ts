import { z } from "zod";
import { OperationKey } from "./application.js";
import { CellPrefix, HOME_BITS } from "./geometry.js";
import { AppId } from "./ids.js";

/** One physical writer. A reviewable placement fact, never permission to serve. */
export const OwnerBinding = z.strictObject({
  ownerVersion: z.literal(1),
  geometryVersion: z.literal(1),
  appId: AppId,
  treeId: z.uuidv4(),
  ownerId: z.uuidv4(),
  prefix: CellPrefix,
}).refine((b) => (b.prefix === "") === (b.ownerId === b.treeId), "Only the root names the tree");
export type OwnerBinding = z.infer<typeof OwnerBinding>;

/** The reviewed maximum includes every row apart from the owner's own header. */
export const OwnerReview = z.strictObject({
  reference: OperationKey,
  maxRows: z.number().int().nonnegative(),
  maxSharedRows: z.number().int().nonnegative(),
}).refine((v) => v.maxSharedRows <= v.maxRows, "Shared rows count toward total rows");
export type OwnerReview = z.infer<typeof OwnerReview>;

/** One irreversible binary subdivision in a private owner tree. */
export const OwnerSplit = z.strictObject({
  splitVersion: z.literal(1),
  parent: OwnerBinding,
  left: OwnerBinding,
  right: OwnerBinding,
  review: OwnerReview,
  recordedAt: z.string().datetime(),
  counts: z.strictObject({
    parent: z.number().int().nonnegative(),
    left: z.number().int().nonnegative(),
    right: z.number().int().nonnegative(),
    shared: z.number().int().nonnegative(),
  }),
}).superRefine(({ parent, left, right, review, counts }, ctx) => {
  const children = [left, right];
  if (parent.prefix.length >= HOME_BITS ||
      children.some((c, i) => c.treeId !== parent.treeId || c.appId !== parent.appId || c.prefix !== parent.prefix + i) ||
      new Set([parent.ownerId, left.ownerId, right.ownerId]).size !== 3) {
    ctx.addIssue({ code: "custom", message: "Expected two distinct children of this writer" });
  }
  if (counts.parent > review.maxRows || counts.shared > review.maxSharedRows ||
      counts.shared > Math.min(counts.left, counts.right, counts.parent) ||
      counts.left > counts.parent || counts.right > counts.parent ||
      counts.left - counts.shared !== counts.parent - counts.right) {
    ctx.addIssue({ code: "custom", message: "Inconsistent row counts or exceeded review" });
  }
});
export type OwnerSplit = z.infer<typeof OwnerSplit>;
