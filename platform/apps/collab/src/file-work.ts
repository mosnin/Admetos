import { fileRoomId } from "@admetos/collab/files";
import {
  FileWorkRequest,
  FileWorkView,
  type DriveCaller,
  type DriveResult,
  type DriveRoomAuthority,
  type DriveService,
  type FilesReplies,
  type FileTask,
  type TaskPage,
  type FileWorkReplies,
} from "@admetos/contracts";

export interface WorkEnv {
  COLLAB_DB: D1Database;
  DRIVE?: DriveRoomAuthority & Pick<DriveService, "command">;
}
type Row = {
  org: string;
  file_id: string;
  thread: string;
  assignee: string;
  assigned_by: string;
  due_day: string;
  revision: string;
  resolved: number;
  excerpt: string;
  room: string;
};
type Reply = DriveResult<FileWorkReplies[keyof FileWorkReplies]>;
const fail = (code: string, message: string) => ({ ok: false as const, code, message });
const hidden = () => fail("not_found", "The file or assignment is no longer available");
const conflict = () => fail("conflict", "This thread or assignment changed. Reopen the discussion.");
function matches(view: FileWorkView) {
  const resolved = view === "done" ? 1 : 0;
  return `a.${view === "sent" ? "assigned_by" : "assignee"}=?2 AND a.resolved=${resolved}${view === "overdue" ? " AND a.due_day<date('now')" : ""}`;
}

/** For the Web -> Files listing path only. The actual query checks every
 * returned file in Drive, including grant expiry, team changes and trash. */
export async function taskCandidates(env: WorkEnv, c: DriveCaller, view: FileWorkView): Promise<DriveResult<string[]>> {
  if (!FileWorkView.safeParse(view).success) return fail("invalid", "Unknown assignment filter");
  const ids = await env.COLLAB_DB.prepare(
    `SELECT DISTINCT a.file_id FROM collab_work_items a
  WHERE a.org=?1 AND ${matches(view)} LIMIT 3001`,
  )
    .bind(c.orgId, c.userId)
    .all<{ file_id: string }>();
  if (ids.results.length > 3000) return fail("too_large", "Open the paginated assignments in Work.");
  return { ok: true, value: ids.results.map((r) => r.file_id) };
}
async function read(env: Required<WorkEnv>, c: DriveCaller, req: Extract<FileWorkRequest, { op: "fileTasks" | "taskList" }>): Promise<Reply> {
  const file = req.op === "fileTasks" ? req.id : null,
    args = [c.orgId, file ?? c.userId];
  let where = req.op === "fileTasks" ? "a.file_id=?2" : matches(req.view);
  if (req.op === "taskList" && req.cursor) {
    where +=
      " AND (a.due_day,a.revision)>(SELECT due_day,revision FROM collab_file_work WHERE org=?1 AND revision=?3 AND (assignee=?2 OR assigned_by=?2))";
    args.push(req.cursor);
  }
  const limit = file ? 101 : 24;
  const { results } = await env.COLLAB_DB.prepare(
    `SELECT a.*,
    (SELECT substr(json_extract(cc.body,'$.body'),1,280) FROM collab_comments cc
      WHERE cc.org=a.org AND cc.thread=a.thread AND json_extract(cc.body,'$.deletedAt') IS NULL
      ORDER BY cc.created_at,cc.id LIMIT 1) AS excerpt
    FROM collab_work_items a WHERE a.org=?1 AND ${where}
    ORDER BY a.due_day,a.revision LIMIT ${limit + 1}`,
  )
    .bind(...args)
    .all<Row>();
  const page = results.slice(0, limit);
  const value: TaskPage = { items: [] };
  const ids = [...new Set(file ? [file] : page.map((t) => t.file_id))];
  if (!ids.length) return { ok: true, value };
  const checked = await env.DRIVE.command(c, { op: "taskFiles", ids });
  if (!checked.ok) return checked;
  const permissions = new Map((checked.value as FilesReplies["taskFiles"]).map((f) => [f.id, f]));
  if (file && !permissions.has(file)) return hidden();
  for (const a of page) {
    const f = permissions.get(a.file_id);
    if (!f || fileRoomId(a.file_id) !== a.room) continue;
    if (a.assignee !== c.userId && a.assigned_by !== c.userId && f.role !== "editor") continue;
    const work: FileTask = {
      id: f.id,
      name: f.name,
      thread: a.thread,
      assignee: a.assignee,
      assignedBy: a.assigned_by,
      day: a.due_day,
      revision: a.revision,
      resolved: !!a.resolved,
      excerpt: a.excerpt,
      editable: f.role === "editor",
      canComment: f.role !== "viewer",
    };
    value.items.push(work);
  }
  const last = page.at(-1);
  // Only the owner of their own queue can receive a continuation. Avoid
  // exposing a revoked thread id via the cursor by using a task revision.
  if (!file && results.length > limit && last) value.cursor = last.revision;
  return { ok: true, value };
}

