import { z } from "zod";
import { DriveFileId, DriveFolderId, DriveRole } from "./drive.js";

// Directory roles and calculated access come from the authenticated services.
const recipient = z.strictObject({
  userId: z.string().regex(/^usr_[a-zA-Z0-9]{1,64}$/),
  role: DriveRole,
});
export const SharePeopleActions = [
  z.strictObject({
    op: z.literal("sharePeople"),
    id: z.union([DriveFileId, DriveFolderId]),
    recipients: z
      .array(recipient)
      .min(1)
      .max(8)
      .refine((rows) => new Set(rows.map((r) => r.userId)).size === rows.length),
    expiresAt: z.iso.datetime().optional(),
    message: z.string().max(500).optional(),
    confirm: z.strictObject({ expires: z.number().int().positive(), proof: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  }),
] as const;
export type SharePeopleCommand = z.infer<(typeof SharePeopleActions)[number]>;
export type SharePersonResult = z.infer<typeof recipient> & {
  current: DriveRole | "none";
  decision: "share" | "existing" | "direct" | "ceiling";
  ceiling?: DriveRole;
};
export interface SharePeopleReplies {
  sharePeople: {
    status: "review" | "granted" | "unchanged";
    name: string;
    version?: number;
    recipients: SharePersonResult[];
    confirm: NonNullable<SharePeopleCommand["confirm"]>;
  };
}
