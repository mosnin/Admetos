import { FileViewerTool } from "./files-viewer-actions.js";
import { z } from "zod";
import { DriveName } from "./drive.js";
import type { DriveRole, FileReference } from "./drive.js";
import type { MoveAccess } from "./files-assist.js";

const action = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/);
const id = z.string().min(1).max(100);
const type = z
  .string()
  .max(100)
  .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]+$/);
const bytes = z
  .number()
  .int()
  .min(0)
  .max(5 * 1024 ** 3);
const file = z.string().regex(/^fil_[A-Za-z0-9]{16,40}$/);
const folder = z.string().regex(/^fld_[A-Za-z0-9]{16,40}$/);
const proof = z.string().regex(/^[a-f0-9]{64}$/);
const expires = z.number().int().positive();
const creator = z.strictObject({
  id: action,
  label: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/),
  type,
  extensions: z
    .array(z.string().regex(/^\.[a-z0-9]{1,16}$/))
    .min(1)
    .max(8),
  maxBytes: bytes,
});
/** Declarations carry no permissions or arbitrary script. Accounts validates the
 * web origin against the live client at every use. */
export const FileProductActions = z
  .strictObject({
    create: z
      .array(creator)
      .min(1)
      .max(10)
      .refine((a) => new Set(a.map((c) => c.id)).size === a.length, "Declare each create action once")
      .optional(),
    share: z.literal(true).optional(),
    run: z
      .array(FileViewerTool)
      .min(1)
      .max(10)
      .refine((a) => new Set(a.map((t) => t.id)).size === a.length, "Declare each viewer action once")
      .optional(),
  })
  .refine((a) => a.create || a.share || a.run, "Declare at least one action");
export type FileProductActions = z.infer<typeof FileProductActions>;
export type FileCreator = z.infer<typeof creator>;
export type InstalledFileProduct = { epoch: string; name: string; actions?: FileProductActions };
const source = z.strictObject({
  app: action,
  origin: z
    .string()
    .max(255)
    .refine((s) => URL.canParse(s) && new URL(s).protocol === "https:" && new URL(s).origin === s),
  actor: z.strictObject({ workspace: id, person: id }),
  request: z.string().uuid(),
  intent: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("create"), action }), z.strictObject({ kind: z.literal("share") })]),
});
export type FileProductSource = z.infer<typeof source>;
const destination = z.strictObject({
  name: DriveName.refine((n) => n === n.trim() && !/[\u202a-\u202e\u2066-\u2069]/.test(n)),
  bytes,
  mediaType: type,
  sha256: proof,
  folder: folder.nullable(),
  space: z.string().regex(/^(workspace|private|team:tem_[A-Za-z0-9]{16,40})$/),
});
const create = { source, installation: proof, destination };
export const FileCreationApproval = z.strictObject({ ...create, expires, proof });
export type FileCreationApproval = z.infer<typeof FileCreationApproval>;
const recipient = z.strictObject({ userId: id, role: z.enum(["viewer", "commenter", "editor"]) });
export type ProductRecipient = z.infer<typeof recipient>;
export const ProductActions = [
  z.strictObject({ op: z.literal("productInfo"), source }),
  z.strictObject({ op: z.literal("productDestination"), ...create }),
  z.strictObject({ op: z.literal("productCreated"), approval: FileCreationApproval, id: file }),
  z.strictObject({
    op: z.literal("productShare"),
    source,
    installation: proof,
    id: file,
    recipients: z
      .array(recipient)
      .min(1)
      .max(8)
      .refine((a) => new Set(a.map((c) => c.userId)).size === a.length),
    confirm: z.strictObject({ proof, expires }).optional(),
  }),
] as const;
export type ProductCommand = z.infer<(typeof ProductActions)[number]>;
export interface ProductReplies {
  productInfo: { app: string; name: string; origin: string; installation: string; creator?: FileCreator };
  productDestination: { approval: FileCreationApproval; place: string; audience: string; access: MoveAccess[] };
  productCreated: FileReference;
  productShare: {
    name: string;
    version: number;
    recipients: (ProductRecipient & { current: DriveRole | "none"; expiresAt?: string; change: boolean })[];
    confirm: { proof: string; expires: number };
    status: "review" | "granted" | "unchanged";
  };
}
