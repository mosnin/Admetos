import { z } from "zod";
import { DriveName, DriveFileId, DriveVersionId, DriveFolderId } from "./drive.js";
const actor = z.strictObject({ workspace: z.string().min(1).max(128), person: z.string().min(1).max(128) });
const file = z.strictObject({ id: DriveFileId, version: DriveVersionId });
const role = z.enum(["viewer", "commenter", "editor"]);
const project = z.strictObject({
  actor,
  request: z.string().uuid(),
  name: DriveName.refine((n) => n.trim() === n && !/[\u202a-\u202e\u2066-\u2069]/.test(n)),
  date: z.iso.date().optional(),
  files: z
    .array(file.extend({ copy: z.boolean() }))
    .min(1)
    .max(10)
    .refine((v) => new Set(v.map((f) => f.id)).size === v.length),
  participants: z
    .array(z.strictObject({ userId: z.string().min(1).max(128), role }))
    .max(12)
    .refine((rows) => new Set(rows.map((m) => m.userId)).size === rows.length),
  days: z.union([z.literal(7), z.literal(30), z.literal(0)]),
});
export type MeetingProject = z.infer<typeof project>;
export const ProjectActions = [
  z.strictObject({ op: z.literal("reviewProject"), project }),
  z.strictObject({ op: z.literal("createProject"), project, proof: z.string().regex(/^[a-f0-9]{64}$/), expires: z.number().int().positive() }),
  z.strictObject({ op: z.literal("projectLinks"), folder: DriveFolderId }),
  z.strictObject({ op: z.literal("addProjectLinks"), actor, folder: DriveFolderId, files: z.array(file).min(1).max(10) }),
  z.strictObject({ op: z.literal("removeProjectLink"), actor, folder: DriveFolderId, link: z.string().regex(/^prf_[A-Za-z0-9]{24}$/) }),
] as const;
export type ProjectCommand = z.infer<(typeof ProjectActions)[number]>;
export interface ProjectSource {
  id: string;
  name: string;
  version: number;
  bytes: number;
  copy: boolean;
  /** Undefined when the reader lacks permission to check others' access. */
  missing?: string[];
}
export interface ProjectReplies {
  reviewProject: { items: ProjectSource[]; proof: string; expires: number };
  createProject: { id: string };
  projectLinks: {
    date?: string;
    editable: boolean;
    items: { link: string; file?: { id: string; name: string; bytes: number; type: string; changed: boolean } }[];
  } | null;
  addProjectLinks: { count: number };
  removeProjectLink: null;
}
