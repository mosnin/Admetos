import { z } from "zod";
import type { DriveCaller, DriveRole } from "./drive.js";

/** The session worker and Files use the same closed command language. Never
 * accept an actor, workspace role, storage key or caller-supplied authority. */
const item = z.string().regex(/^(?:fil|fld)_[a-zA-Z0-9]{16,40}$/);
const user = z.string().regex(/^usr_[a-zA-Z0-9]{1,64}$/);
const role = z.enum(["viewer", "commenter", "editor"]);
export const FilesCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("quarantine") }),
  z.strictObject({
    op: z.literal("inspectUpload"),
    id: z.string().regex(/^(fil|upl)_[a-zA-Z0-9]{16,40}$/),
    action: z.enum(["retry", "discard"]),
  }),
  z.strictObject({ op: z.literal("index"), id: item, retry: z.boolean().optional() }),
  z.strictObject({
    op: z.literal("preflight"),
    folder: item.nullable(),
    space: z.string().regex(/^(workspace|private|team:tem_[a-zA-Z0-9]{8,64})$/),
    names: z.array(z.string().min(1).max(255)).max(50),
  }),
  z.strictObject({ op: z.literal("access"), id: item, user: user.optional() }),
  z.strictObject({
    op: z.literal("updateShare"),
    id: z.string().regex(/^shr_[a-zA-Z0-9]{16,40}$/),
    role,
    expiresAt: z.iso.datetime().nullable(),
  }),
]);
export type FilesCommand = z.infer<typeof FilesCommand>;
export type FileAccessSource = {
  via: "workspace" | "team" | "private" | "app" | "direct" | "folder" | "group" | "archive" | "invite";
  role: DriveRole;
  /** Present on direct grants only. Never disclose an ancestor name or id. */
  grant?: string;
  expiresAt?: string;
};
export interface FileAccess {
  role: DriveRole | "none";
  manager: boolean;
  sources: FileAccessSource[];
  without: Record<string, DriveRole | "none">;
}
export interface FileCollision {
  name: string;
  id: string;
  versionId?: string;
  updatedAt: string;
  bytes?: number;
  matches: number;
}
export type HeldSubmission = { id: string; name: string; bytes: number; state: "blocked" | "waiting"; attempts: number; at: string };
export interface FilesReplies {
  quarantine: { engine: "managed" | "basic" | "required"; items: HeldSubmission[] };
  inspectUpload: null;
  index: { inspection: string; status: "name" | "pending" | "text" | "partial"; bytes: number; max: number; ocr: boolean };
  preflight: FileCollision[];
  access: FileAccess;
  updateShare: null;
}
export type FilesReply = FilesReplies[keyof FilesReplies];
/** Set by trusted session code after looking up a member in Accounts. */
export type FilesContext = { memberRole?: DriveCaller["role"] };
