import { DRIVE_MAX_DEPTH, type DriveRole, type FileAccessSource, type FileLibraryRole } from "@admetos/contracts";
import { blockedItems, forRecipient } from "./rules.js";
import { EDITOR, KEEPER, MANAGER, NONE, permits, ROLE_LEVEL, roleFor, TEAM_LEVEL, VIEWER } from "./roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { canRead, canWrite, type Principal } from "../core/identity.js";
import { iso } from "../core/journal.js";
import type { FileRow, FolderRow } from "../core/rows.js";
import type { PageAccess } from "../page-access.js";

export async function ancestors(d: Drive, folderId: string | null): Promise<FolderRow[]> {
  if (!folderId) return [];
  const { results } = await d.db
    .prepare(
      `WITH RECURSIVE chain(id, depth) AS (SELECT ?, 0 UNION ALL SELECT f.parent_id, chain.depth + 1 FROM folder f JOIN chain ON f.id = chain.id WHERE f.parent_id IS NOT NULL AND chain.depth < ${DRIVE_MAX_DEPTH})
       SELECT folder.* FROM chain JOIN folder ON folder.id = chain.id ORDER BY chain.depth`,
    )
    .bind(folderId)
    .all<FolderRow>();
  return results;
}

export interface Node {
  kind: "file" | "folder";
  id: string;
  org_id: string;
  space_kind: FileRow["space_kind"];
  space_ref: string;
  parent: string | null;
}

export async function levelOn(
  d: Drive,
  p: Principal,
  node: Node,
  sources?: FileAccessSource[],
  inherited?: Map<number, string>,
  facts?: PageAccess,
): Promise<number> {
  if (
    (p.kind !== "person" || p.orgId !== node.org_id) &&
    !node.id.startsWith("root:") &&
    (await blockedItems(d, forRecipient(p), node.org_id, [node.id], p.kind === "person" ? ["external"] : ["apps"])).size
  )
    return NONE;
  return effectiveLevel(d, p, node, sources, inherited, facts);
}

/** Resolve discovery candidates from a single workspace. A caller cannot
 * use the raw grant evaluator without the corresponding recipient check. */
export async function pageLevels(d: Drive, p: Principal, nodes: Node[], facts: ReadonlyMap<string, PageAccess>) {
  const result = new Map<string, number>();
  if (!canRead(p)) return result;
  const local = nodes.filter((node) => node.org_id === p.orgId);
  for (let start = 0; start < local.length; start += 100) {
    const page = local.slice(start, start + 100);
    const blocked =
      p.kind === "person"
        ? null
        : await blockedItems(
            d,
            forRecipient(p),
            p.orgId,
            page.map((n) => n.id),
            ["apps"],
          );
    for (let i = 0; i < page.length; i += 5) {
      await Promise.all(
        page.slice(i, i + 5).map(async (node) => {
          if (blocked?.has(node.id)) return;
          const level = await effectiveLevel(d, p, node, undefined, undefined, facts.get(node.id));
          if (level >= VIEWER) result.set(node.id, level);
        }),
      );
    }
  }
  return result;
}

