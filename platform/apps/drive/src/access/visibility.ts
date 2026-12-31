import { effectiveLevel, fileNode, fileRow, folderNode, folderRow, levelOn, restricted } from "./authority.js";
import { CONTRIBUTE, VIEWER } from "./roles.js";
import type { Drive } from "../core/context.js";
import { canRead, canWrite, type Principal } from "../core/identity.js";
import { fileView, folderView, type FileRow, type FolderRow } from "../core/rows.js";
import { agentPageAccess, pageAccess, type PageAccess } from "../page-access.js";

/** Recheck a candidate (including one from personal history) before displaying it.
 * This uses the content authority, including inherited grants, teams and archives. */
export async function visibleItem(d: Drive, p: Principal, id: string) {
  if (!canRead(p)) return null;
  if (id.startsWith("fld_")) {
    const folder = await folderRow(d, id);
    if (!folder || folder.org_id !== p.orgId || folder.trashed_at !== null) return null;
    const level = await levelOn(d, p, folderNode(folder));
    return level >= VIEWER ? { folder: folderView(folder), writable: level >= CONTRIBUTE && canWrite(p) } : null;
  }
  const file = await fileRow(d, id);
  if (!file || file.org_id !== p.orgId || file.trashed_at !== null || file.scan !== "clean") return null;
  const level = await levelOn(d, p, fileNode(file));
  return level >= VIEWER ? { file: fileView(file), writable: level >= CONTRIBUTE && canWrite(p) } : null;
}

/** Resolve a discovery page without a separate D1 round-trip for each
 * workspace item. Re-read live records and rights, including inherited grants
 * and team archives, just as a direct open does. */
export async function visiblePage(d: Drive, p: Principal, ids: string[], trashed = false, levels?: Map<string, number>) {
  const visible = new Map<string, NonNullable<Awaited<ReturnType<typeof visibleItem>>>>();
  if (!canRead(p) || !ids.length) return visible;
  const args = [p.orgId, JSON.stringify(ids)];
  const state = trashed
    ? "trashed_at IS NOT NULL AND trashed_via IS NULL AND id NOT IN (SELECT target_id FROM file_deletion)"
    : "trashed_at IS NULL";
  // Keep the bounded ID set on the left. An IN filter plus org_id would
  // otherwise scan the tenant index for every page on a fresh D1 database.
  const picked = "(SELECT DISTINCT value AS picked_id FROM json_each(?2))";
  const [files, folders, grants] = await d.db.batch([
    d.db
      .prepare(`SELECT f.* FROM ${picked} CROSS JOIN file f WHERE f.id=picked_id AND f.org_id=?1 AND ${state} AND f.scan='clean'`)
      .bind(...args),
    d.db.prepare(`SELECT f.* FROM ${picked} CROSS JOIN folder f WHERE f.id=picked_id AND f.org_id=?1 AND ${state}`).bind(...args),
    ...(p.kind === "person" && !p.guest
      ? [d.db.prepare(pageAccess).bind(p.orgId, p.userId, d.now(), args[1])]
      : p.kind === "agent"
        ? [d.db.prepare(agentPageAccess).bind(p.orgId, p.agentId, d.now(), args[1])]
        : []),
  ]);
  const facts = new Map(((grants?.results ?? []) as unknown as PageAccess[]).map((row) => [row.id, row]));
  const rows = [...(files!.results as unknown as FileRow[]), ...(folders!.results as unknown as FolderRow[])];
  const denied = new Set<string>();
  if (p.kind !== "person") {
    for (let start = 0; start < rows.length; start += 100) {
      const chunk = rows.slice(start, start + 100).map((r) => r.id);
      for (const id of await restricted(d, p, p.orgId, chunk, ["apps"], true)) denied.add(id);
    }
  }
  for (let start = 0; start < rows.length; start += 5) {
    await Promise.all(
      rows.slice(start, start + 5).map(async (row) => {
        if (denied.has(row.id)) return;
        const access = facts.get(row.id);
        // Recheck the Trash itself when reopening a search or an exact
        // selection. A surviving file grant alone is insufficient after
        // a library departure. Use the same snapshot as the content rows.
        if (trashed && p.kind === "person") {
          if (p.guest || (row.space_kind === "team" && (!access?.known || (p.role === "member" && !access.member)))) return;
          if (row.space_kind === "app" && p.role === "member") return;
          if (row.space_kind === "private" && row.space_ref !== p.userId && (p.role === "member" || !access?.departed)) return;
        }
        const level = await effectiveLevel(d, p, "folder_id" in row ? fileNode(row) : folderNode(row), undefined, undefined, access);
        if (level < VIEWER) return;
        levels?.set(row.id, level);
        const writable = level >= CONTRIBUTE && canWrite(p);
        visible.set(row.id, "folder_id" in row ? { file: fileView(row), writable } : { folder: folderView(row), writable });
      }),
    );
  }
  return visible;
}
