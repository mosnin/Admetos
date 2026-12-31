import { OpenFileAction, type DriveReadOptions, type FileChanges, type FilesCommand, type FilesContext, type GrantedFile } from "@admetos/contracts";
import { enforce, forRecipient } from "./access/delivery.js";
import { sharingControls } from "./access/review.js";
import { CONTRIBUTE } from "./access/roles.js";
import { active, installation, matching, matchingArgs, missing, resolveSelection, validTool, type Grant, type Resolved } from "./access/selections.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person, type Principal } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { spaceKey } from "./core/rows.js";
import { streamVersion } from "./items/content.js";
import { getFile } from "./items/metadata.js";
import { startUpload } from "./uploads/begin.js";

export { appMayFinish, existingTool, resolveSelection, toolStamp } from "./access/selections.js";

type Request<T extends FilesCommand["op"]> = Extract<FilesCommand, { op: T }>;

const day = 86400000;

function describe(row: Resolved): GrantedFile {
  const grant = { id: row.id, action: row.action, expiresAt: new Date(row.expires_at).toISOString() };
  return {
    ...(row.viewer_action ? { viewerAction: row.viewer_action } : {}),
    app: row.app_id,
    name: row.app_name,
    origin: row.origin,
    grant,
    file: {
      id: row.file_id,
      workspace: row.org_id,
      urn: "urn:admetos:drive:file:" + row.file_id,
      versionId: row.revision,
      name: row.name,
      bytes: row.bytes,
      mediaType: row.media_type,
      tracking: row.version_id ? "keep" : "latest",
      grant,
    },
  };
}

/** Creation is accepted only from the verified Web picker. App and workspace
 * identity never come from an untrusted Files action body. */
