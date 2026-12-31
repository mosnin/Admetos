import type { DriveFile, DriveFolder, DriveListing, DriveSpace } from "@admetos/contracts";
import { ancestors, archivedSql, folderFor, folderNode, levelOn, type Node } from "../access/authority.js";
import { forRecipient, restricted } from "../access/delivery.js";
import { CONTRIBUTE, libraryRoleOf, VIEWER } from "../access/roles.js";
import { visiblePage } from "../access/visibility.js";
import { DriveError, type Drive } from "../core/context.js";
import { canRead, canWrite, type Principal } from "../core/identity.js";
import { fileView, folderView, spaceKey, type FileRow, type FolderRow } from "../core/rows.js";
import { ensureOrg } from "../storage/capacity.js";

/** Bound the two kinds of children independently. Callers that only browse
 * folders can stop as soon as a page has fewer than 100 folders. Internal
 * consumers that need the complete set retain their existing unpaged read. */
async function childrenOf(d: Drive, where: string, args: string[], page?: { cursor?: string }) {
  if (page?.cursor && !/^\d{1,9}$/.test(page.cursor)) throw new DriveError("invalid", "Invalid folder cursor");
  const offset = Number(page?.cursor || 0);
  const limit = page ? " LIMIT 101 OFFSET ?" : "";
  where += " AND id NOT IN (SELECT target_id FROM file_deletion)";
  const values = page ? [...args, offset] : args;
  const [fo, fi] = await Promise.all([
    d.db
      .prepare(`SELECT * FROM folder WHERE ${where.replace("PARENT", "parent_id")} ORDER BY name COLLATE NOCASE, id${limit}`)
      .bind(...values)
      .all<FolderRow>(),
    d.db
      .prepare(
        `SELECT * FROM file WHERE ${where.replace("PARENT", "folder_id")}${page ? " AND scan = 'clean'" : ""} ORDER BY name COLLATE NOCASE, id${limit}`,
      )
      .bind(...values)
      .all<FileRow>(),
  ]);
  return {
    folders: (page ? fo.results.slice(0, 100) : fo.results).map(folderView),
    files: (page ? fi.results.slice(0, 100) : fi.results).map(fileView),
    ...(page && (fo.results.length > 100 || fi.results.length > 100) ? { cursor: String(offset + 100) } : {}),
  };
}

async function visibleToTool<T extends { files: DriveFile[]; folders: DriveFolder[] }>(
  d: Drive,
  p: Principal,
  org: string,
  children: T,
): Promise<T> {
  if (p.kind === "person" && p.orgId === org) return children;
  const ids = [...children.files, ...children.folders].map((item) => item.id);
  const hidden = await restricted(d, forRecipient(p), org, ids, p.kind === "person" ? ["external"] : ["apps"]);
  return {
    ...children,
    files: children.files.filter((row) => !hidden.has(row.id)),
    folders: children.folders.filter((row) => !hidden.has(row.id)),
  };
}

export async function listFolder(
  d: Drive,
  p: Principal,
  at: { space?: DriveSpace; folderId?: string | null; trashed?: boolean },
  page?: { cursor?: string; read?: (scope: { parent: string } | { kind: string; ref: string }) => Promise<Omit<DriveListing, "folder">> },
): Promise<DriveListing> {
  if (!canRead(p)) throw new DriveError("not_found", "No such folder");
  await ensureOrg(d, p.orgId, p.kind !== "agent" && p.personal);
  const trashed = at.trashed ? "IS NOT NULL" : "IS NULL";
  if (at.folderId) {
    const { folder, level } = await folderFor(d, p, at.folderId, VIEWER);
    const [children, path] = await Promise.all([
      page?.read ? page.read({ parent: folder.id }) : childrenOf(d, `PARENT = ? AND trashed_at ${trashed}`, [folder.id], page),
      pathTo(d, p, folder),
    ]);
    const visible: Omit<DriveListing, "folder"> = await visibleToTool(d, p, folder.org_id, children);
    const role = folder.space_kind === "team" ? libraryRoleOf(level) : undefined;
    return {
      folder: folderView(folder),
      writable: canWrite(p) && level >= CONTRIBUTE && folder.trashed_at === null,
      path,
      ...visible,
      ...(role ? { libraryRoles: { ...visible.libraryRoles, [folder.id]: role } } : {}),
    };
  }
  const s = p.kind === "app" ? ({ kind: "app", appId: p.appId } as const) : (at.space ?? ({ kind: "workspace" } as const));
  const key = spaceKey(s);
  const level = await levelOn(d, p, {
    kind: "folder",
    id: `root:${key.kind}:${key.ref}`,
    org_id: p.orgId,
    space_kind: key.kind,
    space_ref: key.ref,
    parent: null,
  });
  // The trash lists everything trashed in the space, wherever it was.
  const where = at.trashed ? `trashed_at IS NOT NULL AND trashed_via IS NULL` : `trashed_at IS NULL AND PARENT IS NULL`;
  // A team's space someone cannot reach is not found, the same whether or not the team exists.
  if (level < VIEWER && key.kind === "team") throw new DriveError("not_found", "No such space");
  if (level < VIEWER) {
    // No standing in the space: only what was shared with `p` directly, at the root of their view.
    return { folder: null, folders: [], files: at.trashed ? [] : await sharedWith(d, p) };
  }
  const children = page?.read
    ? await page.read(key)
    : await childrenOf(d, `org_id = ? AND space_kind = ? AND space_ref = ? AND ${where}`, [p.orgId, key.kind, key.ref], page);
  return { folder: null, writable: canWrite(p) && level >= CONTRIBUTE, ...(await visibleToTool(d, p, p.orgId, children)) };
}

