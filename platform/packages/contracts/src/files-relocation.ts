import { z } from "zod";
import type { MoveAccess } from "./files-assist.js";

const location = z
  .string()
  .regex(/^fld_[A-Za-z0-9]{16,40}$/)
  .nullable();
const move = z.strictObject({
  id: z.string().regex(/^(fil|fld)_[A-Za-z0-9]{16,40}$/),
  version: z
    .string()
    .regex(/^ver_[A-Za-z0-9]{16,40}$/)
    .nullable(),
  name: z.string().min(1).max(255),
  from: location,
  folder: location,
  space: z.string().regex(/^(workspace|private|team:tem_[a-zA-Z0-9]{8,64})$/),
});
const receipt = move.extend({
  expires: z.number().int().positive(),
  proof: z.string().regex(/^[a-f0-9]{64}$/),
  undo: z.boolean(),
});
export const RelocationActions = [
  move.extend({ op: z.literal("reviewMove") }),
  z.strictObject({ op: z.literal("applyMove"), receipt }),
] as const;
export type RelocationCommand = z.infer<(typeof RelocationActions)[number]>;
export type MoveReceipt = z.infer<typeof receipt>;
export type MoveReview = {
  name?: string;
  add: MoveAccess[];
  remove: MoveAccess[];
  receipt: MoveReceipt;
};
export interface RelocationReplies {
  reviewMove: MoveReview;
  applyMove: { moved: true; undo?: MoveReceipt };
}
