import { z } from "zod";
const key = z.string().min(1).max(128);
const actor = z.strictObject({ person: key, workspace: key });
const hold = z.string().regex(/^mat_[a-zA-Z0-9]{24}$/);
const version = z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/);
const revision = z.number().int().positive();
const scope = { actor, hold };
const term = z.union([z.literal(30), z.literal(90), z.literal(365)]);
const ids = z
  .array(z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/))
  .min(1)
  .max(100);
const reference = z
  .string()
  .trim()
  .min(3)
  .max(48)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._ -]*$/);
const query = z.string().max(160).trim();
const skip = z.number().int().nonnegative().max(10000000);
const proposal = { actor, reference, days: term, files: ids, add: z.strictObject({ hold, revision }).optional() };
const rights = z.strictObject({ review: z.boolean(), download: z.boolean(), audit: z.boolean() });
export const HoldActions = [
  z.strictObject({ op: z.literal("caseList"), actor, skip: skip.optional() }),
  z.strictObject({ op: z.literal("casePick"), actor, query, skip }),
  z.strictObject({ op: z.literal("casePreview"), ...proposal }),
  z.strictObject({ op: z.literal("caseCreate"), ...proposal, expires: z.number().int().positive(), review: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({
    op: z.literal("caseGrant"),
    ...scope,
    revision,
    user: key,
    permissions: rights.nullable(),
    hours: z.union([z.literal(1), z.literal(8), z.literal(24)]),
  }),
  z.strictObject({
    op: z.literal("caseDecision"),
    ...scope,
    revision,
    action: z.enum(["request", "keep", "release", "extend"]),
    days: term.optional(),
  }),
  z.strictObject({
    op: z.literal("caseFind"),
    ...scope,
    query,
    body: z.boolean(),
    from: z.iso.date().optional(),
    through: z.iso.date().optional(),
    by: key.optional(),
    skip,
  }),
  z.strictObject({ op: z.literal("caseAudit"), ...scope, skip }),
  z.strictObject({ op: z.literal("caseExport"), ...scope, versions: z.array(version).min(1).max(20) }),
] as const;
export type HoldCommand = z.infer<(typeof HoldActions)[number]>;
export type HoldTerm = z.infer<typeof term>;
export type HoldRights = z.infer<typeof rights>;
export type HoldGrant = { user: string; by: string; expires: string; permissions: HoldRights };
export type HoldCase = {
  id: string;
  reference: string;
  owner: string;
  files: number;
  created: string;
  until: string;
  revision: number;
  closed?: string;
  request?: { by: string; expires: string };
  grants: HoldGrant[];
  can: HoldRights;
};
export type HoldIndex = { enabled: boolean; owner: boolean; cases: HoldCase[]; more: boolean };
export type HoldItem = { id: string; name: string; space: "team" | "workspace"; trashed: boolean; bytes: number; versions: number };
export type HoldPreview = { items: HoldItem[]; until: string; versions: number; bytes: number; expires: number; review: string };
export type HeldVersion = {
  id: string;
  file: string;
  initialName: string;
  name: string;
  version: number;
  bytes: number;
  mediaType: string;
  sha256: string;
  created: string;
  author: string;
  source: string;
  trashed: boolean;
  current: boolean;
  snippet?: string;
};
export type HoldEvents = {
  rows: { id: string; at: string; action: string; actor: string; facts: Record<string, string | number | null> }[];
  more: boolean;
};
export type HoldResults = { rows: HeldVersion[]; next?: number; scanned: number; unsearched: number };
export type HoldExport = { id: string; expires: string; bytes: number; count: number; single: boolean };
export const HeldArchive = z.strictObject({ ticket: z.string().regex(/^xpt_[a-zA-Z0-9]{24}$/), format: z.enum(["zip", "item", "manifest"]) });
export type HeldArchive = z.infer<typeof HeldArchive>;
export interface HoldReplies {
  caseList: HoldIndex;
  casePick: { items: HoldItem[]; more: boolean };
  casePreview: HoldPreview;
  caseCreate: HoldCase;
  caseGrant: HoldCase;
  caseDecision: HoldCase;
  caseFind: HoldResults;
  caseAudit: HoldEvents;
  caseExport: HoldExport;
}
