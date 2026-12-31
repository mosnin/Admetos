import { DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE, FileViewerTool, OpenFileAction, opensMediaType, viewerMediaType } from "@admetos/contracts";
import { enforce, forRecipient, restricted } from "./delivery.js";
import { sharingControls } from "./review.js";
import { DriveError, type Drive } from "../core/context.js";
import type { Person, Principal } from "../core/identity.js";
import { currentActor } from "../current.js";
import { canonicalJson, sha256Hex } from "../util.js";

type Application = Extract<Principal, { kind: "app" }>;

export type Grant = {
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

export type Resolved = Grant & {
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

export const missing = () => new DriveError("not_found", "Selection unavailable");

export const active = `SELECT g.*,f.name,f.space_kind,f.created_by_type,f.created_by,v.id revision,v.media_type,v.bytes,v.object_key
 FROM files_app_grant g JOIN file f ON f.id=g.file_id AND f.org_id=g.org_id
 JOIN file_version v ON v.file_id=f.id AND v.id=coalesce(g.version_id,f.version_id)
 WHERE g.org_id=?1 AND g.expires_at>?2 AND g.revoked_at IS NULL
 AND f.trashed_at IS NULL AND f.scan='clean' AND v.scan='clean'
 AND f.space_kind<>'app' AND (f.space_kind<>'team' OR EXISTS(SELECT 1 FROM team WHERE org_id=f.org_id AND team_id=f.space_ref AND deleted_at IS NULL))
 AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=g.file_id)
 AND NOT EXISTS (SELECT 1 FROM departed WHERE org_id=g.org_id AND user_id=g.owner)
 AND NOT EXISTS (SELECT 1 FROM org_usage WHERE org_id=g.org_id AND deleting=1)`;

export async function installation(d: Drive, org: string, app: string, origin: string) {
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
export const matching = `org_id=? AND owner=? AND file_id=? AND app_id=? AND origin=? AND installation=?
  AND viewer_action=? AND action=? AND action_stamp=? AND version_id IS ?
  AND revoked_at IS NULL AND expires_at>?`;

export function matchingArgs(p: Person, key: ToolKey, now: number) {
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

export async function validTool(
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
      await enforce(d, forRecipient(owner), row.org_id, row.file_id, ["share", "apps", "download"]);
    } catch (error) {
      if (error instanceof DriveError && ["forbidden", "not_found", "blocked"].includes(error.code)) throw missing();
      throw error;
    }
  }
  if ((await restricted(d, forRecipient(p), p.orgId, [row.file_id], ["apps", "download"])).size) throw missing();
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
