import type {
  DriveFile,
  DriveFolder,
  DriveGrantee,
  DriveRoomSummary,
  DriveShare,
  DriveShareRole,
  FileVersionInfo,
} from "@admetos/contracts";
import { fileFor, fileNode, folderFor, levelOn } from "../access/authority.js";
import { COMMENTER, CONTRIBUTE, EDITOR, KEEPER, LIBRARIAN, REMOVE, VIEWER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { canRead, canWrite, type Principal } from "../core/identity.js";
import { iso } from "../core/journal.js";
import { fileView, folderView, type FileRow } from "../core/rows.js";
import { pageAccess, type PageAccess } from "../page-access.js";

export async function getFile(
  d: Drive,
  p: Principal,
  id: string,
): Promise<{ file: DriveFile; level: number; versions: FileVersionInfo[]; shares: DriveShare[] }> {
  const { file, level } = await fileFor(d, p, id, VIEWER);
  const { results } = await d.db
    .prepare(
      `SELECT id, version, bytes, media_type, created_at,retained_at,retained_by,retained_for,created_by_type,created_by,change_note,note_revision,undo_until,retain_until,retain_reason,
    EXISTS(SELECT 1 FROM files_app_grant g WHERE g.file_id=file_version.file_id AND g.version_id=file_version.id AND g.revoked_at IS NULL AND g.expires_at>?)
    OR EXISTS(SELECT 1 FROM files_record WHERE version_id=file_version.id AND kind='signature' AND state='completed')
    OR EXISTS(SELECT 1 FROM files_approval a WHERE a.version_id=file_version.id AND (a.state='approved' OR (a.state='pending' AND a.due_at>?))) AS protected
    FROM file_version WHERE file_id = ? AND scan='clean' ORDER BY version DESC`,
    )
    .bind(d.now(), d.now(), file.id)
    .all<{
      id: string;
      version: number;
      bytes: number;
      media_type: string;
      created_at: number;
      retained_at: number | null;
      retained_by: string | null;
      retained_for: string | null;
      created_by_type: "user" | "agent" | "app" | "link";
      created_by: string;
      change_note: string | null;
      note_revision: number;
      protected: number;
      undo_until: number | null;
      retain_until: number | null;
      retain_reason: string | null;
    }>();
  const invited = p.kind === "person" && !!p.guest;
  const shares = !invited && level >= EDITOR ? await sharesOf(d, "file", file.id) : [];
  const manager =
    p.kind === "person" && level >= REMOVE && (level >= LIBRARIAN || (file.created_by_type === "user" && file.created_by === p.userId));
  const versions = results.map((v) => ({
    id: v.id,
    version: v.version,
    bytes: v.bytes,
    mediaType: v.media_type,
    createdAt: iso(v.created_at),
    ...(p.kind === "person" && !invited && p.orgId === file.org_id
      ? {
          editor: { type: v.created_by_type, ...(v.created_by_type === "user" ? { id: v.created_by } : {}) },
          note: {
            text: v.change_note ?? "",
            revision: v.note_revision,
            editable:
              level >= CONTRIBUTE && canWrite(p) && (level >= LIBRARIAN || (v.created_by_type === "user" && v.created_by === p.userId)),
          },
        }
      : {}),
    ...(v.retained_at !== null && p.kind === "person"
      ? {
          retained: {
            at: iso(v.retained_at),
            canRelease: !v.protected && (manager || (level >= CONTRIBUTE && v.retained_by === p.userId)),
            ...(level >= CONTRIBUTE && v.retained_for ? { forApp: v.retained_for } : {}),
            ...(v.retain_until ? { until: iso(v.retain_until) } : {}),
            ...(v.retain_reason ? { reason: v.retain_reason } : {}),
          },
        }
      : p.kind === "person" && v.undo_until && v.undo_until > d.now()
        ? { retained: { at: iso(v.created_at), until: iso(v.undo_until), canRelease: false, undo: true } }
        : {}),
    ...(v.retained_at === null && !v.protected && manager && v.id !== file.version_id && (v.undo_until ?? 0) <= d.now()
      ? { removable: true }
      : {}),
  }));
  if (invited)
    return {
      file: { ...fileView(file), folderId: null },
      level,
      versions: versions
        .filter((v) => v.id === file.version_id)
        .map(({ id, version, bytes, mediaType, createdAt }) => ({ id, version, bytes, mediaType, createdAt })),
      shares: [],
    };
  return { file: fileView(file), level, versions, shares };
}

function roomSummary(file: Pick<FileRow, "trashed_at">, level: number): Pick<DriveRoomSummary, "role" | "trashed"> {
  return {
    role: level >= LIBRARIAN ? "manager" : level >= CONTRIBUTE ? "editor" : level === COMMENTER ? "commenter" : "viewer",
    trashed: file.trashed_at !== null || level === KEEPER,
  };
}

/** Collab can list hundreds of file rooms. Check one page against current
 * file state and membership in a single D1 snapshot, with no version lists,
 * content, names or share details. This is only for same-workspace people.
 * An individual join, write, or access by an agent uses roomAccess. */
export async function roomAccessPage(d: Drive, p: Principal, ids: string[]): Promise<DriveRoomSummary[]> {
  if (p.kind !== "person" || p.guest || !canRead(p)) throw new DriveError("forbidden", "File access required");
  if (!Array.isArray(ids) || ids.length > 200 || ids.some((id) => typeof id !== "string" || !/^fil_[A-Za-z0-9]{16,40}$/.test(id)))
    throw new DriveError("invalid", "Choose up to 200 files");
  if (!ids.length) return [];
  const picked = JSON.stringify([...new Set(ids)]);
  const [files, grants] = await d.db.batch([
    d.db
      .prepare(
        `SELECT f.id,f.org_id,f.folder_id,f.space_kind,f.space_ref,f.trashed_at
      FROM json_each(?2) j CROSS JOIN file f WHERE f.id=j.value AND f.org_id=?1
      AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id)`,
      )
      .bind(p.orgId, picked),
    d.db.prepare(pageAccess).bind(p.orgId, p.userId, d.now(), picked),
  ]);
  const rights = new Map((grants!.results as unknown as PageAccess[]).map((row) => [row.id, row]));
  const result: DriveRoomSummary[] = [];
  for (const file of files!.results as unknown as Pick<
    FileRow,
    "id" | "org_id" | "folder_id" | "space_kind" | "space_ref" | "trashed_at"
  >[]) {
    const level = await levelOn(d, p, fileNode(file), undefined, undefined, rights.get(file.id));
    if (level >= VIEWER) result.push({ id: file.id, ...roomSummary(file, level) });
  }
  return result;
}

/**
 * How far `p` reaches a file, for its room in the collab service (ADR 0073): the same check as reading it,
 * whether it is in the trash (its room then takes no new comments), and its versions newest first (a comment
 * anchors to one). A file `p` cannot read is "not found", as everywhere else.
 */
export async function roomAccess(
  d: Drive,
  p: Principal,
  id: string,
): Promise<{ role: "viewer" | "commenter" | "editor" | "manager"; trashed: boolean; versionIds: string[] }> {
  const { file, level } = await fileFor(d, p, id, VIEWER);
  const { results } = await d.db
    .prepare("SELECT id FROM file_version WHERE file_id = ? ORDER BY version DESC")
    .bind(file.id)
    .all<{ id: string }>();
  // An archive's room is read only, as a trashed file's is: `trashed` is what the room reads that from.
  return { ...roomSummary(file, level), versionIds: results.map((v) => v.id) };
}

/** A folder `p` may see, trashed or not, with how many live files and folders sit directly in it, and its shares for an editor. */
export async function getFolder(
  d: Drive,
  p: Principal,
  id: string,
): Promise<{ folder: DriveFolder; level: number; items: number; shares: DriveShare[] }> {
  const { folder, level } = await folderFor(d, p, id, VIEWER);
  const n = await d.db
    .prepare(
      "SELECT (SELECT COUNT(*) FROM folder WHERE parent_id = ? AND trashed_at IS NULL) + (SELECT COUNT(*) FROM file WHERE folder_id = ? AND trashed_at IS NULL) AS n",
    )
    .bind(folder.id, folder.id)
    .first<{ n: number }>();
  const shares = level >= EDITOR ? await sharesOf(d, "folder", folder.id) : [];
  return { folder: folderView(folder), level, items: n?.n ?? 0, shares };
}

async function sharesOf(d: Drive, kind: "file" | "folder", id: string): Promise<DriveShare[]> {
  const { results } = await d.db
    .prepare("SELECT * FROM share WHERE target_kind = ? AND target_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at")
    .bind(kind, id, d.now())
    .all<{
      id: string;
      target_kind: "file" | "folder";
      target_id: string;
      grantee_kind: string;
      grantee_id: string;
      role: DriveShareRole;
      expires_at: number | null;
      created_at: number;
    }>();
  return results.map((s) => ({
    id: s.id,
    target: { kind: s.target_kind, id: s.target_id },
    grantee: (s.grantee_kind === "team"
      ? { kind: "team", teamId: s.grantee_id }
      : s.grantee_kind === "person"
        ? { kind: "person", userId: s.grantee_id }
        : s.grantee_kind === "agent"
          ? { kind: "agent", agentId: s.grantee_id }
          : s.grantee_kind === "workspace"
            ? { kind: "workspace", orgId: s.grantee_id }
            : { kind: "link" }) as DriveGrantee,
    role: s.role,
    expiresAt: s.expires_at === null ? null : iso(s.expires_at),
    createdAt: iso(s.created_at),
  }));
}
