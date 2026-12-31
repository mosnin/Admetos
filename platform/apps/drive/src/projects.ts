/** Meeting folders grant access to the folder and its independent copies.
 * Original files are never shared by association. The reader's own permissions
 * control each live reference, including its name, every time they visit. */
import {
  DRIVE_EVENT_TYPES,
  driveUrn,
  type FilesContext,
  type MeetingProject,
  type ProjectCommand,
  type ProjectReplies,
  type ProjectSource,
} from "@admetos/contracts";
import { fileState } from "./access-state.js";
import { fileFor } from "./access/authority.js";
import { enforce, restricted } from "./access/delivery.js";
import { placeFor } from "./access/destinations.js";
import { EDITOR, VIEWER } from "./access/roles.js";
import { visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt, eventStmt } from "./core/journal.js";
import { copyStmts } from "./items/copy.js";
import { budgetError, ensureOrg } from "./storage/capacity.js";
import { indexSaved } from "./storage/previews.js";
import { reviewMove, reviewedWhen } from "./move-review.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, newId } from "./util.js";

const missing = () => new DriveError("not_found", "A file, folder or member is no longer available");
const stale = () => new DriveError("conflict", "Files or access changed. Review this meeting again.");
const denied = () => new DriveError("forbidden", "This action requires permission to edit the meeting folder");
const guard = (d: Drive, condition: string, ...args: unknown[]) =>
  d.db.prepare("INSERT INTO files_product_guard(valid) SELECT (" + condition + ")").bind(...args);
function onError(e: unknown): never {
  if (/files_product_changed|UNIQUE constraint failed: files_project\./.test(String(e))) throw stale();
  throw budgetError(e);
}
function checkActor(p: Person, a: MeetingProject["actor"]) {
  if (!canWrite(p) || a.person !== p.userId || a.workspace !== p.orgId) throw denied();
}
function active(d: Drive, p: Person, ids: string[]) {
  return guard(
    d,
    `NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=? AND deleting=1)
 AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=? AND user_id IN (SELECT value FROM json_each(?)))`,
    p.orgId,
    p.orgId,
    JSON.stringify(ids),
  );
}
async function sources(d: Drive, p: Person, files: { id: string; version: string; copy?: boolean }[], audience: string[]) {
  const ids = JSON.stringify([p.userId, ...audience]);
  const list = [];
  for (const { id, version, copy = false } of files) {
    const args = [ids, id, p.orgId];
    const state = (
      await d.db
        .prepare(fileState)
        .bind(d.now(), ...args)
        .first<{ state: string }>()
    )?.state;
    if (!state || state.length > 48000) throw missing();
    const grants = JSON.parse(state)[8];
    if ((typeof grants === "string" ? JSON.parse(grants) : grants).length > 512) throw missing();
    const { file, level } = await fileFor(d, p, id, VIEWER);
    if (file.org_id !== p.orgId || file.space_kind === "app" || file.trashed_at !== null || file.scan !== "clean") throw missing();
    if (version !== file.version_id) throw stale();
    const path = file.folder_id ? await reviewMove(d, null, file.folder_id, d.now()) : undefined;
    if (file.folder_id && (!path || (await d.db.prepare("SELECT 1 FROM files_limited WHERE id=?").bind(id).first()))) throw missing();
    list.push({ file, level, copy, state, seal: path?.seal, args });
  }
  const copies = list.filter((r) => r.copy).map((r) => r.file.id);
  if (copies.length && (await restricted(d, p, p.orgId, copies, audience.length ? ["copy", "share"] : ["copy"])).size)
    throw new DriveError("forbidden", "A workspace rule prevents copying one of these files. Use a link instead.");
  return list;
}
type Entry = Awaited<ReturnType<typeof sources>>[number];
function recheck(d: Drive, r: Entry) {
  const path = r.seal ? reviewedWhen(r.seal, d.now()) : undefined;
  return guard(
    d,
    `(${fileState})=? AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=?)${path ? " AND " + path.when : ""}`,
    d.now(),
    ...r.args,
    r.state,
    r.file.id,
    ...(path?.args ?? []),
  );
}
function reference(d: Drive, folder: string, r: Entry) {
  return d.db
    .prepare(
      `INSERT INTO files_project_ref(id,folder_id,file_id,version_id,created_at) VALUES (?,?,?,?,?)
 ON CONFLICT(folder_id,file_id) DO NOTHING`,
    )
    .bind(newId("prf"), folder, r.file.id, r.file.version_id, d.now());
}

