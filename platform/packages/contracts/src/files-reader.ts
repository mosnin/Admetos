import { z } from "zod";
const ref = { id: z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/), version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/) };
const seconds = z.number().int().min(0).max(604800000);
const code = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/);
const revision = z.number().int().nonnegative().max(1_000_000);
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
  cues: SubtitleCue[];
}
export type Rendition = "paper" | "mobile";
export const ReaderActions = [
  z.strictObject({ op: z.literal("rendition"), ...ref, format: z.enum(["paper", "mobile"]), prepare: z.boolean().optional() }),
  z.strictObject({ op: z.literal("position"), ...ref, position: target.nullable().optional() }),
  z.strictObject({ op: z.literal("captions"), ...ref }),
  z.strictObject({
    op: z.literal("updateTrack"),
    ...ref,
    language: code,
    revision,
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
  rendition: { state: "available" | "working" | "ready" | "unavailable"; bytes?: number };
  position: ReaderPosition | null;
  captions: CaptionTrack[];
  updateTrack: CaptionTrack | null;
}
