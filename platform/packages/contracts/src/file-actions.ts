import { z } from "zod";
import type { DriveCaller, DriveRole } from "./drive.js";

/** The session worker and Files use the same closed command language. Never
 * accept an actor, workspace role, storage key or caller-supplied authority. */
const item = z.string().regex(/^(?:fil|fld)_[a-zA-Z0-9]{16,40}$/);
const user = z.string().regex(/^usr_[a-zA-Z0-9]{1,64}$/);
const role = z.enum(["viewer", "commenter", "editor"]);
export const FilesCommand = z.discriminatedUnion("op", [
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
export interface FilesReplies {
  access: FileAccess;
  updateShare: null;
}
export type FilesReply = FilesReplies[keyof FilesReplies];
/** Set by trusted session code after looking up a member in Accounts. */
export type FilesContext = { memberRole?: DriveCaller["role"] };
