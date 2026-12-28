import { z } from "zod";

const actor = z.strictObject({ workspace: z.string().min(1).max(100), person: z.string().min(1).max(100) });
const checksum = z.string().regex(/^[0-9a-f]{64}$/);
const bytes = z.number().int().min(0);
const file = z.string().regex(/^fil_[A-Za-z0-9]{16,40}$/);
const folder = z.string().regex(/^fld_[A-Za-z0-9]{16,40}$/);
const name = z.string().min(1).max(255);

export const ImportItem = z.union([
  z.strictObject({ id: folder, parent: folder.nullable(), name }),
  z.strictObject({ id: file, parent: folder, name, version: z.string().regex(/^ver_[A-Za-z0-9]{16,40}$/), sha256: checksum, bytes }),
]);
export type ImportItem = z.infer<typeof ImportItem>;
export const ImportActions = [
  z.strictObject({
    op: z.literal("compareImport"),
    actor,
    items: z
      .array(z.strictObject({ sha256: checksum, bytes }))
      .min(1)
      .max(80),
  }),
  z.strictObject({ op: z.literal("verifyImport"), actor, items: z.array(ImportItem).min(1).max(8) }),
  z.strictObject({ op: z.literal("importShortcut"), actor, location: folder, target: z.union([file, folder]) }),
] as const;
export type ImportCommand = z.infer<(typeof ImportActions)[number]>;
export type ImportVerdict = "verified" | "changed" | "shared" | "unavailable" | "pending";
export interface ImportReplies {
  compareImport: boolean[];
  verifyImport: ImportVerdict[];
  importShortcut: { changed: number };
}
