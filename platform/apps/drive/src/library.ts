import type { DriveCaller, DriveListing, FilesQuery, FilePreference, FilePreferenceAction, FilesDisplay, FolderColor } from "@admetos/contracts";
import { searchConditions } from "./filters.js";
import { DriveError, type Drive, type Principal, visibleItem, visiblePage } from "./drive.js";

type Preference = { color: FolderColor | null; target_id: string; starred_at: number | null; opened_at: number | null };

const describe = (r: Preference): FilePreference => ({
  ...(r.color ? { color: r.color } : {}),
  ...(r.starred_at !== null ? { starred: true } : {}),
  ...(r.opened_at !== null ? { openedAt: new Date(r.opened_at).toISOString() } : {}),
});

export async function personalize(d: Drive, c: DriveCaller, listing: DriveListing): Promise<DriveListing> {
  const ids = [...listing.files, ...listing.folders].map((f) => f.id);
  if (!ids.length) return listing;
  const rows = await d.db
    .prepare(
      "SELECT target_id, starred_at, opened_at,color FROM file_preference WHERE org_id = ? AND user_id = ? AND target_id IN (SELECT value FROM json_each(?))",
    )
    .bind(c.orgId, c.userId, JSON.stringify(ids))
    .all<Preference>();
  return { ...listing, preferences: Object.fromEntries(rows.results.map((r) => [r.target_id, describe(r)])) };
}

/** Only a visit, never a thumbnail fetch or a read by an app/agent, changes Recents. */
export async function preference(d: Drive, p: Principal, id: string, action: FilePreferenceAction): Promise<void> {
  if (p.kind !== "person" || !(await visibleItem(d, p, id))) throw new DriveError("not_found", "Item unavailable");
  if (typeof action === "object" && !id.startsWith("fld_")) throw new DriveError("invalid", "Only folders have colors");
  const column = typeof action === "object" ? "color" : action === "open" || action === "forget" ? "opened_at" : "starred_at";
  const when = typeof action === "object" ? action.color : action === "open" || action === "star" ? d.now() : null;
  await d.db.batch([
    d.db
      .prepare(
        `INSERT INTO file_preference (org_id, user_id, target_id, ${column}) VALUES (?, ?, ?, ?)
      ON CONFLICT (org_id, user_id, target_id) DO UPDATE SET ${column} = excluded.${column}`,
      )
      .bind(p.orgId, p.userId, id, when),
    d.db
      .prepare(
        "DELETE FROM file_preference WHERE org_id = ? AND user_id = ? AND target_id = ? AND starred_at IS NULL AND opened_at IS NULL AND color IS NULL",
      )
      .bind(p.orgId, p.userId, id),
  ]);
}

/** The default sort applies to folders. Each collection retains its own
 * meaningful order, such as the time a file was last opened. */
export async function display(d: Drive, c: DriveCaller, value?: FilesDisplay): Promise<FilesDisplay> {
  if (value) {
    await d.db
      .prepare(
        `INSERT INTO files_display (org_id,user_id,layout,sort_by,ascending)
      VALUES (?,?,?,?,?) ON CONFLICT(org_id,user_id) DO UPDATE SET
      layout=excluded.layout,sort_by=excluded.sort_by,ascending=excluded.ascending`,
      )
      .bind(c.orgId, c.userId, value.layout, value.sort, value.ascending ? 1 : 0)
      .run();
    return value;
  }
  const row = await d.db
    .prepare("SELECT layout,sort_by,ascending FROM files_display WHERE org_id=? AND user_id=?")
    .bind(c.orgId, c.userId)
    .first<{ layout: FilesDisplay["layout"]; sort_by: FilesDisplay["sort"]; ascending: number }>();
  return row ? { layout: row.layout, sort: row.sort_by, ascending: row.ascending === 1 } : { layout: "list", sort: "name", ascending: true };
}

const PAGE = 100;

/** Candidate pages. Filter out inaccessible spaces *before* paging, so unrelated
 * private data can't displace a person's results. A live check through visiblePage
 * is still required before any name or metadata leaves the service. */
