import { z } from "zod";

const folder = z.string().regex(/^fld_[a-zA-Z0-9]{16,40}$/);
const request = z.string().regex(/^shr_[a-zA-Z0-9]{16,40}$/);
const when = z.number().int().nonnegative().safe();

export const ReceiptActions = [
  z.strictObject({ op: z.literal("uploadLinks"), folder, before: z.strictObject({ at: when, id: request }).optional() }),
  z.strictObject({
    op: z.literal("uploadReceipts"),
    folder,
    request,
    before: z.strictObject({ at: when, id: z.string().regex(/^[a-f0-9]{24}$/) }).optional(),
  }),
] as const;
export type ReceiptCommand = z.infer<(typeof ReceiptActions)[number]>;
export type ReceiptCursor = { at: number; id: string };
export type UploadLinkReview = {
  id: string;
  created: string;
  expires: string;
  mine: boolean;
  state: "open" | "full" | "closed" | "expired" | "paused";
  maxFiles: number;
  maxBytes: number;
  remainingFiles: number;
  remainingBytes: number;
  reservedFiles: number;
  reservedBytes: number;
  received: number;
  receivedBytes: number;
  blocked: number;
  note?: string;
};
export type FileReceipt = {
  at: string;
  bytes: number;
  result: "delivered" | "blocked" | "unavailable";
  file?: { id: string; name: string };
};
export interface ReceiptReplies {
  uploadLinks: { items: UploadLinkReview[]; next?: ReceiptCursor };
  uploadReceipts: { request: UploadLinkReview; items: FileReceipt[]; next?: ReceiptCursor };
}
