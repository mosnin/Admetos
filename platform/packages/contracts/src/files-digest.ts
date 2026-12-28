import { z } from "zod";

const hour = z.number().int().min(0).max(23);
export const DigestSettings = z.strictObject({
  frequency: z.enum(["hourly", "daily", "weekly"]),
  hour,
  zone: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9_+\-/]+$/),
  quiet: z.strictObject({ from: hour, to: hour }).nullable(),
  shares: z.boolean(),
  requests: z.boolean(),
  reviews: z.boolean(),
  storage: z.boolean().optional(),
});
export type DigestSettings = z.infer<typeof DigestSettings>;
export const DigestActions = [
  z.strictObject({ op: z.literal("digest"), open: z.boolean().optional() }),
  z.strictObject({ op: z.literal("digestSettings"), settings: DigestSettings.nullable(), revision: z.string().uuid().nullable() }),
  z.strictObject({ op: z.literal("digestRead"), delivery: z.string().uuid() }),
] as const;
export type DigestCommand = z.infer<(typeof DigestActions)[number]>;
export type DigestEntry = {
  kind: "share" | "invite" | "request" | "decision" | "review" | "approval" | "read" | "signature" | "budget";
  at: string;
  name?: string;
  file?: string;
  due?: string;
};
export interface FileDigest {
  revision: string | null;
  settings: DigestSettings | null;
  unread: number;
  quiet?: boolean;
  deliveredAt?: string;
  delivery?: string;
  /** Returned only when opened, after checking current access. */
  entries?: DigestEntry[];
}
export interface DigestReplies {
  digest: FileDigest;
  digestSettings: FileDigest;
  digestRead: FileDigest;
}
