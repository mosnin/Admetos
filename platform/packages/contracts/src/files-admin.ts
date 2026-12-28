import { z } from "zod";
import type { DriveActivity } from "./drive.js";
const item = z.string().regex(/^(fil|fld)_[a-zA-Z0-9]{16,40}$/);
const cursor = z
  .string()
  .regex(/^\d{1,16}\.[a-z]{3}_[a-zA-Z0-9]{8,40}$/)
  .optional();
const channel = z.enum(["link", "request", "invitation", "workspace", "app"]);
const ref = z.string().regex(/^[a-z]{3}_[a-zA-Z0-9]{16,40}$/);
export const AuditFilter = z.strictObject({
  from: z.iso.datetime().optional(),
  before: z.iso.datetime().optional(),
  kind: z.enum(["user", "agent", "app", "link", "system"]).optional(),
  actor: z
    .string()
    .regex(/^[a-zA-Z0-9_.:@-]{1,120}$/)
    .optional(),
  action: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._-]{1,80}$/)
    .optional(),
  target: item.optional(),
  product: z
    .string()
    .regex(/^[a-zA-Z0-9._-]{1,100}$/)
    .optional(),
});
export type AuditFilter = z.infer<typeof AuditFilter>;
export const AdminActions = [
  z.strictObject({ op: z.literal("audit"), filter: AuditFilter, cursor }),
  z.strictObject({ op: z.literal("register"), channel: channel.optional(), cursor, scope: z.enum(["workspace", "mine"]) }),
  z.strictObject({
    op: z.literal("closeExposure"),
    id: ref,
    channel,
    target: item,
    role: z.string().max(16),
    expires: z.iso.datetime().nullable(),
  }),
  z.strictObject({ op: z.literal("exposure"), ids: z.array(item).min(1).max(100) }),
] as const;
export type AdminCommand = z.infer<(typeof AdminActions)[number]>;
export type ExposureChannel = z.infer<typeof channel>;
export interface ExternalRecord {
  id: string;
  channel: ExposureChannel;
  target: string;
  name: string;
  folder: boolean;
  actor: string;
  role: string;
  created: string;
  expires: string | null;
  pending?: boolean;
  paused?: boolean;
  canRevoke: boolean;
  product?: string;
  capacity?: { used: number; limit: number; bytes: number; limitBytes: number | null };
}
export interface ExposureBadge {
  channel: ExposureChannel;
  inherited: boolean;
  expires: string | null;
}
export interface AuditEvent extends DriveActivity {
  product?: string;
  context?: string[];
}
export interface AdminReplies {
  audit: { items: AuditEvent[]; cursor: string | null };
  register: { items: ExternalRecord[]; cursor: string | null };
  closeExposure: { ok: true };
  exposure: Record<string, ExposureBadge[]>;
}
