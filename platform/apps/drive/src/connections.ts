import { currentActor } from "./current.js";
import { DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { canonicalJson, sha256Hex } from "./util.js";
import { FileViewerTool, OpenFileAction, opensMediaType, viewerMediaType } from "@admetos/contracts";
import { enforce, restricted } from "./delivery.js";
import type { FileChanges, FilesCommand, FilesContext, GrantedFile, DriveReadOptions } from "@admetos/contracts";
import {
  actorOf,
  auditStmt,
  canRead,
  canWrite,
  DriveError,
  getFile,
  sharingControls,
  spaceKey,
  startUpload,
  streamVersion,
  CONTRIBUTE,
  type Drive,
  type Principal,
} from "./drive.js";
import type { Person } from "./guest.js";
type Application = Extract<Principal, { kind: "app" }>;
type Grant = {
  id: string;
  org_id: string;
  app_id: string;
  app_name: string;
  origin: string;
  installation: string;
  owner: string;
  file_id: string;
  version_id: string | null;
  action: "read" | "edit";
  expires_at: number;
};
type Resolved = Grant & {
  space_kind: string;
  created_by_type: string;
  created_by: string;
  viewer_action: string | null;
  action_stamp: string | null;
  properties: string;
  property_revision: number;
  property_version: string | null;
  name: string;
  revision: string;
  media_type: string;
  bytes: number;
  object_key: string;
};
type Request<T extends FilesCommand["op"]> = Extract<FilesCommand, { op: T }>;
const missing = () => new DriveError("not_found", "Selection unavailable");
const day = 86400000;
const active = `SELECT g.*,f.name,f.space_kind,f.created_by_type,f.created_by,v.id revision,v.media_type,v.bytes,v.object_key
 FROM files_app_grant g JOIN file f ON f.id=g.file_id AND f.org_id=g.org_id
 JOIN file_version v ON v.file_id=f.id AND v.id=coalesce(g.version_id,f.version_id)
 WHERE g.org_id=?1 AND g.expires_at>?2 AND g.revoked_at IS NULL
 AND f.trashed_at IS NULL AND f.scan='clean' AND v.scan='clean'
 AND f.space_kind<>'app' AND (f.space_kind<>'team' OR EXISTS(SELECT 1 FROM team WHERE org_id=f.org_id AND team_id=f.space_ref AND deleted_at IS NULL))
 AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=g.file_id)
 AND NOT EXISTS (SELECT 1 FROM departed WHERE org_id=g.org_id AND user_id=g.owner)
 AND NOT EXISTS (SELECT 1 FROM org_usage WHERE org_id=g.org_id AND deleting=1)`;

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

async function installation(d: Drive, org: string, app: string, origin: string) {
  if (!d.fileInstallation) throw new DriveError("unavailable", "The installation directory is unavailable");
  const result = await d.fileInstallation(org, app, origin).catch(() => {
    throw new DriveError("unavailable", "The installation directory is unavailable");
  });
  if (!result?.name || !result.epoch) throw missing();
  return result;
}

export function toolStamp(action: FileViewerTool) {
  return sha256Hex(canonicalJson(action));
}

type ToolKey = {
  file: string;
  app: string;
  origin: string;
  installation: string;
  viewerAction: string;
  action: "read" | "edit";
  stamp: string;
  version: string | null;
};
// A read grant belongs to the exact revision. Editing follows the file.
// Never use a different person's, product's or installation's approval.
const matching = `org_id=? AND owner=? AND file_id=? AND app_id=? AND origin=? AND installation=?
  AND viewer_action=? AND action=? AND action_stamp=? AND version_id IS ?
  AND revoked_at IS NULL AND expires_at>?`;
function matchingArgs(p: Person, key: ToolKey, now: number) {
  return [p.orgId, p.userId, key.file, key.app, key.origin, key.installation, key.viewerAction, key.action, key.stamp, key.version, now];
}
export async function existingTool(d: Drive, p: Person, key: ToolKey) {
  const current = await d.db
    .prepare(
      `SELECT id,expires_at FROM files_app_grant WHERE ${matching}
    ORDER BY expires_at DESC,id LIMIT 1`,
    )
    .bind(...matchingArgs(p, key, d.now()))
    .first<{ id: string; expires_at: number }>();
  return current ? { id: current.id, expiresAt: new Date(current.expires_at).toISOString() } : undefined;
}
async function validTool(
  registered: FileViewerTool[] | undefined,
  id: string,
  stamp: string | null,
  origin: string,
  file: { name: string; mediaType: string },
  action: string,
) {
  const current = FileViewerTool.safeParse(registered?.find((r) => r.id === id));
  return (
    current.success &&
    current.data.access === action &&
    new URL(current.data.url).origin === origin &&
    opensMediaType(current.data.types, viewerMediaType(file.name, file.mediaType)) &&
    (await toolStamp(current.data)) === stamp
  );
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
  await enforce(d, p, p.orgId, a.id, ["share", "apps", "download"], true);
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

export async function resolveSelection(d: Drive, p: Principal, id: string, launch?: OpenFileAction) {
  if (p.kind !== "app" || !/^fga_[a-z0-9]{32}$/.test(id)) throw missing();
  const row = await d.db
    .prepare(active + " AND g.app_id=?3 AND g.id=?4")
    .bind(p.orgId, d.now(), p.appId, id)
    .first<Resolved>();
  if (!row) throw missing();
  if (
    launch &&
    (row.owner !== launch.person ||
      row.org_id !== launch.workspace ||
      row.viewer_action !== launch.action ||
      row.action !== launch.access ||
      row.origin !== new URL(launch.url).origin)
  )
    throw missing();
  // A grant cannot outlive the grantor's right to share this item.
  // Membership events may arrive after the permission was withdrawn.
  if (d.filePrincipal) {
    const owner = await currentActor(d, {
      kind: "person",
      orgId: row.org_id,
      userId: row.owner,
      role: "owner",
      personal: false,
      scopes: [DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE],
    });
    if (owner?.kind !== "person") throw missing();
    try {
      const rule = await sharingControls(d, owner, row.file_id);
      const created = row.space_kind === "workspace" && row.created_by_type === "user" && row.created_by === row.owner;
      if (rule.limited || !rule.canShare || (row.space_kind === "team" && owner.role === "member") || (!rule.manager && !created))
        throw missing();
      await enforce(d, owner, row.org_id, row.file_id, ["share", "apps", "download"], true);
    } catch (error) {
      if (error instanceof DriveError && ["forbidden", "not_found", "blocked"].includes(error.code)) throw missing();
      throw error;
    }
  }
  if ((await restricted(d, p, p.orgId, [row.file_id], ["apps", "download"], true)).size) throw missing();
  const bound = await installation(d, p.orgId, p.appId, row.origin);
  if (bound.epoch !== row.installation) throw missing();
  if (launch && bound.actions?.run?.find((action) => action.id === launch.action)?.url !== launch.url) throw missing();
  if (
    row.viewer_action &&
    !(await validTool(
      bound.actions?.run,
      row.viewer_action,
      row.action_stamp,
      row.origin,
      { name: row.name, mediaType: row.media_type },
      row.action,
    ))
  )
    throw missing();
  return row;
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
export async function appMayFinish(d: Drive, id: string, orgId: string, appId: string, file: string, nextType?: string) {
  const p: Application = { kind: "app", orgId, appId, personal: false };
  try {
    const row = await resolveSelection(d, p, id);
    return (
      row.file_id === file && row.action === "edit" && !row.version_id && (!row.viewer_action || !nextType || row.media_type === nextType)
    );
  } catch (e) {
    if (e instanceof DriveError && e.code === "not_found") return false;
    throw e;
  }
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
