import { z } from "zod";

const id = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/);
const text = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/);
const media = z
  .string()
  .max(160)
  .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/(\*|[a-z0-9][a-z0-9!#$&^_.+-]{0,126})$/);
const secure = (v: string) => URL.canParse(v) && new URL(v).protocol === "https:";
export const FileViewerTool = z
  .strictObject({
    id,
    label: text.max(40),
    purpose: text.max(180),
    types: z.array(media).min(1).max(20),
    access: z.enum(["read", "edit", "copy"]),
    /** Requires the sender to be a current owner or administrator. */
    managersOnly: z.literal(true).optional(),
    /** Optional creation action for a separate, reviewed derivative of this pinned selection. */
    creates: id.optional(),
    url: z
      .string()
      .max(300)
      .refine((u) => {
        if (!secure(u) || /[{}?#\\]/.test(u)) return false;
        const target = new URL(u);
        return !target.username && !target.password && u === target.href;
      }, "Use an exact HTTPS page without credentials, query or fragment"),
  })
  .refine((v) => !v.managersOnly || v.access === "copy", "Manager-only delivery requires a copy action");
export type FileViewerTool = z.infer<typeof FileViewerTool>;
/** The product server supplies its own session subject and workspace
 * plus the expected registered page and purpose. A fragment is only a
 * routing hint. It must never decide who receives an editor session. */
export const OpenFileAction = z.strictObject({
  action: id,
  person: text.max(128),
  workspace: text.max(128),
  url: FileViewerTool.shape.url,
  access: z.enum(["read", "edit"]),
});
export type OpenFileAction = z.infer<typeof OpenFileAction>;
const input = {
  actor: z.strictObject({ workspace: text.max(128), person: text.max(128) }),
  file: z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/),
  version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/),
  app: id,
  action: id,
  origin: z
    .string()
    .max(256)
    .refine((s) => secure(s) && new URL(s).origin === s),
};
export const ViewerToolActions = [
  z.strictObject({ op: z.literal("reviewFileAction"), ...input }),
  z.strictObject({
    op: z.literal("sendFileCopy"),
    ...input,
    expires: z.number().int().positive(),
    proof: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  z.strictObject({
    op: z.literal("approveFileAction"),
    ...input,
    days: z.union([z.literal(1), z.literal(7)]),
    expires: z.number().int().positive(),
    proof: z.string().regex(/^[0-9a-f]{64}$/),
  }),
] as const;
export type ViewerToolCommand = z.infer<(typeof ViewerToolActions)[number]>;
export interface ViewerToolReplies {
  reviewFileAction: {
    app: string;
    provider: string;
    name: string;
    version: number;
    bytes: number;
    action: FileViewerTool;
    expires: number;
    proof: string;
    /** A matching grant can be reused only until its existing deadline. */
    existing?: { id: string; expiresAt: string };
  };
  approveFileAction: { url: string; grant: string; expiresAt: string; reused?: true };
  sendFileCopy: { url: string; receipt: string; expiresAt: string };
}

/** The receiver resolves a routing hint using its app-only credential and
 * the subject from its own authenticated session, never a URL parameter. */
export const FileCopyRequest = z.strictObject({
  receipt: z.string().regex(/^fcr_[A-Za-z0-9]{24}$/),
  action: id,
  person: text.max(128),
});
export type FileCopyRequest = z.infer<typeof FileCopyRequest>;
export interface ReceivedFileCopy {
  id: string;
  versionId: string;
}

/** Office containers use a verified ZIP type in storage. Only matching
 * an opener uses the extension. Serving bytes never trusts this hint. */
const packages = new Map([
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["odt", "application/vnd.oasis.opendocument.text"],
  ["odp", "application/vnd.oasis.opendocument.presentation"],
  ["ods", "application/vnd.oasis.opendocument.spreadsheet"],
]);
export function viewerMediaType(name: string, media: string) {
  return media === "application/zip" ? (packages.get(name.split(".").at(-1)!.toLowerCase()) ?? media) : media;
}
