import { z } from "zod";
const id = z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/);
const version = z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/);
const plan = z.string().regex(/^rwd_[a-f0-9]{32}$/);
const offset = z.number().int().min(0).max(1_000_000).optional();
const selection = z.array(id).min(1).max(100);
export const RecoveryActions = [
  z.strictObject({
    op: z.literal("retention"),
    id,
    version,
    reason: z
      .string()
      .trim()
      .max(200)
      .regex(/^[^\x00-\x1f\x7f]*$/),
    days: z.number().int().min(1).max(3650).nullable(),
  }),
  z.strictObject({ op: z.literal("versionStorage"), id, version }),
  z.strictObject({
    op: z.literal("reviewVersions"),
    name: z.string().trim().max(120).optional(),
    filter: z.enum(["all", "kept", "ordinary"]),
    before: z
      .strictObject({
        bytes: z
          .number()
          .int()
          .nonnegative()
          .max(5 * 1024 ** 3),
        version,
      })
      .optional(),
  }),
  z.strictObject({
    op: z.literal("previewRecovery"),
    at: z.iso.datetime(),
    files: selection.optional(),
    space: z
      .string()
      .regex(/^(workspace|private|team:tem_[a-zA-Z0-9]{1,64})$/)
      .optional(),
    before: z.object({ time: z.iso.datetime(), id }).strict().optional(),
  }),
  z.strictObject({ op: z.literal("runRecovery"), plan, files: selection.optional() }),
  z.strictObject({ op: z.literal("undoRecovery"), plan }),
  z.strictObject({ op: z.literal("operations"), offset }),
] as const;
export type RecoveryCommand = z.infer<(typeof RecoveryActions)[number]>;
export type RecoveryIssue = "readOnly" | "locked" | "noVersion" | "createdLater" | "same" | "changed" | "unavailable" | "approvals";
export type RecoveryPreview = {
  plan?: string;
  expires?: string;
  before?: { id: string; time: string };
  hidden?: number;
  items: {
    id: string;
    name: string;
    current: number;
    currentBytes: number;
    version?: number;
    versionId?: string;
    when?: string;
    bytes?: number;
    issue?: RecoveryIssue;
  }[];
};
export type RecoveryProgress = {
  plan: string;
  total: number;
  done: number;
  applied: number;
  issues: { issue: RecoveryIssue; count: number }[];
  expires: string;
};
export type FileOperation = {
  id: string;
  op: "copy" | "move" | "trash" | "restore" | "rewind";
  total: number;
  applied: number;
  skipped: number;
  at: string;
  expires: string;
  state: "running" | "complete";
  undoing: boolean;
  undo?: { plan: string; digest: string; count: number };
  canUndo?: boolean;
};
export interface VersionStorage {
  bytes: number;
  exclusive: number;
  pinned: boolean;
  expires?: string;
  reason?: string;
  undoUntil?: string;
  approvals: number;
  signatures: number;
  apps: number;
  drafts: number;
  proposals: number;
  canChange: boolean;
}
export type VersionReview = {
  items: {
    id: string;
    name: string;
    version: string;
    number: number;
    current: number;
    at: string;
    bytes: number;
    exclusive?: number;
    kept: boolean;
    undo?: string;
    readOnly: boolean;
  }[];
  before?: { bytes: number; version: string };
};
export interface RecoveryReplies {
  reviewVersions: VersionReview;
  retention: null;
  versionStorage: VersionStorage;
  previewRecovery: RecoveryPreview;
  runRecovery: RecoveryProgress;
  undoRecovery: RecoveryProgress;
  operations: { items: FileOperation[]; next?: number };
}
