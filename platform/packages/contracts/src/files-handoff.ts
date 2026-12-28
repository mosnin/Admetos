import { z } from "zod";
const item = z.string().regex(/^(fil|fld)_[a-zA-Z0-9]{16,40}$/);
const offer = z.string().regex(/^hof_[a-zA-Z0-9]{16,40}$/);
const member = z.string().regex(/^usr_[A-Za-z0-9_]{1,64}$/);
const keep = z.enum(["none", "viewer", "editor"]);
const reason = z.string().trim().max(240);
const offset = z.number().int().min(0).max(1000000).optional();
export const HandoffActions = [
  z.strictObject({ op: z.literal("handoffPreview"), id: item }),
  z.strictObject({
    op: z.literal("offerHandoff"),
    id: item,
    recipient: member,
    former: keep,
    keepLinks: z.boolean(),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  z.strictObject({ op: z.literal("handoffs"), offset }),
  z.strictObject({ op: z.literal("answerHandoff"), id: offer, sender: member.optional(), decision: z.enum(["accept", "decline", "cancel"]) }),
  z.strictObject({ op: z.literal("exitReview"), offset }),
  z.strictObject({
    op: z.literal("exitItems"),
    kind: z.enum(["member", "team"]),
    ref: z.string().regex(/^(usr|tem)_[a-zA-Z0-9_]{1,64}$/),
    offset,
  }),
  z.strictObject({
    op: z.literal("exitSignoff"),
    kind: z.enum(["member", "team"]),
    ref: z.string().regex(/^(usr|tem)_[a-zA-Z0-9_]{1,64}$/),
    at: z.iso.datetime(),
    note: reason,
    reviewed: z.boolean(),
  }),
] as const;
export type HandoffCommand = z.infer<(typeof HandoffActions)[number]>;
export interface HandoffSummary {
  files: number;
  folders: number;
  versions: number;
  bytes: number;
  direct: number;
  inherited: number;
  invitations: number;
  applications: number;
  links: number;
  endLinks: number;
  memory: number;
}
export interface HandoffPreview extends HandoffSummary {
  id: string;
  folder: boolean;
  name: string;
  manager: string;
  digest: string;
  departure: boolean;
}
export interface HandoffOffer extends HandoffSummary {
  id: string;
  target: string;
  name: string;
  folder: boolean;
  from: string;
  to: string;
  incoming: boolean;
  former: "none" | "viewer" | "editor";
  keepLinks: boolean;
  expires: string;
  departure: boolean;
}
export interface ExitRow {
  kind: "team" | "member";
  ref: string;
  at: string;
  files: number;
  folders: number;
  trash: number;
  bytes: number;
  grants: number;
  links: number;
  pending: number;
  apps: number;
  invitations: number;
  signoff?: { by: string; at: string; note: string };
}
export interface HandoffReplies {
  handoffPreview: HandoffPreview;
  offerHandoff: { id: string };
  handoffs: { items: HandoffOffer[]; next?: number; incoming: number };
  answerHandoff: { ok: true };
  exitReview: { items: ExitRow[]; next?: number };
  exitItems: { items: { id: string; name: string; folder: boolean; bytes: number }[]; next?: number };
  exitSignoff: { ok: true };
}