async function review(d: Drive, p: Person, project: MeetingProject, context: FilesContext, expires: number) {
  const audience = project.participants.map((m) => m.userId);
  if (p.personal && audience.length) throw denied();
  const members = audience.map((userId) => {
    const member = context.members?.find((m) => m.userId === userId);
    if (!member || userId === p.userId) throw missing();
    return member;
  });
  const list = await sources(d, p, project.files, audience);
  const items: ProjectSource[] = list.map(({ file: f, level, copy }) => ({
    id: f.id,
    name: f.name,
    version: f.version,
    bytes: f.bytes,
    copy,
    ...(!copy && level >= EDITOR ? { missing: [] } : {}),
  }));
  const check = items.filter((t) => t.missing).map((t) => t.id);
  if (check.length)
    for (const member of members) {
      const rights = await visiblePage(d, { ...p, ...member }, check);
      for (const t of items) if (t.missing && !rights.get(t.id)?.file) t.missing.push(member.userId);
    }
  const place = await placeFor(d, p, p.personal ? { kind: "workspace" } : { kind: "private", userId: p.userId }, null);
  if (audience.length) await enforce(d, p, p.orgId, "root:" + place.kind + ":" + place.ref, ["share"]);
  const states = list.map((r) => [r.state, r.seal?.value ?? null, r.level]);
  const proof = await hmacSha256Hex(d.urlSecret, "files.project.v1\n" + canonicalJson({ project, members, place, states, expires, items }));
  return { items, proof, expires, list, place, audience };
}

async function create(d: Drive, p: Person, a: Extract<ProjectCommand, { op: "createProject" }>, ctx: FilesContext) {
  const { project, proof, expires } = a;
  const replay = await d.db
    .prepare("SELECT folder_id,proof FROM files_project WHERE org_id=? AND author=? AND request=?")
    .bind(p.orgId, p.userId, project.request)
    .first<{ folder_id: string; proof: string }>();
  if (replay) {
    if (!constantTimeEqual(proof, replay.proof) || !(await visiblePage(d, p, [replay.folder_id])).get(replay.folder_id)?.folder) throw stale();
    return { id: replay.folder_id };
  }
  if (expires <= d.now()) throw stale();
  await ensureOrg(d, p.orgId, p.personal);
  const approval = await review(d, p, project, ctx, expires);
  if (!constantTimeEqual(approval.proof, proof) || expires <= d.now()) throw stale();
  const { list, place, audience } = approval;
  const actor = actorOf(p),
    now = d.now(),
    id = newId("fld");
  const statements = [
    active(d, p, [p.userId, ...audience]),
    ...list.map((r) => recheck(d, r)),
    d.db
      .prepare(
        `INSERT INTO folder(id,org_id,space_kind,space_ref,parent_id,name,created_by_type,created_by,created_at)
    VALUES(?,?,?,?,NULL,?,'user',?,?)`,
      )
      .bind(id, p.orgId, place.kind, place.ref, project.name, p.userId, now),
    d.db
      .prepare("INSERT INTO files_project(folder_id,org_id,author,request,proof,meeting_date,created_at) VALUES(?,?,?,?,?,?,?)")
      .bind(id, p.orgId, p.userId, project.request, proof, project.date ?? null, now),
    eventStmt(d, p.orgId, DRIVE_EVENT_TYPES.folderCreated, driveUrn("folder", id), {
      org: p.orgId,
      folderId: id,
      space: place.kind,
      by: { type: "user", id: p.userId },
    }),
    auditStmt(d, p.orgId, actor, "folder.created", id, { references: list.filter((r) => !r.copy).length }),
  ];
  const copies: string[] = [];
  for (const row of list) {
    if (!row.copy) {
      statements.push(reference(d, id, row));
      continue;
    }
    const dest = { ...place, folderId: id, id: newId("fil"), versionId: newId("ver"), name: row.file.name };
    statements.push(...copyStmts(d, row.file, dest, actor));
    copies.push(dest.id);
  }
  if (copies.length)
    statements.push(
      guard(d, "(SELECT COUNT(*) FROM file_version WHERE file_id IN (SELECT value FROM json_each(?)))=?", JSON.stringify(copies), copies.length),
    );
  for (const m of project.participants) {
    const grant = newId("shr");
    statements.push(
      d.db
        .prepare(
          `INSERT INTO share(id,org_id,target_kind,target_id,grantee_kind,grantee_id,role,created_by_type,created_by,created_at,expires_at)
    VALUES(?,?,'folder',?,'person',?,?,'user',?,?,?)`,
        )
        .bind(grant, p.orgId, id, m.userId, m.role, p.userId, now, project.days ? now + project.days * 86400000 : null),
      d.db
        .prepare("INSERT INTO files_notice(id,org_id,user_id,target_id,share_id,sender_id,note,created_at) VALUES(?,?,?,?,?,?,?,?)")
        .bind("ntc_" + crypto.randomUUID().replaceAll("-", ""), p.orgId, m.userId, id, grant, p.userId, "Shared a meeting folder", now),
      auditStmt(d, p.orgId, actor, "folder.shared", id, { share: grant, grantee: "person", role: m.role }),
    );
  }
  await d.db.batch(statements).catch(onError);
  for (const copy of copies) await indexSaved(d, copy);
  return { id };
}

