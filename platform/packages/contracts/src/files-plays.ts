import { z } from "zod";
import { DriveFileId, DriveVersionId } from "./drive.js";
const ref = { id: DriveFileId, version: DriveVersionId };
const change = {
  ...ref,
  actor: z.strictObject({ workspace: z.string().min(1).max(128), person: z.string().min(1).max(128) }),
  revision: z
    .number()
    .int()
    .nonnegative()
    .max(2 ** 31 - 1),
};
const limit = z.union([z.literal(0), z.literal(7), z.literal(30)]);
export const PlayActions = [
  z.strictObject({ op: z.literal("playInfo"), ...ref }),
  z.strictObject({ op: z.literal("playSettings"), ...change, days: limit }),
  z.strictObject({ op: z.literal("playConsent"), ...change, include: z.boolean(), day: z.number().int().nonnegative() }),
] as const;
export type PlayCommand = z.infer<(typeof PlayActions)[number]>;
export interface PlaySettings {
  revision: number;
  manager: boolean;
  days: 0 | 7 | 30;
  day: number;
  included: boolean;
  /** Only days with at least three voluntary participants, only for managers. */
  report?: { day: number; count: number }[];
}
export interface PlayReplies {
  playInfo: PlaySettings | null;
  playSettings: PlaySettings;
  playConsent: PlaySettings;
}
