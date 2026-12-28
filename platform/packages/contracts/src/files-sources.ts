import { z } from "zod";
const file = z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/);
const version = z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/);
const offset = z.number().int().min(0).max(1000000).optional();
export const SourceActions = [
  z.strictObject({ op: z.literal("seen"), id: file, version }),
  z.strictObject({ op: z.literal("sourceCheck"), collection: z.string().regex(/^col_[a-zA-Z0-9]{16,40}$/), offset }),
  z.strictObject({ op: z.literal("catchUp"), offset }),
  z.strictObject({
    op: z.literal("evidence"),
    files: z
      .array(z.strictObject({ id: file, version }))
      .min(1)
      .max(10),
    mode: z.enum(["question", "highlights"]),
    question: z.string().trim().max(320),
  }),
] as const;
export type SourceCommand = z.infer<(typeof SourceActions)[number]>;
export interface SourcePassage {
  quote: string;
  line?: number;
  trackRevision?: number;
  language?: string;
  timeMs?: number;
}
export interface CitedFile {
  id: string;
  name: string;
  version: string;
  number: number;
  kind: "text" | "extracted" | "captions" | "unreadable";
  partial: boolean;
  passages: SourcePassage[];
}
export interface CatchUpItem {
  id: string;
  name: string;
  version: string;
  number: number;
  latest: string;
  note?: string;
  opened: string;
  seenNumber: number;
  seenVersion?: string;
}
export interface SourceReplies {
  seen: { ok: true };
  evidence: { sources: CitedFile[]; excluded: number; characters: number };
  catchUp: { items: CatchUpItem[]; next?: number };
  sourceCheck: { checked: number; next?: number; unavailable: string[] };
}
