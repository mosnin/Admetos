import { z } from "zod";
import { CitationRefs } from "./files-sources.js";
import type { MoveAccess } from "./files-assist.js";

const folder = z
  .string()
  .regex(/^fld_[a-zA-Z0-9]{16,40}$/)
  .nullable();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const FolderTransferKey = z.string().regex(/^trq_[A-Za-z0-9]{24}$/);
export const FolderTransferEntry = z.strictObject({
  id: FolderTransferKey,
  revision: z.number().int().min(1).max(1_000_000),
  slot: z.number().int().min(0).max(1999),
});
export type FolderTransferEntry = z.infer<typeof FolderTransferEntry>;
export const DropApproval = z.strictObject({
  root: folder,
  nonce: z.string().uuid(),
  expires: z.number().int().positive(),
  proof: digest,
  /** Client selects a slot within this reviewed folder queue. */
  tree: FolderTransferEntry.optional(),
  /** Returned by collision preflight for this exact existing version. */
  replace: digest.optional(),
  /** Additional conditions for a user saving excerpts. Grants no rights. */
  sources: CitationRefs.optional(),
});
export type DropApproval = z.infer<typeof DropApproval>;
export const DropActions = [
  z.strictObject({
    op: z.literal("reviewDrop"),
    folder,
    space: z.string().regex(/^(workspace|private|team:tem_[a-zA-Z0-9]{8,64})$/),
  }),
] as const;
export type DropCommand = z.infer<(typeof DropActions)[number]>;
export interface DropReplies {
  reviewDrop: {
    name?: string;
    /** Directory levels still available, excluding the fixed space root. */
    levels: number;
    rootLevels: number;
    audience: "self" | "account" | "team" | "workspace" | "shared";
    access: MoveAccess[];
    folderRecovery?: true;
    approval: DropApproval;
  };
}
export interface ReplacementReview {
  proof: string;
  direct: number;
  external: number;
  apps: number;
}
