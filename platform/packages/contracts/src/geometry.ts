import { z } from "zod";

/** A home never depends on the current deployment's grouping. See docs/sdk/v1/geometry.md. */
export const HOME_BITS = 24;
export const MAX_CELL_SPLITS = 4096;
export const CellPrefix = z.string().max(HOME_BITS).regex(/^[01]*$/);

/**
 * A uniform cut of a binary tree plus exceptional internal nodes. The empty
 * string names the root. Neither an array of all leaves nor a list of users
 * is needed. A deeper exception needs its parent in this same revision.
 */
export const CellLayout = z.strictObject({
  geometryVersion: z.literal(1),
  revision: z.number().int().positive(),
  depth: z.number().int().min(0).max(HOME_BITS),
  splits: z.array(CellPrefix).max(MAX_CELL_SPLITS),
}).superRefine(({ depth, splits }, ctx) => {
  const internal = new Set(splits);
  if (internal.size !== splits.length) ctx.addIssue({ code: "custom", message: "each split once", path: ["splits"] });
  for (const [i, prefix] of splits.entries()) {
    if (prefix.length < depth || prefix.length === HOME_BITS ||
        (prefix.length > depth && !internal.has(prefix.slice(0, -1)))) {
      ctx.addIssue({ code: "custom", message: "split must refine the cut by one level", path: ["splits", i] });
    }
  }
});
export type CellLayout = z.infer<typeof CellLayout>;
