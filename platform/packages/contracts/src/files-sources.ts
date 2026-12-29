import { z } from "zod";
import { captionStamp } from "./files-reader.js";
import type { FileTextLocation } from "./drive.js";
const file = z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/);
const version = z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/);
const offset = z.number().int().min(0).max(1000000).optional();
const subject = z.string().min(1).max(150);
const selected = z
  .array(z.strictObject({ id: file, version }))
  .min(1)
  .max(10);
const citationTrack = z.strictObject({
  language: z.string().regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/),
  revision: z.number().int().positive().max(1000001),
  stamp: captionStamp,
});
export const CitationRefs = z
  .array(z.strictObject({ id: file, version, tracks: z.array(citationTrack).min(1).max(6).optional() }))
  .min(1)
  .max(10);
export type CitationRefs = z.infer<typeof CitationRefs>;
const actor = z.strictObject({ person: subject, workspace: subject });
export const SourceActions = [
  z.strictObject({ op: z.literal("sourceAccess"), files: CitationRefs, actor }),
  z.strictObject({ op: z.literal("visualInfo") }),
  z.strictObject({ op: z.literal("seen"), id: file, version }),
  z.strictObject({ op: z.literal("sourceCheck"), collection: z.string().regex(/^col_[a-zA-Z0-9]{16,40}$/), offset }),
  z.strictObject({ op: z.literal("catchUp"), offset }),
  z.strictObject({
    op: z.literal("evidence"),
    files: selected,
    actor: actor.optional(),
    topic: z.string().trim().min(1).max(320).optional(),
    mode: z.enum(["question", "highlights"]),
    question: z.string().trim().max(320),
    visual: z
      .strictObject({
        id: file,
        version,
        consent: z.literal(true),
        objects: z.literal(true).optional(),
        person: subject,
        workspace: subject,
      })
      .optional(),
  }),
] as const;
export type SourceCommand = z.infer<(typeof SourceActions)[number]>;
export interface SourcePassage {
  quote: string;
  /** A model observation, kept separate from verbatim quotations. */
  detection?: { label: string; score: number; position: string; color?: string };
  /** UTF-8 offsets within one immutable revision, used for paged readers. */
  bytes?: { offset: number; length: number };
  location?: FileTextLocation;
  line?: number;
  trackRevision?: number;
  trackStamp?: string;
  language?: string;
  timeMs?: number;
  endMs?: number;
  area?: { x: number; y: number; width: number; height: number };
}
export interface CitedFile {
  id: string;
  name: string;
  version: string;
  number: number;
  kind: "text" | "extracted" | "captions" | "unreadable";
  visual?: { samples: number; video: boolean; unavailable?: true; objects?: true };
  partial: boolean;
  coverage?: { read: number; total: number };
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
  sourceAccess: { allowed: string[] };
  visualInfo: {
    available: boolean;
    objects?: true;
    budget?: { remaining: number; limit: number; resetAt: number; resetInMs: number };
  };
  seen: { ok: true };
  evidence: { sources: CitedFile[]; excluded: number; characters: number };
  catchUp: { items: CatchUpItem[]; next?: number };
  sourceCheck: { checked: number; next?: number; unavailable: string[] };
}
