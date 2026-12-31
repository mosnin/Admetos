import { DRIVE_MAX_DEPTH, type DriveReadOptions, type FolderLinkPage } from "@admetos/contracts";
import { enforce, forRecipient, restricted } from "./access/delivery.js";
import { DriveError, type Drive } from "./core/context.js";
import { streamVersion } from "./items/content.js";
import { liveViewFile } from "./sharing/requests.js";
import { liveFolderLink } from "./sharing/link-policy.js";

const gone = () => new DriveError("not_found", "This link is unavailable");
const pageSize = 100;
type Link = Awaited<ReturnType<typeof liveFolderLink>>;
type Row = { id: string; name: string; kind: "folder" | "file"; version_id: string; bytes: number; media_type: string };

/** Resolve the parent chain in the SAME read as the listing or version. A
 * detached file, a move out of the tree, or a revoked grant must never be
 * readable using a previous page's ids. Stop at the root, including for
 * breadcrumbs, and never enumerate author information or older versions. */
const within = (file: boolean) => `WITH RECURSIVE path(id,parent_id,name,depth) AS (
  SELECT id,parent_id,name,0 FROM folder
  WHERE id=${file ? "(SELECT folder_id FROM file WHERE id=?1)" : "?1"}
    AND org_id=?2 AND space_kind=?3 AND space_ref=?4 AND trashed_at IS NULL
  UNION ALL
  SELECT f.id,f.parent_id,f.name,p.depth+1 FROM folder f JOIN path p ON f.id=p.parent_id
  WHERE p.id<>?5 AND p.depth<${DRIVE_MAX_DEPTH} AND f.org_id=?2 AND f.space_kind=?3
    AND f.space_ref=?4 AND f.trashed_at IS NULL
), allowed AS (
  SELECT 1 FROM share s JOIN path p ON p.id=s.target_id
  JOIN org_usage o ON o.org_id=s.org_id
  WHERE p.id=?5 AND s.id=?6 AND s.expires_at>?7 AND o.deleting=0
    AND s.org_id=?2 AND s.role='viewer' AND s.target_kind='folder' AND s.grantee_kind='link'
    AND (?3<>'team' OR EXISTS (SELECT 1 FROM team WHERE org_id=?2 AND team_id=?4 AND deleted_at IS NULL))
    AND (?3<>'private' OR s.created_by=?4 OR (s.maker_role IN ('owner','admin')
      AND EXISTS (SELECT 1 FROM departed WHERE org_id=?2 AND user_id=?4)))
)`;

function params(d: Drive, link: Link, id: string) {
  return [id, link.org, link.kind, link.ref, link.root, link.share, d.now()];
}

export async function browseLink(d: Drive, token: string, folder?: string, cursor?: string): Promise<FolderLinkPage> {
  if (token.startsWith("dlk_")) {
    if (folder !== undefined || cursor !== undefined) throw gone();
    const file = await liveViewFile(d, token);
    const { id, name, bytes, media_type: mediaType, version_id: versionId } = file;
    return {
      path: [{ id, name }],
      items: [{ kind: "file", id, name, versionId, bytes, mediaType }],
      expiresAt: new Date(file.link_expiry).toISOString(),
    };
  }
  const link = await liveFolderLink(d, token);
  const id = folder ?? link.root;
  if (!/^fld_[A-Za-z0-9]{16,40}$/.test(id) || (cursor !== undefined && !/^\d{1,9}$/.test(cursor))) throw gone();
  const start = Number(cursor ?? 0);
  const args = params(d, link, id);
  const [trail, children] = await d.db.batch([
    d.db
      .prepare(
        `${within(false)}
      SELECT id,name FROM path WHERE EXISTS (SELECT 1 FROM allowed) ORDER BY depth DESC`,
      )
      .bind(...args),
    d.db
      .prepare(
        `${within(false)}
      SELECT * FROM (
        SELECT id,name,'folder' AS kind,NULL AS version_id,NULL AS bytes,NULL AS media_type FROM folder
        WHERE parent_id=?1 AND org_id=?2 AND space_kind=?3 AND space_ref=?4 AND trashed_at IS NULL
        UNION ALL
        SELECT id,name,'file',version_id,bytes,media_type FROM file
        WHERE folder_id=?1 AND org_id=?2 AND space_kind=?3 AND space_ref=?4 AND trashed_at IS NULL AND scan='clean'
      ) WHERE EXISTS (SELECT 1 FROM allowed)
      ORDER BY kind DESC, name COLLATE NOCASE, id LIMIT ${pageSize + 1} OFFSET ?8`,
      )
      .bind(...args, start),
  ]);
  if (!trail?.results.length || !children) throw gone();
  const rows = children.results as Row[];
  const mask=await restricted(d,forRecipient(null),link.org,[id,...rows.map(r=>r.id)],["external","download"]);
  if(mask.has(id))throw gone();
  return {
    path: trail.results as FolderLinkPage["path"],
    items: rows
      .slice(0, pageSize).filter(r=>!mask.has(r.id))
      .map((r) =>
        r.kind === "folder"
          ? { kind: "folder", id: r.id, name: r.name }
          : { kind: "file", id: r.id, name: r.name, versionId: r.version_id, bytes: r.bytes, mediaType: r.media_type },
      ),
    expiresAt: new Date(link.expiresAt).toISOString(),
    ...(rows.length > pageSize ? { cursor: String(start + pageSize) } : {}),
  };
}

export async function linkedContent(d: Drive, token: string, id: string, opts: DriveReadOptions) {
  if (!/^fil_[A-Za-z0-9]{16,40}$/.test(id) || !opts.versionId || !/^ver_[A-Za-z0-9]{16,40}$/.test(opts.versionId)) throw gone();
  if (token.startsWith("dlk_")) {
    const file = await liveViewFile(d, token);
    if (file.id !== id || file.version_id !== opts.versionId) throw gone();
    return streamVersion(d, file, { bytes: file.bytes, media_type: file.media_type, object_key: file.linked_object }, opts);
  }
  const link = await liveFolderLink(d, token);
  const v = await d.db
    .prepare(
      `${within(true)}
    SELECT f.name,v.bytes,v.media_type,v.object_key FROM file f
    JOIN file_version v ON f.version_id=v.id AND v.file_id=f.id
    WHERE f.id=?1 AND f.org_id=?2 AND f.space_kind=?3 AND f.space_ref=?4
      AND f.trashed_at IS NULL AND f.scan='clean' AND v.scan='clean'
      AND v.id=?8 AND EXISTS (SELECT 1 FROM allowed)`,
    )
    .bind(...params(d, link, id), opts.versionId)
    .first<{ name: string; bytes: number; media_type: string; object_key: string }>();
  if (!v) throw gone();
  await enforce(d,forRecipient(null),link.org,id,["external","download"]);
  return streamVersion(d, v, v, opts);
}