export async function connect(
  d: Drive,
  p: Person,
  c: FilesContext,
  a: Request<"connect">,
  tool?: { id: string; epoch: string; stamp: string; name: string },
): Promise<GrantedFile> {
  if (!c.app || p.guest || !canWrite(p) || !canRead(p)) throw missing();
  const { id: app, origin } = c.app;
  if (
    !/^[a-z][a-z0-9-]{1,39}$/.test(app) ||
    !URL.canParse(origin) ||
    new URL(origin).protocol !== "https:" ||
    new URL(origin).origin !== origin
  )
    throw missing();
  if (a.action === "edit" && a.tracking !== "latest") throw new DriveError("invalid", "Save-back requires a live selection");
  const [recipient, detail, rule] = await Promise.all([
    installation(d, p.orgId, app, origin),
    getFile(d, p, a.id),
    sharingControls(d, p, a.id),
  ]);
  const f = detail.file;
  if (
    tool &&
    (recipient.epoch !== tool.epoch ||
      tool.name !== f.name ||
      !(await validTool(recipient.actions?.run, tool.id, tool.stamp, origin, f, a.action)))
  )
    throw missing();
  await enforce(d, forRecipient(p), p.orgId, a.id, ["share", "apps", "download"]);
  if (f.orgId !== p.orgId || f.space.kind === "app" || f.trashedAt || f.scan !== "clean" || rule.limited) throw missing();
  if (
    (f.space.kind === "team" && p.role === "member") ||
    !rule.canShare ||
    (!rule.manager && !(f.space.kind === "workspace" && f.createdBy.type === "user" && f.createdBy.id === p.userId))
  )
    throw new DriveError("forbidden", "Ask the owner or a manager to allow app access");
  if (f.versionId !== a.version) throw new DriveError("conflict", "The file changed");
  const id = "fga_" + crypto.randomUUID().replaceAll("-", "");
  const version = a.tracking === "keep" ? a.version : null;
  const now = d.now();
  const expires = now + a.days * day;
  const preventDuplicate = tool
    ? matchingArgs(
        p,
        {
          file: f.id,
          app,
          origin,
          installation: recipient.epoch,
          viewerAction: tool.id,
          action: a.action,
          stamp: tool.stamp,
          version,
        },
        now,
      )
    : [];
  if (version && detail.level < CONTRIBUTE) throw missing();
  const inserted = { when: "changes()=1", args: [] };
  // Put the grant, the exact version promise and their events in the same
  // transaction. Losing a race with replacement must not create a stray pin.
  const [write] = await d.db.batch([
    d.db
      .prepare(
        `INSERT INTO files_app_grant(id,org_id,app_id,app_name,origin,installation,owner,file_id,version_id,action,created_at,expires_at,viewer_action,action_stamp)
   SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM file WHERE id=? AND org_id=? AND version_id=? AND trashed_at IS NULL AND scan='clean'
   AND space_kind=? AND space_ref=? AND name=? AND folder_id IS ?
   AND EXISTS(SELECT 1 FROM file_version v WHERE v.id=file.version_id AND v.file_id=file.id AND v.scan='clean')
   AND NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=file.org_id AND deleting=1)
   AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=file.id)
   AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=? AND user_id=?)
   ${tool ? `AND NOT EXISTS(SELECT 1 FROM files_app_grant WHERE ${matching})` : ""}`,
      )
      .bind(
        id,
        p.orgId,
        app,
        recipient.name,
        origin,
        recipient.epoch,
        p.userId,
        f.id,
        version,
        a.action,
        now,
        expires,
        tool?.id ?? null,
        tool?.stamp ?? null,
        f.id,
        p.orgId,
        a.version,
        f.space.kind,
        spaceKey(f.space).ref,
        f.name,
        f.folderId,
        p.orgId,
        p.userId,
        ...preventDuplicate,
      ),
    ...(version
      ? [
          d.db
            .prepare(
              `UPDATE file_version SET retained_at=COALESCE(retained_at,?),retained_by=COALESCE(retained_by,?),
          retained_for=COALESCE(retained_for,?),retain_until=NULL
          WHERE changes()=1 AND id=? AND file_id=?`,
            )
            .bind(now, p.userId, app, version, f.id),
          auditStmt(d, p.orgId, actorOf(p), "version.keep", f.id, { version, app }, inserted),
        ]
      : []),
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      "app.connected",
      f.id,
      { id, app, action: a.action, tracking: a.tracking, expiresAt: expires, ...(tool ? { viewerAction: tool.id } : {}) },
      inserted,
    ),
  ]);
  if (!write?.meta.changes) throw new DriveError("conflict", "The file changed");
  const row = await d.db
    .prepare(active + " AND g.id=?3")
    .bind(p.orgId, d.now(), id)
    .first<Resolved>();
  if (!row) throw missing();
  return describe(row);
}

export async function apps(d: Drive, p: Person, file?: string) {
  if (!canRead(p) || p.guest) throw missing();
  const manage = !!file && (await sharingControls(d, p, file)).manager;
  const r = await d.db
    .prepare(active + ` AND (g.owner=?3 OR ?4) AND (?5 IS NULL OR g.file_id=?5) ORDER BY g.created_at DESC LIMIT 200`)
    .bind(p.orgId, d.now(), p.userId, manage ? 1 : 0, file ?? null)
    .all<Resolved>();
  return r.results.map(describe);
}

export async function disconnect(d: Drive, p: Person, id: string) {
  if (!canWrite(p) || p.guest) throw missing();
  const g = await d.db
    .prepare("SELECT * FROM files_app_grant WHERE id=? AND org_id=? AND revoked_at IS NULL")
    .bind(id, p.orgId)
    .first<Grant>();
  if (!g || (g.owner !== p.userId && !(await sharingControls(d, p, g.file_id)).manager)) throw missing();
  await d.db.batch([
    d.db.prepare("UPDATE files_app_grant SET revoked_at=? WHERE id=? AND revoked_at IS NULL").bind(d.now(), id),
    auditStmt(d, p.orgId, actorOf(p), "app.disconnected", g.file_id, { id, app: g.app_id }, { when: "changes()=1", args: [] }),
  ]);
  return null;
}

export async function selectedFile(d: Drive, p: Principal, id: string) {
  return describe(await resolveSelection(d, p, id));
}

