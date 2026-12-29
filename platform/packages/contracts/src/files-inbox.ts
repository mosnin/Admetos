import { z } from "zod";
import type { DriveRole } from "./drive.js";
const item = z.string().regex(/^(fil|fld)_[a-zA-Z0-9]{16,40}$/);
const user = z.string().regex(/^usr_[a-zA-Z0-9]{1,64}$/);
const invitation = z.string().regex(/^inv_[a-zA-Z0-9]{16,40}$/);
const role = z.enum(["viewer", "commenter", "editor"]);
const note = z.string().trim().max(500);
const expiry = z.iso.datetime();
export const FilesPolicy = z.strictObject({
  external: z.boolean(),
  links: z.boolean(),
  externalEdits: z.boolean(),
  privateStart: z.boolean(),
  visitorCodes: z.boolean().optional(),
});
export type FilesPolicy = z.infer<typeof FilesPolicy>;
export const InboxActions = [
  z.strictObject({ op: z.literal("policy"), value: FilesPolicy.optional() }),
  z.strictObject({ op: z.literal("inbox") }),
  z.strictObject({ op: z.literal("spamInvitations"), before: z.strictObject({ at: z.number().int().nonnegative().safe(), id: invitation }).optional() }),
  z.strictObject({ op: z.literal("invitations"), id: item }),
  z.strictObject({ op: z.literal("invite"), id: item, email: z.email().max(254), role, expiresAt: expiry, note, visitor: z.literal(true).optional() }),
  z.strictObject({ op: z.literal("inviteUpdate"), id: invitation, role, expiresAt: expiry, expected: z.strictObject({role, expiresAt:expiry}).optional() }),
  z.strictObject({
    op: z.literal("inviteDecision"),
    id: invitation,
    action: z.enum(["accept", "decline", "leave", "revoke", "endVisit", "block", "report", "spam", "restore"]),
  }),
  z.strictObject({ op: z.literal("inviteFolder"), id: invitation, folder: item, cursor: z.string().max(80).optional() }),
  z.strictObject({ op: z.literal("unblock"), user }),
  z.strictObject({ op: z.literal("acknowledge"), id: z.string().regex(/^ntc_[a-zA-Z0-9]{16,40}$/) }),
  z.strictObject({ op: z.literal("askAccess"), id: item, role, note }),
  z.strictObject({
    op: z.literal("decideAccess"),
    id: z.string().regex(/^ask_[a-zA-Z0-9]{16,40}$/),
    role: role.nullable(),
    expiresAt: expiry.optional(),
  }),
  z.strictObject({
    op: z.literal("review"),
    id: invitation,
    file: item,
    before: z
      .string()
      .regex(/^msg_[a-zA-Z0-9]{16,40}$/)
      .optional(),
    post: z.strictObject({ version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/), body: z.string().trim().min(1).max(4000) }).optional(),
  }),
] as const;
export type InboxCommand = z.infer<(typeof InboxActions)[number]>;
export interface SharedTarget {
  id: string;
  name: string;
  folder: boolean;
}
export interface FilesInvite {
  visitor?: { url: string; expiresAt: string; verifiedAt?: string };
  id: string;
  role: DriveRole;
  target?: SharedTarget;
  email: string;
  note: string;
  state: "pending" | "accepted" | "revoked" | "declined" | "expired";
  createdAt: string;
  expiresAt: string;
  acceptedAt?: string;
}
export interface FilesInbox {
  verified: boolean;
  incoming: FilesInvite[];
  outgoing: FilesInvite[];
  blocked: { id: string; email: string; reported: boolean }[];
  requests: { id: string; email: string; target: SharedTarget; role: DriveRole; note: string; at: string }[];
  decisions: { id: string; approved: boolean; at: string }[];
  conversations: {
    invitation: string;
    file: string;
    name: string;
    version: string;
    at: string;
    unread: number;
    email: string;
    writable: boolean;
  }[];
  notices: { id: string; target: SharedTarget; at: string; note: string }[];
}
export interface GuestAccess {
  invitation: string;
  role: DriveRole;
  expiresAt: string;
  sender: string;
}
export interface InboxReplies {
  policy: FilesPolicy;
  inbox: FilesInbox;
  spamInvitations: {
    items: { id: string; sender: string; role: DriveRole; moved: string; until: string }[];
    next?: { at: number; id: string };
  };
  invitations: FilesInvite[];
  invite: { id: string; visitor?: { url: string; expiresAt: string } };
  inviteUpdate: null;
  inviteDecision: null;
  inviteFolder: { items: SharedTarget[]; cursor?: string; folder: string };
  unblock: null;
  acknowledge: null;
  askAccess: null;
  decideAccess: null;
  review: { items: { id: string; at: string; body: string; mine: boolean; version: string }[]; more?: boolean };
}