export async function library(d: Drive, p: Principal, at: FilesQuery): Promise<DriveListing> {
  if (p.kind !== "person") throw new DriveError("not_found", "Collection unavailable");
  if (at.cursor && !/^\d{1,9}$/.test(at.cursor)) throw new DriveError("invalid", "Invalid cursor");
  const offset = Number(at.cursor || 0);
  const appTrash = at.trashed === true;
  if (appTrash && at.view !== "apps") throw new DriveError("invalid", "Use a trash space");
  if (appTrash && p.role === "member") throw new DriveError("forbidden", "App trash is limited to workspace managers");
  const state = appTrash
    ? "trashed_at IS NOT NULL AND trashed_via IS NULL AND id NOT IN (SELECT target_id FROM file_deletion)"
    : "trashed_at IS NULL";
  const query = (at.query ?? "").trim().slice(0, 200);
  const matches = new Set<string>();
  if (at.view === "search") {
    if (!query && !at.filters) return { folder: null, folders: [], files: [] };
  }
  if (at.view === "search" && query && !at.filters?.nameOnly) {
    for (const id of await d.text.query(p.orgId, query, 500)) matches.add(id);
    if (d.semantic) for (const id of await d.semantic.query(p.orgId, query, 50)) matches.add(id);
  }
  // All values are bound. Only the fixed clauses below enter SQL.
  const filters: Record<FilesQuery["view"], [string, string]> = {
    recent: ["pref.opened_at IS NOT NULL", "pref.opened_at"],
    starred: ["pref.starred_at IS NOT NULL", "pref.starred_at"],
    shared: ["n.id IN (SELECT id FROM direct)", "n.modified"],
    apps: [appTrash ? "n.space_kind = 'app'" : "n.space_kind = 'app' AND n.parent IS NULL", "n.modified"],
    storage: ["n.bytes IS NOT NULL", "n.bytes"],
    search: ["instr(lower(n.name), lower(?5)) OR n.id IN (SELECT value FROM json_each(?6))", "n.modified"],
  };
  const [filter, order] = filters[at.view];
  const bind: (number | string)[] = [p.orgId, p.userId, d.now(), p.role === "member" ? 0 : 1];
  if (at.view === "search") bind.push(query, JSON.stringify([...matches]));
  const conditions = at.view === "search" && at.filters ? searchConditions(at.filters, bind) : "";
  const rows = await d.db
    .prepare(
      `
    WITH RECURSIVE
    direct(id) AS (
      SELECT target_id FROM share WHERE org_id = ?1 AND (expires_at IS NULL OR expires_at > ?3)
      AND ((grantee_kind = 'person' AND grantee_id = ?2) OR (grantee_kind = 'workspace' AND grantee_id = ?1))
    ),
    inherited(id) AS (
      SELECT id FROM direct
      UNION SELECT f.id FROM folder f JOIN inherited i ON f.parent_id = i.id WHERE f.org_id = ?1
    ),
    nodes(id, parent, space_kind, space_ref, name, modified, bytes, created_by_type, created_by, media_type) AS (
      SELECT id, folder_id, space_kind, space_ref, name, ${appTrash ? "trashed_at" : "updated_at"}, bytes, created_by_type, created_by, media_type FROM file
       WHERE org_id = ?1 AND ${state} AND scan = 'clean'
      UNION ALL
      SELECT id, parent_id, space_kind, space_ref, name, ${appTrash ? "trashed_at" : "coalesce(updated_at, created_at)"}, NULL, created_by_type, created_by, NULL FROM folder
       WHERE org_id = ?1 AND ${state}
    )
    SELECT n.id AS target_id, pref.starred_at, pref.opened_at,pref.color FROM nodes n
      LEFT JOIN file_preference pref ON pref.org_id = ?1 AND pref.user_id = ?2 AND pref.target_id = n.id
      WHERE (${filter})${conditions} AND (
        n.space_kind = 'workspace'
        OR (n.space_kind = 'private' AND (n.space_ref = ?2 OR (?4 AND n.space_ref IN (SELECT user_id FROM departed WHERE org_id = ?1))))
        OR (n.space_kind = 'app' AND ?4)
        OR (n.space_kind = 'team' AND (?4 OR n.space_ref IN (SELECT team_id FROM team_member WHERE org_id = ?1 AND user_id = ?2)))
        OR n.id IN (SELECT id FROM direct) OR n.parent IN (SELECT id FROM inherited)
      )
    ORDER BY ${order} DESC, n.id LIMIT ${PAGE + 1} OFFSET ?`,
    )
    .bind(...bind, offset)
    .all<Preference>();
  const out: DriveListing = { folder: null, files: [], folders: [], order: [], preferences: {}, readOnly: [] };
  if (rows.results.length > PAGE) out.cursor = String(offset + PAGE);
  const page = rows.results.slice(0, PAGE);
  const visible = await visiblePage(
    d,
    p,
    page.map((r) => r.target_id),
    appTrash,
  );
  for (const r of page) {
    const node = visible.get(r.target_id);
    if (!node) continue;
    if (node.folder) out.folders.push(node.folder);
    if (node.file) out.files.push(node.file);
    out.order!.push(r.target_id);
    if (!node.writable) out.readOnly!.push(r.target_id);
    out.preferences![r.target_id] = describe(r);
  }
  return out;
}
