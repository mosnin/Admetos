import { z } from "zod";
import { DropApproval, FolderTransferKey, type DropCommand, type DropReplies } from "./files-drop.js";
import type { FilesTransfer } from "./drive.js";
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const id = FolderTransferKey;
const count = z.number().int().min(1).max(2000);
const slots = z.array(z.number().int().min(0).max(1999)).max(2000);
const revision = z.number().int().min(1).max(1_000_000);
const space = z.string().regex(/^(workspace|private|team:tem_[a-zA-Z0-9]{8,64})$/);
export const TreeTransferActions = [
  z.strictObject({
    op: z.literal("startFolderTransfer"),
    space,
    drop: DropApproval,
    name: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[^/\\\u0000-\u001f\u007f]+$/),
    fingerprint: digest,
    bytes: z
      .number()
      .int()
      .nonnegative()
      .max(2000 * 5 * 1024 ** 3),
    files: count,
    folders: count,
    empty: slots.optional(),
  }),
  z.strictObject({ op: z.literal("folderTransfers") }),
  z.strictObject({ op: z.literal("reviewFolderTransfer"), id, revision, fingerprint: digest }),
  z.strictObject({ op: z.literal("resumeFolderTransfer"), id, revision, fingerprint: digest, proof: digest }),
  z.strictObject({ op: z.literal("cancelFolderEntries"), id, revision, files: slots, empty: slots }),
  z.strictObject({ op: z.literal("forgetFolderTransfer"), id, revision }),
] as const;
export type TreeTransferCommand = z.infer<(typeof TreeTransferActions)[number]>;
export type FolderTransfer = {
  id: string;
  revision: number;
  name: string;
  salt: string;
  created: string;
  expires: string;
  files: number;
  folders: number;
  bytes: number;
  saved: number;
  discarded: number;
  started: number;
  createdFolders: number;
};
export type FolderTransferReview = {
  proof: string;
  destination: Omit<DropReplies["reviewDrop"], "approval">;
  space: DropCommand["space"];
  root: string | null;
  /** Only stable local positions, never file names from another user's tree. */
  folders: number[];
  files: { slot: number; state: "saved" | "reserved" | "unavailable" | "discarded"; transfer?: FilesTransfer }[];
};
export interface TreeTransferReplies {
  startFolderTransfer: DropApproval;
  folderTransfers: FolderTransfer[];
  reviewFolderTransfer: FolderTransferReview;
  resumeFolderTransfer: DropApproval;
  cancelFolderEntries: null;
  forgetFolderTransfer: null;
}
