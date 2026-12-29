import { z } from "zod";
const ref = { id: z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/), version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/) };
const seconds = z.number().int().min(0).max(604800000);
const code = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/);
const revision = z.number().int().nonnegative().max(1_000_000);
export const captionStamp = z.string().regex(/^(legacy|[0-9a-f]{32})$/);
const cue = z.strictObject({
  start: seconds,
  end: seconds,
  text: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+$/),
});
const target = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("page"), value: z.number().int().min(1).max(999999) }),
  z.strictObject({ kind: z.literal("time"), value: seconds }),
]);
export type ReaderPosition = z.infer<typeof target>;
export type SubtitleCue = z.infer<typeof cue>;
export interface CaptionTrack {
  language: string;
  label: string;
  revision: number;
  /** Present on every saved track. Drafts have no stamp. */
  stamp?: string;
  cues: SubtitleCue[];
}
export const renditionFormat = z.enum(["paper", "mobile", "compact", "photo"]);
export type Rendition = z.infer<typeof renditionFormat>;
export const speechLanguages = [
  "en",
  "es",
  "fr",
  "de",
  "pt",
  "it",
  "nl",
  "ja",
  "ko",
  "zh",
  "hi",
  "ar",
  "ru",
  "pl",
  "tr",
  "uk",
  "sv",
] as const;
export type SpeechLanguage = (typeof speechLanguages)[number];
export const SpeechCues = z
  .array(cue)
  .min(1)
  .max(1600)
  .refine((lines) =>
    lines.every(
      (c, i) =>
        c.start < c.end && c.end <= 240000 && (!i || lines[i - 1]!.end <= c.start) && !/[\r\n\u202a-\u202e\u2066-\u2069]|-->/.test(c.text),
    ),
  );
export const ReaderActions = [
  z.strictObject({ op: z.literal("speechInfo"), ...ref }),
  z.strictObject({
    op: z.literal("transcribe"),
    ...ref,
    actor: z.strictObject({ workspace: z.string().min(1).max(128), person: z.string().min(1).max(128) }),
    language: z.enum(speechLanguages),
    consent: z.literal(true),
  }),
  z.strictObject({ op: z.literal("rendition"), ...ref, format: renditionFormat, prepare: z.boolean().optional() }),
  z.strictObject({
    op: z.literal("exportPreview"),
    ...ref,
    target: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("layout") }),
      z.strictObject({ kind: z.literal("captions"), language: code, revision: revision.positive(), stamp: captionStamp }),
    ]),
  }),
  z.strictObject({ op: z.literal("position"), ...ref, position: target.nullable().optional() }),
  z.strictObject({ op: z.literal("captions"), ...ref }),
  z.strictObject({
    op: z.literal("updateTrack"),
    ...ref,
    language: code,
    revision,
    stamp: captionStamp.optional(),
    track: z
      .strictObject({
        label: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .regex(/^[^\u0000-\u001f\u007f]+$/),
        cues: z.array(cue).min(1).max(4000),
      })
      .nullable(),
  }),
] as const;
export interface ReaderReplies {
  speechInfo: { languages: SpeechLanguage[] };
  transcribe: SubtitleCue[];
  rendition: { state: "available" | "working" | "ready" | "unavailable"; bytes?: number };
  exportPreview: { ok: true };
  position: ReaderPosition | null;
  captions: CaptionTrack[];
  updateTrack: CaptionTrack | null;
}
