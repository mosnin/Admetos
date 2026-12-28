import { z } from "zod";
export const ArchiveActions = [
  z.strictObject({
    op: z.literal("archivePlan"),
    ids: z
      .array(z.string().regex(/^(fil|fld)_[A-Za-z0-9]{16,40}$/))
      .min(1)
      .max(250),
    mib: z.union([z.literal(128), z.literal(512), z.literal(1024), z.literal(2048)]),
  }),
] as const;
export const ArchivePart = z.strictObject({ plan: z.string().regex(/^zip_[a-f0-9]{32}$/), part: z.number().int().min(1).max(150) });
export type ArchivePart = z.infer<typeof ArchivePart>;
export interface ArchiveRecord {
  path: string;
  bytes: number;
  folder: boolean;
  part?: number;
  version?: number;
  individual?: { id: string; version: string };
}
export interface ArchivePlan {
  id: string;
  expires: string;
  bytes: number;
  files: number;
  folders: number;
  skipped: number;
  parts: { number: number; files: number; folders: number; bytes: number }[];
  entries: ArchiveRecord[];
}
export interface ArchiveReplies {
  archivePlan: ArchivePlan;
}