/** Validate the product's current session without telling it another
 * person's identity or which check failed. This does not mint a grant. */
export async function openFileAction(d: Drive, p: Principal, id: string, input: unknown) {
  const parsed = OpenFileAction.safeParse(input);
  if (!parsed.success) throw new DriveError("invalid", "Expected an authenticated file action");
  return describe(await resolveSelection(d, p, id, parsed.data));
}

export async function selectedContent(d: Drive, p: Principal, id: string, opts: DriveReadOptions) {
  const row = await resolveSelection(d, p, id);
  if (opts.versionId && row.revision !== opts.versionId) throw missing();
  return streamVersion(d, { name: row.name }, row, opts);
}

export async function selectedUpload(
  d: Drive,
  p: Principal,
  id: string,
  input: { bytes: number; mediaType?: string | undefined; version: string },
) {
  if (p.kind !== "app") throw missing();
  const row = await resolveSelection(d, p, id);
  if (row.action !== "edit" || row.version_id) throw new DriveError("forbidden", "Read-only selection");
  if (input.version !== row.revision) throw new DriveError("conflict", "The original changed. Review the latest version before saving.");
  return startUpload(
    d,
    { ...p, selection: { id, file: row.file_id } },
    { name: row.name, bytes: input.bytes, mediaType: input.mediaType, replaceFileId: row.file_id, baseVersionId: row.revision },
  );
}

/** Feed cursors are positions only. No file names or IDs are exposed here.
 * Resolve each live selection afresh. A replayed ID can be ignored. */
export async function selectionChanges(d: Drive, p: Principal, cursor: string): Promise<FileChanges> {
  if (p.kind !== "app" || !/^(0|[1-9][0-9]{0,15})$/.test(cursor) || !Number.isSafeInteger(+cursor)) throw missing();
  const r = await d.db
    .prepare(
      `SELECT e.seq,e.grant_id,e.kind,g.origin,g.installation,g.revoked_at,g.expires_at FROM files_app_event e
    JOIN files_app_grant g ON g.id=e.grant_id WHERE e.org_id=? AND e.app_id=? AND e.seq>? ORDER BY e.seq LIMIT 101`,
    )
    .bind(p.orgId, p.appId, +cursor)
    .all<{
      seq: number;
      grant_id: string;
      kind: "selected" | "removed" | "changed";
      origin: string;
      installation: string;
      revoked_at: number | null;
      expires_at: number;
    }>();
  const epochs = new Map<string, string>();
  const readable = new Map<string, boolean>();
  const changes: FileChanges["changes"] = [];
  let next = cursor;
  let taken = 0;
  // Keep live membership and policy checks bounded even when a product
  // has thousands of active grants. Advance only past examined records.
  for (const row of r.results.slice(0, 100)) {
    if (!readable.has(row.grant_id) && readable.size >= 3) break;
    if (!epochs.has(row.origin) && epochs.size >= 3) break;
    taken++;
    next = String(row.seq);
    if (!epochs.has(row.origin)) {
      try {
        epochs.set(row.origin, (await installation(d, p.orgId, p.appId, row.origin)).epoch);
      } catch (e) {
        if (e instanceof DriveError && e.code === "not_found") epochs.set(row.origin, "");
        else throw e;
      }
    }
    if (row.installation !== epochs.get(row.origin)) continue;
    if (!readable.has(row.grant_id)) {
      let allowed = false;
      if (row.revoked_at === null && row.expires_at > d.now()) {
        try {
          await resolveSelection(d, p, row.grant_id);
          allowed = true;
        } catch (e) {
          // Directory outages must be retried without losing the page.
          if (!(e instanceof DriveError && e.code === "not_found")) throw e;
        }
      }
      readable.set(row.grant_id, allowed);
    }
    changes.push({
      id: String(row.seq),
      grant: row.grant_id,
      kind: readable.get(row.grant_id) ? row.kind : "removed",
    });
  }
  return { workspace: p.orgId, app: p.appId, cursor: next, more: r.results.length > taken, changes };
}
