import { z } from "zod";
import type { DriveCaller, DriveResult } from "./drive.js";

export const DesktopId = z.string().regex(/^mnt_[A-Za-z0-9_-]{24}$/);
const actor = z.strictObject({ workspace: z.string().min(1).max(128), person: z.string().min(1).max(128) });
export const DesktopAction = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("status") }),
  z.strictObject({ op: z.literal("policy"), actor, enabled: z.boolean(), revision: z.number().int().nonnegative() }),
  z.strictObject({ op: z.literal("disconnect"), actor, id: DesktopId }),
  z.strictObject({
    op: z.literal("connect"),
    actor,
    root: z.string().regex(/^fld_[A-Za-z0-9]{16,40}$/),
    label: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/),
    hours: z.union([z.literal(1), z.literal(8), z.literal(24)]),
    confirmed: z.literal(true),
  }),
]);
export type DesktopAction = z.infer<typeof DesktopAction>;
export interface DesktopConnection {
  id: string;
  label: string;
  user: string;
  created: string;
  expires: string;
  current: boolean;
  state?: "active" | "denied" | "missing" | "large" | "unavailable";
  checked?: string;
}
export interface DesktopSummary {
  available: boolean;
  enabled: boolean;
  allowed: boolean;
  manager: boolean;
  revision: number;
  connections: DesktopConnection[];
}
export interface DesktopStatus extends DesktopSummary {
  /** Returned once, on connect only. Never store in browser persistence. */
  setup?: { id: string; url: string; username: string; password: string; expires: string };
}

// Private Web to Files RPC. A desktop password cannot authorize any other method.
export type DesktopIdentity = { id: string; digest: string };
export type DesktopSetup = DesktopIdentity & { ticket: string };
export type DesktopRequest = DesktopIdentity & {
  segments: string[];
  method: "GET" | "HEAD" | "PROPFIND";
  depth: 0 | 1;
  body?: string;
  range?: string;
  match?: string;
  noneMatch?: string;
  ifRange?: string;
  modifiedSince?: string;
};
export interface DesktopAuthority {
  desktopManage(c: DriveCaller, action: DesktopAction, setup?: DesktopSetup): Promise<DriveResult<DesktopSummary>>;
  desktopLookup(identity: DesktopIdentity, source: string): Promise<DriveResult<string>>;
  desktopRead(c: DriveCaller, request: DesktopRequest): Promise<DriveResult<Response>>;
}