// Only after the delivery policy check, either on this item or on the
// entire same-workspace page containing it.
async function effectiveLevel(
  d: Drive,
  p: Principal,
  node: Node,
  sources?: FileAccessSource[],
  inherited?: Map<number, string>,
  facts?: PageAccess,
): Promise<number> {
  if (p.kind === "app" && p.selection)
    return p.orgId === node.org_id && p.selection.file === node.id && node.kind === "file" ? EDITOR : NONE;
  if (p.kind === "person" && p.guest) return p.guest.item === node.id && p.orgId === node.org_id ? ROLE_LEVEL[p.guest.role] : NONE;
  let base = NONE;
  let ceiling = MANAGER;
  if (node.space_kind === "team") {
    // One read for the team: whether it was deleted, and whether `p` is in it.
    const team = facts
      ? facts.known
        ? facts
        : null
      : await d.db
          .prepare(
            "SELECT deleted_at, (SELECT m.library_role FROM team_member m WHERE m.org_id = team.org_id AND m.team_id = team.team_id AND m.user_id = ?) AS member FROM team WHERE org_id = ? AND team_id = ?",
          )
          .bind(p.kind === "person" ? p.userId : "", node.org_id, node.space_ref)
          .first<{ deleted_at: number | null; member: FileLibraryRole | null }>();
    // A deleted team's space is an archive: its owners and admins keep it, and nothing else reaches it, not a
    // share or a link made before or after, so nothing can open it again.
    if (team && team.deleted_at !== null) {
      const keeper = p.kind === "person" && p.orgId === node.org_id && p.role !== "member";
      if (keeper) sources?.push({ via: "archive", role: "viewer" });
      return keeper ? KEEPER : NONE;
    }
    // A team Accounts named: its owners and admins manage it, its members edit it as their newest footing
    // says. Anyone else, and any team Drive never heard of, reaches nothing but what is shared with them.
    if (team && p.kind === "person" && p.orgId === node.org_id) {
      if (p.role !== "member") base = MANAGER;
      else if (team.member) {
        base = TEAM_LEVEL[team.member] ?? NONE;
        // An explicit team role is a ceiling within this library. A direct
        // editor grant made before a demotion cannot widen the member’s role.
        if (team.member !== "editor") {
          if (!sources) return base;
          // For a review include redundant direct and parent grants as well.
          // They stay visible so managers can remove them before a role change.
          ceiling = base;
        }
      }
    }
  } else if (p.orgId === node.org_id) {
    if (p.kind === "person") {
      const manager = p.role === "owner" || p.role === "admin";
      if (node.space_kind === "workspace") base = manager ? MANAGER : EDITOR;
      else if (node.space_kind === "private") {
        if (node.space_ref === p.userId) base = MANAGER;
        else if (
          manager &&
          (facts
            ? !!facts.departed
            : await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(node.org_id, node.space_ref).first())
        )
          base = MANAGER;
      } else if (manager) base = MANAGER;
    } else if (p.kind === "agent") {
      if (node.space_kind === "workspace") base = EDITOR;
    } else if (node.space_kind === "app" && node.space_ref === p.appId) base = MANAGER;
  }
  // No share grants more than EDITOR, so there is no reason to walk the
  // parent chain for a workspace member or another existing editor.
  const initial = roleFor(base);
  if (initial !== "none") sources?.push({ via: node.space_kind, role: initial });
  if ((base >= EDITOR && !sources) || p.kind === "app") return base;
  if (facts) return facts.grant_role ? Math.max(base, ROLE_LEVEL[facts.grant_role]) : base;
  const targets = [node.id, ...(await ancestors(d, node.parent)).map((f) => f.id)];
  const marks = targets.map(() => "?").join(",");
  const { results } = await d.db
    .prepare(
      `SELECT id, target_id, grantee_kind, grantee_id, role, expires_at FROM share WHERE target_id IN (${marks}) AND grantee_kind <> 'link' AND (expires_at IS NULL OR expires_at > ?)
      AND (grantee_kind<>'team' OR EXISTS(SELECT 1 FROM team_member m JOIN team t ON t.org_id=m.org_id AND t.team_id=m.team_id
        WHERE m.user_id=? AND m.org_id=share.org_id AND m.team_id=share.grantee_id AND t.deleted_at IS NULL))`,
    )
    .bind(...targets, d.now(), p.kind === "person" ? p.userId : "")
    .all<{ id: string; target_id: string; grantee_kind: string; grantee_id: string; role: DriveRole; expires_at: number | null }>();
  for (const s of results) {
    let reaches = false;
    if (p.kind === "person" && p.orgId === node.org_id)
      reaches =
        s.grantee_kind === "team" ||
        (s.grantee_kind === "person" && s.grantee_id === p.userId) ||
        (s.grantee_kind === "workspace" && s.grantee_id === p.orgId);
    // Another workspace's member reads only through a grant to their workspace, named as consent (ADR 0002).
    else if (p.kind === "person") reaches = s.grantee_kind === "workspace" && s.grantee_id === p.orgId && p.consent === s.id;
    else if (p.kind === "agent" && p.orgId === node.org_id) reaches = s.grantee_kind === "agent" && s.grantee_id === p.agentId;
    if (reaches) {
      base = Math.max(base, ROLE_LEVEL[s.role]);
      if (sources && s.target_id !== node.id) inherited?.set(sources.length, s.target_id);
      sources?.push({
        role: s.role,
        via:
          s.grantee_kind === "team"
            ? s.target_id === node.id
              ? "teamGrant"
              : "teamFolder"
            : s.target_id !== node.id
              ? "folder"
              : s.grantee_kind === "workspace"
                ? "group"
                : "direct",
        ...(s.target_id === node.id ? { grant: s.id } : {}),
        ...(s.expires_at === null ? {} : { expiresAt: iso(s.expires_at) }),
      });
    }
  }
  return Math.min(base, ceiling);
}

