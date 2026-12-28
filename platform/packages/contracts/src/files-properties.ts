import { z } from "zod";

const grant = z.string().regex(/^fga_[a-z0-9]{32}$/);
const key = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_ .-]{0,47}$/)
  .refine((n) => n.trim() === n);
const value = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/);
const field = z.strictObject({ key, value, visibility: z.enum(["app", "owner"]) });
export type SelectionField = z.infer<typeof field>;

export const SetSelectionProperties = z.strictObject({
  versionId: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/),
  revision: z.number().int().min(0),
  fields: z
    .array(field)
    .max(16)
    .refine((rows) => new Set(rows.map((f) => f.key)).size === rows.length, "A key can occur only once")
    .refine((rows) => new TextEncoder().encode(JSON.stringify(rows)).length <= 4096, "At most 4 KiB of properties per selection"),
});
export type SetSelectionProperties = z.infer<typeof SetSelectionProperties>;
export interface SelectionProperties extends SetSelectionProperties {
  /** True if the file changed after the app last set these fields. */
  previousVersion: boolean;
}
export const FindSelectionProperties = z.strictObject({ grants: z.array(grant).min(1).max(16), key, value });
export type FindSelectionProperties = z.infer<typeof FindSelectionProperties>;
export const PropertyActions = [z.strictObject({ op: z.literal("appDetails"), grant })] as const;
export type PropertyCommand = z.infer<(typeof PropertyActions)[number]>;
export interface PropertyReplies {
  appDetails: { previousVersion: boolean; fields: Pick<SelectionField, "key" | "value">[] };
}
