import { z } from "zod";

const actor = z.strictObject({ workspace: z.string().min(1).max(128), person: z.string().min(1).max(128) });
const id = z.string().regex(/^cpx_[A-Za-z0-9]{24}$/);
const code = z
  .string()
  .trim()
  .regex(/^acf_[A-Za-z0-9]{32}$/);
const destination = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("personal"), email: z.email().max(254) }),
  z.strictObject({ kind: z.literal("workspace"), workspace: z.string().regex(/^org_[a-zA-Z0-9_-]{2,80}$/) }),
]);
export const AccountCopyActions = [
  z.strictObject({ op: z.literal("accountCopies"), actor }),
  z.strictObject({
    op: z.literal("offerCopy"),
    actor,
    file: z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/),
    version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/),
    destination,
  }),
  z.strictObject({ op: z.literal("cancelCopy"), actor, id }),
  z.strictObject({ op: z.literal("reviewCopy"), actor, code }),
  z.strictObject({ op: z.literal("receiveCopy"), actor, code, review: z.string().regex(/^[a-f0-9]{64}$/) }),
] as const;
export type AccountCopyCommand = z.infer<(typeof AccountCopyActions)[number]>;
export type CopyDestination = z.infer<typeof destination>;
export type CopyStatus = {
  allowed: boolean;
  verified: boolean;
  sent: { id: string; name?: string; workspace?: string; expires: string }[];
  receiving: { id: string; name: string; expires: string }[];
};
export type CopyReview = {
  id: string;
  review: string;
  name: string;
  sender: string;
  email: string;
  bytes: number;
  mediaType: string;
  expires: string;
  destination: "workspace" | "private";
  available: number;
  maxBytes: number;
  transferred: number;
  included: number;
  microsPerGiBMonth: number;
};
export type CopyProgress = { transferred: number; file?: string };
export interface AccountCopyReplies {
  accountCopies: CopyStatus;
  offerCopy: { id: string; code: string; expires: string; sender: string };
  cancelCopy: { ok: true };
  reviewCopy: CopyReview;
  receiveCopy: CopyProgress;
}