export const fileNode = (f: Pick<FileRow, "id" | "org_id" | "folder_id" | "space_kind" | "space_ref">): Node => ({
  kind: "file",
  id: f.id,
  org_id: f.org_id,
  space_kind: f.space_kind,
  space_ref: f.space_ref,
  parent: f.folder_id,
});

export const folderNode = (f: FolderRow): Node => ({
  kind: "folder",
  id: f.id,
  org_id: f.org_id,
  space_kind: f.space_kind,
  space_ref: f.space_ref,
  parent: f.parent_id,
});

export async function fileRow(d: Drive, id: string): Promise<FileRow | null> {
  return d.db
    .prepare("SELECT * FROM file WHERE id = ? AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=file.id)")
    .bind(id)
    .first<FileRow>();
}

export async function folderRow(d: Drive, id: string): Promise<FolderRow | null> {
  return d.db
    .prepare(
      "SELECT *, EXISTS(SELECT 1 FROM files_project WHERE folder_id=folder.id) meeting FROM folder WHERE id = ? AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=folder.id)",
    )
    .bind(id)
    .first<FolderRow>();
}

/** Resolve a current level for an item-scoped member restriction. */
export async function deliveryLevel(d: Drive, p: Principal, id: string): Promise<number> {
  return (id.startsWith("fld_") ? await folderFor(d, p, id, VIEWER) : await fileFor(d, p, id, VIEWER)).level;
}

/** Hide existence from unreadable callers. Only readers can learn that a mutation is forbidden. */
export async function fileFor(d: Drive, p: Principal, id: string, need: number): Promise<{ file: FileRow; level: number }> {
  const file = /^fil_[A-Za-z0-9]{16,40}$/.test(id) ? await fileRow(d, id) : null;
  if (!file || (need > VIEWER ? !canWrite(p) : !canRead(p))) throw new DriveError("not_found", "No such file");
  const level = await levelOn(d, p, fileNode(file));
  if (level < VIEWER) throw new DriveError("not_found", "No such file");
  if (!permits(level, need)) throw new DriveError("forbidden", "You may not change this file");
  return { file, level };
}

export async function folderFor(d: Drive, p: Principal, id: string, need: number): Promise<{ folder: FolderRow; level: number }> {
  const folder = /^fld_[A-Za-z0-9]{16,40}$/.test(id) ? await folderRow(d, id) : null;
  if (!folder || (need > VIEWER ? !canWrite(p) : !canRead(p))) throw new DriveError("not_found", "No such folder");
  const level = await levelOn(d, p, folderNode(folder));
  if (level < VIEWER) throw new DriveError("not_found", "No such folder");
  if (!permits(level, need)) throw new DriveError("forbidden", "You may not change this folder");
  return { folder, level };
}

/**
 * SQL true when the row aliased `t` (a file, folder or upload) lies in a deleted team's space: the same archive
 * `levelOn` answers, for the few paths that hold no principal (a link, an upload finishing, a share listing).
 */
export const archivedSql = (t: string) =>
  `(${t}.space_kind = 'team' AND EXISTS (SELECT 1 FROM team a WHERE a.org_id = ${t}.org_id AND a.team_id = ${t}.space_ref AND a.deleted_at IS NOT NULL))`;
