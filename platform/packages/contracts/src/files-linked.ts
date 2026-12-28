import { z } from "zod";
import type { UniversalKind } from "./objects.js";
const id = z.string().regex(/^lnk_[A-Za-z0-9]{24}$/);
const location = z.string().regex(/^(workspace|private|team:tem_[A-Za-z0-9]{16,40}|fld_[A-Za-z0-9]{16,40})$/);
const reference = z.string().trim().min(1).max(2048);
const proof = z.string().regex(/^[a-f0-9]{64}$/);
const actor = z.strictObject({ workspace: z.string().min(1).max(128), person: z.string().min(1).max(128) });
export const LinkedActions = [
  z.strictObject({ op: z.literal("previewLinked"), actor, location, reference }),
  z.strictObject({ op: z.literal("pinLinked"), actor, location, reference, proof }),
  z.strictObject({ op: z.literal("linkedItems"), location: location.optional(), cursor: id.optional() }),
  z.strictObject({ op: z.literal("openLinked"), actor, id, proof }),
  z.strictObject({ op: z.literal("removeLinked"), actor, id }),
] as const;
export const LinkedCommand = z.discriminatedUnion("op", LinkedActions);
export type LinkedCommand = z.infer<typeof LinkedCommand>;
/** Internal services only. Never returned to the requesting app. */
export interface FileLinkCard {
  urn: string;
  is: UniversalKind;
  title: string;
  event: string;
}
export interface FileLinkTarget {
  app: string;
  url: string;
  epoch: string;
  name: string;
  is: UniversalKind;
}
export interface LinkedDetails {
  name: string;
  provider: string;
  kind: UniversalKind;
  origin: string;
  proof: string;
}
export interface LinkedReplies {
  previewLinked: LinkedDetails;
  pinLinked: { id: string };
  linkedItems: { items: { id: string; target?: LinkedDetails }[]; cursor?: string };
  openLinked: { url: string };
  removeLinked: null;
}
