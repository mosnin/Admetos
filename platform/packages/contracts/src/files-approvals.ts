import { z } from "zod";

const id = z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/);
const ref = { id, version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/) };
const user = z.string().regex(/^usr_[a-zA-Z0-9]{1,64}$/);
const request = z.string().regex(/^apr_[a-f0-9]{32}$/);
const note = z
  .string()
  .trim()
  .max(1000)
  .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/);
export const ApprovalActions = [
  z.strictObject({ op: z.literal("approvals"), id, before: request.optional() }),
  z.strictObject({
    op: z.literal("approvalQueue"),
    view: z.enum(["mine", "sent", "closed"]),
    offset: z.number().int().min(0).max(1000000).optional(),
  }),
  z.strictObject({ op: z.literal("requestApproval"), ...ref, reviewers: z.array(user).min(1).max(10), due: z.iso.datetime(), note }),
  z.strictObject({ op: z.literal("decideApproval"), ...ref, request, decision: z.enum(["approve", "changes"]), comment: note }),
  z.strictObject({ op: z.literal("cancelApproval"), ...ref, request, retire: z.boolean().optional() }),
  z.strictObject({
    op: z.literal("lockContent"),
    ...ref,
    mode: z.enum(["freeze", "checkout"]),
    reason: note.min(1).max(250),
    hours: z.number().int().min(1).max(72).optional(),
  }),
  z.strictObject({ op: z.literal("unlockContent"), ...ref, token: z.string().regex(/^lck_[a-f0-9]{32}$/) }),
] as const;
export type ApprovalCommand = z.infer<(typeof ApprovalActions)[number]>;
export interface FileLock {
  token: string;
  mode: "freeze" | "checkout";
  holder: string;
  reason: string;
  since: string;
  expires?: string;
  mine: boolean;
  canRelease: boolean;
}
export interface FileApproval {
  id: string;
  version: string;
  number: number;
  requester: string;
  note: string;
  state: "pending" | "approved" | "changes" | "canceled" | "superseded" | "expired" | "retired";
  created: string;
  due: string;
  reviewers: { user: string; decision?: "approve" | "changes"; at?: string; comment?: string }[];
  mayVote: boolean;
  mayCancel: boolean;
  mayRetire: boolean;
}
export interface FileApprovals {
  version: string;
  manager: boolean;
  writable: boolean;
  lock?: FileLock;
  requests: FileApproval[];
  next?: string;
}
export interface ApprovalReplies {
  approvals: FileApprovals;
  approvalQueue: { items: { file: string; name: string; review: FileApproval }[]; next?: number };
  requestApproval: { id: string };
  decideApproval: null;
  cancelApproval: null;
  lockContent: null;
  unlockContent: null;
}
