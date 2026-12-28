import { z } from "zod";
import type { DriveCaller, DriveResult } from "./drive.js";

const id = z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/);
const thread = z.string().regex(/^th_[a-zA-Z0-9_-]{12,64}$/);
const user = z.string().regex(/^usr_[a-zA-Z0-9]{1,64}$/);
const page = z.string().uuid();
export const FileWorkView = z.enum(["open", "sent", "done", "overdue"]);
export type FileWorkView = z.infer<typeof FileWorkView>;
export const FileWorkActions = [
  z.strictObject({ op: z.literal("fileTasks"), id }),
  z.strictObject({ op: z.literal("taskList"), view: FileWorkView, cursor: page.optional() }),
  z.strictObject({ op: z.literal("assignTask"), id, thread, assignee: user, day: z.string().date(), revision: z.string().uuid().nullable() }),
  z.strictObject({ op: z.literal("unassignTask"), id, thread, revision: z.string().uuid() }),
] as const;
export const FileWorkRequest = z.discriminatedUnion("op", FileWorkActions);
export type FileWorkRequest = z.infer<typeof FileWorkRequest>;
export interface FileTask {
  id: string;
  name: string;
  thread: string;
  assignee: string;
  assignedBy: string;
  day: string;
  revision: string;
  resolved: boolean;
  editable: boolean;
  canComment: boolean;
  excerpt: string;
}
export type TaskPage = { items: FileTask[]; cursor?: z.infer<typeof page> };
export interface FileWorkReplies {
  fileTasks: TaskPage;
  taskList: TaskPage;
  assignTask: { revision: string };
  unassignTask: null;
}
export interface FileWorkBinding {
  fileWork(c: DriveCaller, request: FileWorkRequest, role?: DriveCaller["role"]): Promise<DriveResult<FileWorkReplies[keyof FileWorkReplies]>>;
  /** A private candidate filter. Web passes this only to the access-checked
   * library query. Candidate IDs never leave the two service bindings. */
  taskCandidates(c: DriveCaller, view: FileWorkView): Promise<DriveResult<string[]>>;
}
