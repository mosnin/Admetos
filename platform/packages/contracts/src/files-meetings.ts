import { z } from "zod";

// A calendar picker is a single, explicit day read. No provider arguments,
// raw page cursors, query strings, attachment data or write actions cross it.
const ref = z.string().regex(/^[0-9a-f]{64}$/);
export const FileMeetingDay = z
  .strictObject({
    from: z.iso.datetime(),
    until: z.iso.datetime(),
    consent: z.literal("primary-calendar-day"),
    pick: ref.optional(),
  })
  .refine((v) => {
    const hours = (Date.parse(v.until) - Date.parse(v.from)) / 3600000;
    return hours >= 20 && hours <= 26;
  });
export type FileMeetingDay = z.infer<typeof FileMeetingDay>;
export const FileMeetingLookup = z.strictObject({
  connection: z.string().regex(/^con_[0-9a-z]{26}$/),
  day: FileMeetingDay,
});
export type FileMeetingLookup = z.infer<typeof FileMeetingLookup>;
const summary = z.strictObject({
  ref,
  title: z
    .string()
    .min(1)
    .max(130)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  start: z.union([z.iso.date(), z.iso.datetime({ offset: true })]),
  count: z.number().int().min(1).max(100),
});
export const FileMeetingReply = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("meetings"),
    meetings: z.array(summary).max(100),
    truncated: z.boolean(),
    skipped: z.number().int().min(0).max(100),
  }),
  z.strictObject({
    kind: z.literal("attendees"),
    meeting: summary,
    attendees: z.array(z.email().max(254)).min(1).max(100),
    ignored: z.number().int().min(0).max(100),
  }),
]);
export type FileMeetingReply = z.infer<typeof FileMeetingReply>;

// Each boundary enforces the selected response shape before forwarding it.
// An overbroad upstream response must not become a guest directory.
export function fileMeetingReply(day: FileMeetingDay, input: unknown): FileMeetingReply | null {
  const result = FileMeetingReply.safeParse(input);
  if (!result.success) return null;
  const value = result.data;
  if (value.kind === "meetings")
    return !day.pick && value.meetings.length === new Set(value.meetings.map((v) => v.ref)).size ? value : null;
  return value.meeting.ref === day.pick &&
    value.meeting.count === value.attendees.length &&
    new Set(value.attendees.map((v) => v.toLowerCase())).size === value.attendees.length
    ? value
    : null;
}
