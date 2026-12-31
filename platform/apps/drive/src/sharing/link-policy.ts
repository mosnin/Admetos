import { DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { fileNode, fileRow, folderFor, folderNode, folderRow, levelOn } from "../access/authority.js";
import { forRecipient, restricted } from "../access/delivery.js";
import { mayLink, requireShare } from "../access/policy.js";
import { EDITOR, MANAGER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { canRead, type Principal } from "../core/identity.js";
import type { FileRow, FolderRow } from "../core/rows.js";
import { policy as sharingPolicy } from "../guest.js";
import type { UploadRow } from "../uploads/record.js";
import { sha256Hex } from "../util.js";

// People may review the requests they can still administer. Shared
// workspace editors can see only their own requests. A folder viewer,
// guest, app or agent cannot inspect anonymous activity.
export async function uploadLinkScope(d: Drive, p: Principal, id: string) {
  if (p.kind !== "person" || p.guest || !canRead(p)) throw new DriveError("not_found", "Unavailable");
  const { folder, level } = await folderFor(d, p, id, EDITOR);
  if (folder.trashed_at !== null || folder.space_kind === "app" || !mayLink(p.kind, level, folder.space_kind))
    throw new DriveError("not_found", "Unavailable");
  await requireShare(d, p, id, level, "link");
  const [settings, flags] = await Promise.all([sharingPolicy(d, p.orgId), restricted(d, forRecipient(null), p.orgId, [id], ["external"])]);
  return { all: level >= MANAGER, paused: !settings.links || !!flags.size };
}

/**
 * SQL true when the file request `s` is one its maker could not make with a role that is (or is not) an owner's
 * or admin's: `mayLink` over `levelOn`, written for a whole set. A person may link where they manage (their own
 * private space, a departed member's as an owner or admin, a standing team's or an app's as an owner or admin)
 * and anywhere in the workspace's space; a share never raises anyone to manager, and an archive never links.
 * `tests/requests.test.ts` holds it to `mayLink(levelOn(...))` over every kind of space and role.
 */
export function requestsLostSql(manager: boolean): string {
  const m = manager ? "1" : "0";
  return `NOT EXISTS (SELECT 1 FROM folder lf WHERE lf.id = s.target_id AND (
    lf.space_kind = 'workspace'
    OR (lf.space_kind = 'private' AND (lf.space_ref = s.created_by OR (${m} AND EXISTS (SELECT 1 FROM departed ld WHERE ld.org_id = lf.org_id AND ld.user_id = lf.space_ref))))
    OR (lf.space_kind = 'team' AND ${m} AND EXISTS (SELECT 1 FROM team lt WHERE lt.org_id = lf.org_id AND lt.team_id = lf.space_ref AND lt.deleted_at IS NULL))
    OR (lf.space_kind = 'app' AND ${m})))`;
}

export interface RequestRow {
  id: string;
  org_id: string;
  target_kind: string;
  target_id: string;
  role: string;
  expires_at: number;
  created_by: string;
  maker_role: "owner" | "admin" | "member";
  note: string | null;
}

/**
 * The live request a token names, and its folder, asked afresh on every call: a token that is malformed,
 * unknown, revoked or expired, a folder trashed or deleted, a workspace being deleted, and a maker who has
 * left or may no longer make a link there all answer the same "not found".
 */
export async function liveRequest(d: Drive, token: string): Promise<{ request: RequestRow; folder: FolderRow }> {
  const gone = () => new DriveError("not_found", "No such request");
  if (!/^dfr_[A-Za-z0-9]{32,64}$/.test(token)) throw gone();
  const request = await d.db
    .prepare("SELECT * FROM share WHERE link_hash = ? AND role = 'upload'")
    .bind(await sha256Hex(token))
    .first<RequestRow>();
  const folder = request ? await requestStands(d, request) : null;
  if (!request || !folder) throw gone();
  return { request, folder };
}

/** A distinct prefix and maker role keep all previously issued file and
 * upload-only capabilities separate from this read-only authority. */
export async function liveFolderLink(d: Drive, token: string) {
  const row = /^dfv_[A-Za-z0-9]{32,64}$/.test(token)
    ? await d.db
        .prepare(
          `SELECT * FROM share WHERE link_hash=? AND grantee_kind='link' AND role='viewer'
     AND target_kind='folder' AND created_by_type='user' AND maker_role IS NOT NULL`,
        )
        .bind(await sha256Hex(token))
        .first<RequestRow>()
    : null;
  const folder = row ? await requestStands(d, row) : null;
  if (!row || !folder) throw new DriveError("not_found", "This link is unavailable");
  return { share: row.id, root: folder.id, org: folder.org_id, kind: folder.space_kind, ref: folder.space_ref, expiresAt: row.expires_at };
}

/** The request's folder while the request still stands; null once anything that ends it has happened. */
async function requestStands(d: Drive, request: RequestRow): Promise<FolderRow | null> {
  if (request.target_kind !== "folder" || request.expires_at <= d.now()) return null;
  const folder = await folderRow(d, request.target_id);
  if (!folder || folder.trashed_at !== null || folder.org_id !== request.org_id || folder.space_kind === "app") return null;
  if ((await restricted(d, forRecipient(null), folder.org_id, [folder.id], request.role === "upload" ? ["external"] : ["external", "download"])).size)
    return null;
  const org = await d.db.prepare("SELECT deleting FROM org_usage WHERE org_id = ?").bind(folder.org_id).first<{ deleting: number }>();
  if (!org || org.deleting) return null;
  // The maker, held to the rule that let them make it. Leaving ends their requests outright, and a change of
  // role ends those it lowers below that rule (applyAccountsEvent), so a request that stands has a maker in the
  // workspace.
  const maker: Principal = {
    kind: "person",
    orgId: folder.org_id,
    userId: request.created_by,
    role: request.maker_role,
    personal: false,
    scopes: [DRIVE_WRITE_SCOPE],
  };
  if (!mayLink(maker.kind, await levelOn(d, maker, folderNode(folder)), folder.space_kind)) return null;
  return folder;
}

/** Whether the request an upload came through still stands. Every other upload answers true. */
export async function uploadStands(d: Drive, u: UploadRow): Promise<boolean> {
  if (u.by_type !== "link") return true;
  const share = await d.db
    .prepare("SELECT * FROM share WHERE id = ? AND grantee_kind = 'link' AND role IN ('upload', 'editor')")
    .bind(u.by_id)
    .first<RequestRow & { role: string }>();
  if (!share) return false;
  // An edit link's upload replaces its own file, and only while the link stands (decision 24).
  if (share.role === "editor") return u.replace_file_id === share.target_id && (await editLinkStands(d, share)) !== null;
  return (await requestStands(d, share)) !== null;
}

/** The edit link's file while the link stands: live, in a workspace with edit links on, and its maker still manages the file. */
async function editLinkStands(d: Drive, share: RequestRow): Promise<FileRow | null> {
  if (share.target_kind !== "file" || share.expires_at <= d.now()) return null;
  const file = await fileRow(d, share.target_id);
  if (!file || file.trashed_at !== null || file.org_id !== share.org_id || file.space_kind === "app") return null;
  if ((await restricted(d, forRecipient(null), file.org_id, [file.id], ["external", "download"])).size) return null;
  const org = await d.db
    .prepare("SELECT deleting, edit_links FROM org_usage WHERE org_id = ?")
    .bind(file.org_id)
    .first<{ deleting: number; edit_links: number }>();
  if (!org || org.deleting || org.edit_links !== 1) return null;
  const maker: Principal = {
    kind: "person",
    orgId: file.org_id,
    userId: share.created_by,
    role: share.maker_role,
    personal: false,
    scopes: [DRIVE_WRITE_SCOPE],
  };
  if ((await levelOn(d, maker, fileNode(file))) < MANAGER) return null;
  return file;
}

export async function liveEditLink(d: Drive, token: string): Promise<{ share: RequestRow; file: FileRow }> {
  const gone = () => new DriveError("not_found", "This link has expired");
  if (!/^dle_[A-Za-z0-9]{32,64}$/.test(token)) throw gone();
  const share = await d.db
    .prepare("SELECT * FROM share WHERE link_hash = ? AND grantee_kind = 'link' AND role = 'editor'")
    .bind(await sha256Hex(token))
    .first<RequestRow>();
  const file = share ? await editLinkStands(d, share) : null;
  if (!share || !file) throw gone();
  return { share, file };
}
