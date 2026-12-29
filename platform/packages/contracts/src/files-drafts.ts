import { z } from "zod";

const id = z.string().regex(/^drf_[a-f0-9]{32}$/);
const revision = z.number().int().nonnegative().max(1_000_000);
const target = z.strictObject({
  file: z.string().regex(/^fil_[A-Za-z0-9]{16,40}$/),
  version: z.string().regex(/^ver_[A-Za-z0-9]{16,40}$/),
});
export const FilesDraft = z.strictObject({
  id,
  revision,
  mode: z.enum(["text", "markdown", "code", "table"]),
  editor: z.enum(["workbook", "writer", "slides"]).optional(),
  name: z.string().max(255),
  source: target.optional(),
  imported: z.enum(["text", "sheet"]).optional(),
  space: z.string().regex(/^(workspace|private|team:tem_[A-Za-z0-9]{1,64})$/),
  folder: z
    .string()
    .regex(/^fld_[A-Za-z0-9]{16,40}$/)
    .nullable(),
});
export type FilesDraft = z.infer<typeof FilesDraft>;
export type DraftSummary = FilesDraft & { bytes: number; updated: string; expires: string; changed: boolean };
export type UnavailableDraft = Pick<DraftSummary, "id" | "revision" | "bytes" | "updated" | "expires">;
export type DraftStorage = {
  available: DraftSummary[];
  unavailable: UnavailableDraft[];
  limit: number;
  maxBytes: number;
  maxItems: number;
};
export const DraftActions = [
  z.strictObject({ op: z.literal("draftStorage") }),
  z.strictObject({ op: z.literal("drafts") }),
  z.strictObject({ op: z.literal("readDraft"), id, revision }),
  z.strictObject({ op: z.literal("discardDraft"), id, revision }),
  z.strictObject({
    op: z.literal("saveDraft"),
    actor: z.strictObject({ workspace: z.string().min(1).max(140), person: z.string().min(1).max(140) }),
    draft: FilesDraft,
    text: z.string().max(9 * 1024 * 1024),
  }),
] as const;
export interface DraftReplies {
  drafts: DraftSummary[];
  draftStorage: DraftStorage;
  readDraft: DraftSummary & { text: string };
  discardDraft: null;
  saveDraft: DraftSummary;
}
