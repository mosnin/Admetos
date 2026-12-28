import { z } from "zod";
const id = z.string().regex(/^fil_[A-Za-z0-9]{16,40}$/);
const version = z.string().regex(/^ver_[A-Za-z0-9]{16,40}$/);
const record = z.string().regex(/^rcd_[A-Za-z0-9]{24}$/);
const user = z.string().regex(/^usr_[A-Za-z0-9]{1,64}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const note = z
  .string()
  .trim()
  .max(500)
  .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/);
const decision = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("decline") }),
  z.strictObject({ type: z.literal("read"), agree: z.literal(true) }),
  z.strictObject({
    type: z.literal("signature"),
    agree: z.literal(true),
    digest,
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]*$/)
      .regex(/[\p{L}]/u),
  }),
]);
const ref = { id, record, version };
export const RecordActions = [
  z.strictObject({
    op: z.literal("recordQueue"),
    view: z.enum(["mine", "sent", "closed"]),
    offset: z.number().int().min(0).max(1000000).optional(),
  }),
  z.strictObject({ op: z.literal("documentRecords"), id, before: record.optional(), focus: record.optional() }),
  z.strictObject({
    op: z.literal("requestRecord"),
    id,
    version,
    kind: z.enum(["read", "signature"]),
    recipients: z.array(user).min(1).max(10),
    note,
    due: z.iso.datetime(),
  }),
  z.strictObject({ op: z.literal("prepareRecord"), ...ref }),
  z.strictObject({ op: z.literal("answerRecord"), ...ref, token: z.string().regex(/^[A-Za-z0-9]{40}$/), decision }),
  z.strictObject({ op: z.literal("cancelRecord"), ...ref }),
  z.strictObject({ op: z.literal("exportRecord"), ...ref }),
  z.strictObject({ op: z.literal("verifyRecord"), ...ref, certificate: digest, original: digest }),
] as const;
export type RecordCommand = z.infer<(typeof RecordActions)[number]>;
export interface DocumentRecord {
  id: string;
  file: string;
  requester: string;
  created: string;
  due: string;
  kind: "read" | "signature";
  state: "pending" | "completed" | "declined" | "canceled" | "superseded" | "expired";
  name: string;
  version: string;
  number: number;
  note: string;
  bytes: number;
  sha256?: string;
  expires?: string;
  recipients: { user: string; decision?: "decline" | "read" | "signature"; at?: string }[];
  mine: boolean;
  mayCancel: boolean;
  mayExport: boolean;
}
export type RecordChallenge = { token: string; email?: string; statement: string; expires: string };
export type ConsentPacket = { certificate: string; digest: string; original: string };
export interface RecordReplies {
  recordQueue: { items: DocumentRecord[]; next?: number };
  documentRecords: { manager: boolean; eligible: boolean; version: string; items: DocumentRecord[]; next?: string };
  requestRecord: { id: string };
  prepareRecord: RecordChallenge;
  answerRecord: null;
  cancelRecord: null;
  exportRecord: ConsentPacket;
  verifyRecord: { matches: boolean };
}
