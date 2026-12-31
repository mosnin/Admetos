import * as z from "zod";

import { CELL_BITS, HOME_BITS, MAX_CELL_SPLITS, layoutIssue } from "./placement.js";
export { HOME_BITS, MAX_CELL_SPLITS };

export const CellPrefix = z.string().max(HOME_BITS).regex(CELL_BITS);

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
}).superRefine((value, ctx) => {
  const issue = layoutIssue(value);
  if (issue) ctx.addIssue({ code: "custom", ...issue });
});
export type CellLayout = z.infer<typeof CellLayout>;
