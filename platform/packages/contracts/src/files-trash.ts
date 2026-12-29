import { z } from "zod";
const space = z.string().regex(/^(workspace|private|apps|team:tem_[a-zA-Z0-9]{8,64})$/);
const id = z.string().regex(/^del_[a-zA-Z0-9]{24}$/);
export const TrashActions = [
  z.strictObject({ op: z.literal("trashReview"), space }),
  z.strictObject({ op: z.literal("trashConfirm"), space, id, items: z.number().int().positive(), permanent: z.literal(true) }),
  z.strictObject({ op: z.literal("trashProgress"), space }),
  z.strictObject({ op: z.literal("trashContinue"), space, id }),
] as const;
export type TrashCommand = z.infer<(typeof TrashActions)[number]>;
export interface TrashSummary {
  id: string;
  space: string;
  roots: number;
  files: number;
  folders: number;
  versions: number;
  /** Total size across revisions, including references to shared bytes. */
  bytes: number;
  /** Top-level entries excluded from this review. */
  skipped: number;
}
export interface TrashReview extends TrashSummary {
  expiresAt: string;
}
export interface TrashProgress extends TrashSummary {
  startedAt: string;
  remaining: number;
}
export interface TrashReplies {
  trashReview: TrashReview;
  trashConfirm: TrashProgress;
  trashProgress: TrashProgress[];
  trashContinue: TrashProgress;
}
