import { z } from "zod";
import { DriveFileId, DriveVersionId } from "./drive.js";
const folder = z.string().regex(/^fld_[A-Za-z0-9]{16,40}$/);
const pair = z.string().regex(/^syn_[A-Za-z0-9]{16,40}$/);
const actor = z.strictObject({ workspace: z.string().min(1).max(128), person: z.string().min(1).max(128) });
const identity = { actor, root: folder };
const guard = {
  ...identity,
  pair,
  revision: z
    .number()
    .int()
    .positive()
    .max(2 ** 31 - 1),
};
const issue = z.enum(["unusual", "missing", "changes"]);
const slot = z.string().regex(/^[a-f0-9]{64}$/);
export const SyncUpload = z.strictObject({ ...guard, scope: slot, path: slot, hash: slot });
export type SyncUpload = z.infer<typeof SyncUpload>;
const entry = z.strictObject({ path: slot, id: DriveFileId, version: DriveVersionId });
export const FolderSyncActions = [
  z.strictObject({ op: z.literal("syncPairs"), ...identity }),
  z.strictObject({
    op: z.literal("pairFolder"),
    ...identity,
    label: z
      .string()
      .trim()
      .min(2)
      .max(48)
      .regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/),
  }),
  z.strictObject({ op: z.literal("syncState"), ...guard, change: z.enum(["pause", "resume", "alert", "forget"]), reason: issue.optional() }),
  z.strictObject({ op: z.literal("syncCheck"), ...guard, brief: z.boolean().optional() }),
  z.strictObject({ op: z.literal("syncFiles"), ...guard, files: z.array(entry).min(1).max(50), record: z.boolean() }),
  z.strictObject({ op: z.literal("syncComplete"), ...guard, up: z.number().int().min(0).max(2000), down: z.number().int().min(0).max(2000) }),
] as const;
export type FolderSyncCommand = z.infer<(typeof FolderSyncActions)[number]>;
export type FolderIncident = z.infer<typeof issue>;
export type SyncReference = z.infer<typeof entry>;
export type SyncGuard = Pick<Extract<FolderSyncCommand, { op: "syncCheck" }>, "actor" | "pair" | "root" | "revision">;
export type FolderPair = {
  id: string;
  label: string;
  state: "active" | "paused" | "alert";
  reason?: FolderIncident;
  revision: number;
  updated: string;
  lastRun?: string;
};
export type FolderPeers = { name: string; writable: boolean; pairs: FolderPair[] };
export type SyncFile = { hash: string; locked: boolean; base?: { version: string; hash: string } };
export interface FolderSyncReplies {
  syncPairs: FolderPeers;
  pairFolder: FolderPair;
  syncState: { current?: FolderPair };
  syncCheck: { paths: string[]; writable: boolean; name: string; scope: string };
  syncFiles: Record<string, SyncFile>;
  syncComplete: FolderPair;
}