/**
 * The folders above `folder`, outermost first, as far up as `p` may see: a member of the space sees the whole
 * chain, someone reaching a folder only through a share sees it from the shared folder down.
 */
async function pathTo(d: Drive, p: Principal, folder: FolderRow): Promise<DriveFolder[]> {
  const chain = await ancestors(d, folder.parent_id);
  if (!chain.length) return [];
  const root: Node = {
    kind: "folder",
    id: `root:${folder.space_kind}:${folder.space_ref}`,
    org_id: folder.org_id,
    space_kind: folder.space_kind,
    space_ref: folder.space_ref,
    parent: null,
  };
  const seen: FolderRow[] = [];
  if ((await levelOn(d, p, root)) >= VIEWER) seen.push(...chain);
  else
    for (const f of chain) {
      if ((await levelOn(d, p, folderNode(f))) < VIEWER) break;
      seen.push(f);
    }
  return seen.reverse().map(folderView);
}

/** Files shared with this person or agent directly (the "Shared with me" view). */
export async function sharedWith(d: Drive, p: Principal): Promise<DriveFile[]> {
  if (p.kind === "app") return [];
  const [kind, gid] = p.kind === "person" ? ["person", p.userId] : ["agent", p.agentId];
  const { results } = await d.db
    .prepare(
      `SELECT DISTINCT file.* FROM share JOIN file ON file.id = share.target_id WHERE share.target_kind = 'file'
      AND ((share.grantee_kind = ? AND share.grantee_id = ?) OR (share.grantee_kind='team' AND EXISTS(
        SELECT 1 FROM team_member m JOIN team t ON t.org_id=m.org_id AND t.team_id=m.team_id
        WHERE m.user_id=? AND m.org_id=share.org_id AND m.team_id=share.grantee_id AND t.deleted_at IS NULL))) AND share.org_id = ? AND file.trashed_at IS NULL AND NOT ${archivedSql("file")} AND (share.expires_at IS NULL OR share.expires_at > ?) ORDER BY file.name LIMIT 200`,
    )
    .bind(kind, gid, p.kind === "person" ? p.userId : "", p.orgId, d.now())
    .all<FileRow>();
  if (p.kind === "agent") return (await visibleToTool(d, p, p.orgId, { files: results.map(fileView), folders: [] })).files;
  return results.map(fileView);
}

export async function search(
  d: Drive,
  p: Principal,
  query: string,
  opts: { semantic?: boolean; limit?: number } = {},
): Promise<DriveFile[]> {
  if (!canRead(p)) return [];
  const limit = Math.max(0, Math.min(opts.limit ?? 20, 50));
  const seen = new Set<string>();
  const out: DriveFile[] = [];
  const accept = async (ids: string[]) => {
    const next = [...new Set(ids)].filter((id) => !seen.has(id));
    if (!next.length) return false;
    const visible = await visiblePage(d, p, next);
    for (const id of next) {
      seen.add(id);
      const file = visible.get(id)?.file;
      if (file) out.push(file);
      if (out.length >= limit) break;
    }
    return true;
  };
  // Directory filters run in the index and each page is reauthorized
  // here against the live file and delivery policy. A rejected page
  // doesn't truncate the following matches.
  const pageSize = p.kind === "person" ? 80 : 32;
  for (let offset = 0; out.length < limit; offset += pageSize) {
    const page = await d.text.query(p.orgId, query, pageSize, { actor: p, now: d.now(), offset });
    if (!(await accept(page)) || page.length < pageSize) break;
  }
  if (out.length < limit && opts.semantic !== false && d.semantic)
    await accept(await d.semantic.query(p.orgId, query, limit * 2).catch(() => []));
  return out;
}