/** Only the session Worker can provide the current Accounts role. Neither
 * authorship of a comment nor an assignment confers a file grant. */
export async function fileWork(env: WorkEnv, c: DriveCaller, input: FileWorkRequest, role?: DriveCaller["role"]): Promise<Reply> {
  const parsed = FileWorkRequest.safeParse(input);
  if (!parsed.success) return fail("invalid", "Invalid assignment");
  const req = parsed.data,
    drive = env.DRIVE,
    db = env.COLLAB_DB;
  if (!drive) return fail("unavailable", "Files is not connected");
  if (req.op === "fileTasks" || req.op === "taskList") return read({ DRIVE: drive, COLLAB_DB: db }, c, req);
  const room = fileRoomId(req.id);
  if (!room) return hidden();
  const check = (userId: string, role: DriveCaller["role"]) => drive.roomAccess({ kind: "person", orgId: c.orgId, userId, role }, req.id);
  const access = await check(c.userId, c.role);
  if (!access.ok || access.value.trashed) return hidden();
  if (!["manager", "editor"].includes(access.value.role)) return fail("forbidden", "Only editors can assign a thread");
  if (req.op === "unassignTask") {
    const result = await db
      .prepare(`DELETE FROM collab_file_work WHERE org=? AND file_id=? AND thread=? AND revision=?`)
      .bind(c.orgId, req.id, req.thread, req.revision)
      .run();
    return result.meta.changes === 1 ? { ok: true, value: null } : conflict();
  }
  if (c.personal && req.assignee !== c.userId) return hidden();
  const target = req.assignee === c.userId ? access : role ? await check(req.assignee, role) : null;
  if (!target?.ok || target.value.role === "viewer" || target.value.trashed)
    return fail("forbidden", "Choose a workspace member who can comment on the file");
  const revision = crypto.randomUUID();
  // Match the *actual* room and the current unresolved record in the same
  // statement. No duplicate task on replay, no override after an intervening edit.
  const when = `EXISTS (SELECT 1 FROM collab_threads t WHERE t.org=?1 AND t.id=?2 AND t.room=?3 AND json_extract(t.body,'$.resolved')=0
   AND EXISTS(SELECT 1 FROM collab_comments cm WHERE cm.org=t.org AND cm.thread=t.id AND json_extract(cm.body,'$.deletedAt') IS NULL))`;
  const args = [c.orgId, req.thread, room, req.id, req.assignee, c.userId, req.day, revision, Date.now()];
  const result = await (
    req.revision
      ? db
          .prepare(
            `UPDATE collab_file_work SET assignee=?5,assigned_by=?6,due_day=?7,revision=?8,updated_at=?9
      WHERE org=?1 AND thread=?2 AND file_id=?4 AND revision=?10 AND ${when}`,
          )
          .bind(...args, req.revision)
      : db
          .prepare(
            `INSERT OR IGNORE INTO collab_file_work(org,thread,file_id,assignee,assigned_by,due_day,revision,updated_at)
       SELECT ?1,?2,?4,?5,?6,?7,?8,?9 WHERE ${when}
       AND (SELECT count(*) FROM collab_file_work WHERE org=?1 AND file_id=?4)<100`,
          )
          .bind(...args)
  ).run();
  return result.meta.changes === 1 ? { ok: true, value: { revision } } : conflict();
}
