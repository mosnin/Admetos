import { z } from "zod";

// Each room belongs to one immutable revision. A ticket is specific to one
// participant and distinct from the tab identifier revealed to other editors.
const ref = {
  id: z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/),
  version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/),
};
const uuid = z.string().uuid();
const auth = { ...ref, ticket: uuid };
const offset = z.number().int().min(0).max(1000000);
const kind = z.enum(["document", "workbook", "presentation"]);
const place = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("document"), anchor: offset, head: offset }),
  z.strictObject({ kind: z.literal("workbook"), sheet: offset.max(11), row: offset.max(1999), column: offset.max(63) }),
  z.strictObject({ kind: z.literal("presentation"), page: offset.max(59), layer: offset.max(39).optional() }),
]);
export const COEDIT_MAX_EDIT = 6 * 1024 * 1024;
export const CoeditActions = [
  z.strictObject({ op: z.literal("coJoin"), ...ref, kind, base: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({
    op: z.literal("coSync"),
    ...auth,
    at: offset,
    place: place.optional(),
    // One atomic editor transaction or a batch of document steps. The
    // receiver replays only after validating against the native schema.
    edit: z.string().min(3).max(COEDIT_MAX_EDIT).optional(),
    pending: z.boolean(),
  }),
  z.strictObject({ op: z.literal("coFreeze"), ...auth, at: offset }),
  z.strictObject({ op: z.literal("coFinish"), ...auth, lease: uuid, published: ref.version.optional() }),
  z.strictObject({ op: z.literal("coLeave"), ...auth }),
] as const;
export type CoeditCommand = z.infer<(typeof CoeditActions)[number]>;
export type CoeditKind = z.infer<typeof kind>;
export type CoeditPlace = z.infer<typeof place>;
export type Coeditor = { tab: string; user: string; place?: CoeditPlace; pending: boolean };
export type CoeditBatch = { tab: string; edit: string };
export type CoeditPage = { state: "open"; at: number; more: boolean; publishing: boolean; batches: CoeditBatch[]; peers: Coeditor[] };
export interface CoeditReplies {
  coJoin: { ticket: string; tab: string };
  coSync: CoeditPage | { state: "changed" | "closed" };
  coFreeze: { lease: string };
  coFinish: { ok: true };
  coLeave: { ok: true };
}
