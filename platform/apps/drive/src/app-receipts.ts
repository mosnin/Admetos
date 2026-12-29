import { FileCopyRequest, FileViewerTool, type DriveFile, type ViewerToolCommand, type ReceivedFileCopy } from "@admetos/contracts";
import { actorOf, auditStmt, budgetError, copyStmts, DriveError, fileFor, indexSaved, VIEWER, type Drive, type Principal } from "./drive.js";
import { type Person } from "./guest.js";
import { currentActor } from "./current.js";
import { enforce } from "./delivery.js";
import { fileState } from "./access-state.js";
import { reviewedWhen, reviewMove } from "./move-review.js";
import { toolStamp } from "./connections.js";
import { newId, sha256Hex } from "./util.js";

const stale = () => new DriveError("conflict", "Review the intended copy and destination again");
const missing = () => new DriveError("not_found", "This delivery is unavailable");

export async function copyState(d: Drive, p: Person, file: DriveFile) {
  const args = [JSON.stringify([p.userId]), file.id, p.orgId];
  const state = (
    await d.db
      .prepare(fileState)
      .bind(d.now(), ...args)
      .first<{ state: string }>()
  )?.state;
  if (!state || state.length > 48000) throw stale();
  const path = file.folderId ? await reviewMove(d, null, file.folderId, d.now()) : undefined;
  if (file.folderId && !path) throw stale();
  return { state, seal: path?.seal, args };
}

type Action = Extract<ViewerToolCommand, { op: "sendFileCopy" }>;
type Snapshot = Awaited<ReturnType<typeof copyState>>;
type Receipt = { id: string; origin: string; installation: string; stamp: string; file_id: string; version_id: string; expires_at: number };
/** The URL names only a temporary reference to an ordinary app-owned copy.
 * The copy, outbox, audit and routing record commit together. A repeated
 * confirmation returns the previous destination, never another copy. */
export async function sendAppCopy(d: Drive, p: Person, input: Action, action: FileViewerTool, epoch: string, snapshot: Snapshot) {
  const { app, origin, version, proof } = input;
  const { file } = await fileFor(d, p, input.file, VIEWER);
  if (
    file.org_id !== p.orgId ||
    file.version_id !== version ||
    file.scan !== "clean" ||
    file.trashed_at !== null ||
    file.space_kind === "app"
  )
    throw stale();
  await enforce(d, p, p.orgId, file.id, ["copy", "apps", "download", "share"], true);
  const approval = await sha256Hex("files.copy.v1:" + proof),
    stamp = await toolStamp(action);
  const actor = actorOf(p),
    receipt = newId("fcr"),
    now = d.now();
  if (input.expires <= now) throw stale();
  const path = snapshot.seal ? reviewedWhen(snapshot.seal, now) : undefined;
  const guard = {
    when: `NOT EXISTS(SELECT 1 FROM files_app_receipt WHERE approval=?) AND
      NOT EXISTS(SELECT 1 FROM departed WHERE org_id=? AND user_id=?) AND
      NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=?) AND
      (${fileState})=?${path ? " AND " + path.when : ""}`,
    args: [approval, p.orgId, p.userId, file.id, now, ...snapshot.args, snapshot.state, ...(path?.args ?? [])],
  };
  const to = { id: newId("fil"), versionId: newId("ver"), kind: "app" as const, ref: app, folderId: null, name: file.name };
  await d.db
    .batch([
      ...copyStmts(d, file, to, actor, guard),
      d.db
        .prepare(
          `INSERT INTO files_app_receipt(id,approval,org_id,person,app_id,origin,installation,action,stamp,file_id,version_id,expires_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM file_version WHERE file_id=? AND id=?)`,
        )
        .bind(
          receipt,
          approval,
          p.orgId,
          p.userId,
          app,
          origin,
          epoch,
          action.id,
          stamp,
          to.id,
          to.versionId,
          now + 15 * 60000,
          to.id,
          to.versionId,
        ),
      auditStmt(d, p.orgId, actor, "app.copy_sent", to.id, { app, action: action.id, version: to.versionId }, to.versionId),
    ])
    .catch((err) => {
      throw budgetError(err);
    });
  const saved = await d.db
    .prepare(
      `SELECT r.id,r.expires_at FROM files_app_receipt r JOIN file f ON f.id=r.file_id
    WHERE approval=? AND r.org_id=? AND r.person=? AND r.installation=? AND r.app_id=? AND r.stamp=?
    AND f.version_id=r.version_id AND f.trashed_at IS NULL AND f.scan='clean' AND r.expires_at>?`,
    )
    .bind(approval, p.orgId, p.userId, epoch, app, stamp, d.now())
    .first<Pick<Receipt, "id" | "expires_at">>();
  if (!saved) throw stale();
  if (saved.id === receipt) await indexSaved(d, to.id,to.versionId);
  const url = new URL(action.url);
  url.searchParams.set("admetosCopy", saved.id);
  return { url: url.href, receipt: saved.id, expiresAt: new Date(saved.expires_at).toISOString() };
}

/** Requires the installed application's token. The app supplies a subject
 * from its authenticated session. The attachment is already in its space.
 * Even a valid receipt confers no read or write rights on the original. */
export async function receivedAppCopy(d: Drive, p: Principal, request: unknown): Promise<ReceivedFileCopy> {
  const parsed = FileCopyRequest.safeParse(request);
  if (p.kind !== "app" || !parsed.success || !d.fileInstallation) throw missing();
  const { receipt, person, action } = parsed.data;
  const current = () =>
    d.db
      .prepare(
        `SELECT r.* FROM files_app_receipt r JOIN file f ON r.file_id=f.id AND r.org_id=f.org_id
    JOIN file_version v ON v.file_id=f.id AND v.id=r.version_id AND v.id=f.version_id
    WHERE r.id=? AND r.org_id=? AND r.app_id=? AND r.person=? AND r.action=? AND r.expires_at>?
      AND f.trashed_at IS NULL AND f.scan='clean' AND v.scan='clean'
      AND f.space_kind='app' AND f.space_ref=r.app_id
      AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id)
      AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=r.org_id AND user_id=r.person)`,
      )
      .bind(receipt, p.orgId, p.appId, person, action, d.now())
      .first<Receipt>();
  const row = await current();
  if (!row) throw missing();
  const [recipient, sender] = await Promise.all([
    d.fileInstallation(p.orgId, p.appId, row.origin),
    currentActor(d, { kind: "person", orgId: p.orgId, userId: person, role: "owner", scopes: [], personal: false }),
  ]);
  if (sender?.kind !== "person" || !recipient || recipient.epoch !== row.installation) throw missing();
  const spec = FileViewerTool.safeParse(recipient.actions?.run?.find((a) => a.id === action));
  if (
    !spec.success ||
    spec.data.access !== "copy" ||
    (spec.data.managersOnly && sender.role === "member") ||
    (await toolStamp(spec.data)) !== row.stamp ||
    new URL(spec.data.url).origin !== row.origin
  )
    throw missing();
  await enforce(d, p, p.orgId, row.file_id, ["apps", "download"], true);
  if (!(await current())) throw missing();
  return { id: row.file_id, versionId: row.version_id };
}