export async function handleProjects(d: Drive, p: Person, a: ProjectCommand, ctx: FilesContext): Promise<ProjectReplies[keyof ProjectReplies]> {
  if (!canRead(p) || p.guest) throw missing();
  if (a.op === "reviewProject" || a.op === "createProject") {
    checkActor(p, a.project.actor);
    if (a.op === "createProject") return create(d, p, a, ctx);
    const { proof, expires, items } = await review(d, p, a.project, ctx, d.now() + 600000);
    return { proof, expires, items };
  }
  const { folder } = a;
  const meeting = await d.db
    .prepare("SELECT meeting_date FROM files_project WHERE folder_id=? AND org_id=?")
    .bind(folder, p.orgId)
    .first<{ meeting_date: string | null }>();
  if (!meeting) {
    if (a.op === "projectLinks") return null;
    throw missing();
  }
  const path = a.op === "projectLinks" ? undefined : await reviewMove(d, null, folder, d.now());
  const levels = new Map<string, number>();
  if (!(await visiblePage(d, p, [folder], false, levels)).get(folder)?.folder) throw missing();
  const editable = (levels.get(folder) ?? 0) >= EDITOR && canWrite(p);
  if (a.op === "projectLinks") {
    const links = (
      await d.db
        .prepare("SELECT id,file_id,version_id FROM files_project_ref WHERE folder_id=? ORDER BY created_at,rowid LIMIT 100")
        .bind(folder)
        .all<{ id: string; file_id: string; version_id: string }>()
    ).results;
    const mine = await visiblePage(
      d,
      p,
      links.map((t) => t.file_id),
    );
    return {
      editable,
      ...(meeting.meeting_date ? { date: meeting.meeting_date } : {}),
      items: links.map((row) => {
        const f = mine.get(row.file_id)?.file;
        return f
          ? { link: row.id, file: { id: f.id, name: f.name, type: f.mediaType, bytes: f.bytes, changed: f.versionId !== row.version_id } }
          : { link: row.id };
      }),
    };
  }
  checkActor(p, a.actor);
  if (!editable || !path) throw denied();
  const lock = reviewedWhen(path.seal, d.now());
  const before = [
    active(d, p, [p.userId]),
    guard(d, "EXISTS (SELECT 1 FROM files_project WHERE folder_id=?) AND " + lock.when, folder, ...lock.args),
  ];
  if (a.op === "removeProjectLink") {
    await d.db
      .batch([
        ...before,
        d.db.prepare("DELETE FROM files_project_ref WHERE id=? AND folder_id=?").bind(a.link, folder),
        guard(d, "changes()=1"),
        auditStmt(d, p.orgId, actorOf(p), "project.removed", folder),
      ])
      .catch(onError);
    return null;
  }
  const list = await sources(d, p, a.files, []);
  const result = await d.db
    .batch([
      ...before,
      ...list.map((t) => recheck(d, t)),
      ...list.map((t) => reference(d, folder, t)),
      guard(d, "(SELECT COUNT(*) FROM files_project_ref WHERE folder_id=?)<=100", folder),
      auditStmt(d, p.orgId, actorOf(p), "project.linked", folder),
    ])
    .catch(onError);
  return { count: result.slice(before.length + list.length, -2).reduce((v, r) => v + r.meta.changes, 0) };
}
