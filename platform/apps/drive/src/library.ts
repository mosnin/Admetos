import type {
  DriveCaller,
  DriveListing,
  FilesDirectory,
  FilesQuery,
  FilePreference,
  FilePreferenceAction,
  FilesDisplay,
  FolderColor,
} from "@admetos/contracts";
import { corrections, mayCorrect, reason, relevance } from "./relevance.js";
import { checkCollection } from "./organize.js";
import { kindSql, searchConditions } from "./filters.js";
import { DriveError, type Drive, type Principal, libraryRoleOf, roleFor, listFolder, visibleItem, visiblePage } from "./drive.js";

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
export async function preference(d: Drive, p: Principal, id: string, action: FilePreferenceAction, version?: string): Promise<void> {
  const item = await visibleItem(d, p, id);
  if (p.kind !== "person" || !item || (version && item.file?.versionId !== version)) throw new DriveError("not_found", "Item unavailable");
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
    ...((action === "open" || action === "forget") && item.file
      ? [
          d.db
            .prepare("UPDATE file_preference SET opened_version=?,opened_number=? WHERE org_id=? AND user_id=? AND target_id=?")
            .bind(action === "open" ? item.file.versionId : null, action === "open" ? item.file.version : null, p.orgId, p.userId, id),
        ]
      : []),
    d.db
      .prepare(
        "DELETE FROM file_preference WHERE org_id = ? AND user_id = ? AND target_id = ? AND starred_at IS NULL AND opened_at IS NULL AND color IS NULL AND dismissed_at IS NULL",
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
type Scope = { parent: string } | { kind: string; ref: string };
type Candidate = Preference & { score: number; grp: number; keyval: number | string; tie: string; total: number };

export function directory(d: Drive, p: Principal, at: FilesDirectory) {
  return listFolder(d, p, at, { read: (scope) => results(d, p, { ...at, view: "search" }, scope) });
}

export async function library(d: Drive, p: Principal, at: FilesQuery): Promise<DriveListing> {
  return { folder: null, ...(await results(d, p, at)) };
}

// The continuation is a sort position, never a grant. Inserting or removing
// earlier rows doesn't skip the next item. Renamed rows may move across the
// boundary, so the client de-duplicates and refreshes before bulk actions.
function boundary(cursor: string, desc: boolean, bind: (v: number | string) => string) {
  let value: unknown;
  try {
    if (cursor.length < 4096) value = JSON.parse(cursor);
  } catch {
    /* malformed */
  }
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    ![0, 1].includes(value[0]) ||
    !(typeof value[1] === "string" || Number.isSafeInteger(value[1])) ||
    typeof value[2] !== "string" ||
    typeof value[3] !== "string"
  )
    throw new DriveError("invalid", "Invalid cursor");
  const [grp, key, tie, id] = value.map(bind);
  return `WHERE grp>${grp} OR (grp=${grp} AND (keyval ${desc ? "<" : ">"} ${key} OR (keyval=${key} AND (tie,target_id) > (${tie},${id}))))`;
}

async function results(d: Drive, p: Principal, at: FilesQuery, scope?: Scope): Promise<Omit<DriveListing, "folder">> {
  if (p.kind !== "person") throw new DriveError("not_found", "Collection unavailable");
  const { browse } = at;
  if (!browse && at.cursor && !/^\d{1,9}$/.test(at.cursor)) throw new DriveError("invalid", "Invalid cursor");
  const offset = browse ? 0 : Number(at.cursor || 0);
  const trash = at.trashed === true;
  if (trash && !scope && at.view !== "apps") throw new DriveError("invalid", "Use a trash space");
  if (trash && !scope && p.role === "member") throw new DriveError("forbidden", "App trash is limited to workspace managers");
  const state = trash
    ? "trashed_at IS NOT NULL AND trashed_via IS NULL AND id NOT IN (SELECT target_id FROM file_deletion)"
    : "trashed_at IS NULL";
  const search = !scope && at.view === "search";
  const query = search ? (at.query ?? "").trim().slice(0, 200) : "";
  if (search && !query && !at.filters && !browse?.filters) return { folders: [], files: [] };
  const args: (number | string)[] = [p.orgId, p.userId, d.now(), p.role === "member" ? 0 : 1];
  const bind = (v: string | number) => "?" + args.push(v);
  const views: Record<FilesQuery["view"], [string, string]> = {
    collection: ["0", "n.modified"],
    recent: ["pref.opened_at IS NOT NULL", "pref.opened_at"],
    starred: ["pref.starred_at IS NOT NULL", "pref.starred_at"],
    shared: ["n.id IN (SELECT id FROM direct)", "n.modified"],
    apps: [trash ? "n.space_kind = 'app'" : "n.space_kind = 'app' AND n.parent IS NULL", "n.modified"],
    storage: ["n.bytes IS NOT NULL", "n.bytes"],
    search: ["1", "n.modified"],
  };
  if (!Object.hasOwn(views, at.view)) throw new DriveError("invalid", "Invalid view");
  let [filter, order] = views[at.view];
  if (at.view === "collection") {
    await checkCollection(d, p, at.collection ?? "");
    filter = `n.id IN (SELECT target_id FROM file_reference WHERE org_id=?1 AND user_id=?2 AND location=${bind(at.collection!)})`;
  }
  if (at.highlights) {
    if (at.view !== "recent" || scope || trash) throw new DriveError("invalid", "Invalid suggestions");
    filter = `n.bytes IS ${at.highlights === "folders" ? "" : "NOT "}NULL AND (pref.dismissed_at IS NULL OR max(coalesce(pref.opened_at,0),n.modified)>pref.dismissed_at)`;
    order = "max(coalesce(pref.opened_at,0),n.modified)";
  }
  let terms: string | null = null;
  if (scope) {
    filter =
      "parent" in scope
        ? "n.parent=" + bind(scope.parent)
        : `n.space_kind=${bind(scope.kind)} AND n.space_ref=${bind(scope.ref)}${trash ? "" : " AND n.parent IS NULL"}`;
    if (!trash && ("parent" in scope || scope.kind === "team" || scope.kind === "workspace")) {
      const key = "parent" in scope ? scope.parent : scope.kind === "team" ? "team:" + scope.ref : "workspace";
      // A limited entry is only a placement. The private tree and any
      // grantee are checked by the normal authorized set and visiblePage.
      filter = `(${filter}) OR n.id IN (SELECT root FROM files_anchor WHERE org_id=?1 AND location=${bind(key)})`;
    }
  }
  let conditions = "";
  if (at.filters?.tasks) {
    if (!at.taskCandidates || at.taskCandidates.length > 3000) throw new DriveError("unavailable", "Assignment search unavailable");
    conditions += " AND n.id IN (SELECT value FROM json_each(" + bind(JSON.stringify(at.taskCandidates)) + "))";
  }
  for (const filters of [at.filters, browse?.filters]) {
    if (!filters) continue;
    if (filters.within && !(await visibleItem(d, p, filters.within))?.folder) throw new DriveError("not_found", "Folder unavailable");
    if (filters.modifiedDays !== undefined && ![1, 7, 30, 365].includes(filters.modifiedDays))
      throw new DriveError("invalid", "Invalid date range");
    conditions += searchConditions(
      filters.modifiedDays ? { ...filters, modifiedSince: Math.max(0, d.now() - filters.modifiedDays * 86400000) } : filters,
      args,
    );
  }
  const cte = `
    WITH RECURSIVE
    direct(id) AS (
      SELECT target_id FROM share WHERE org_id = ?1 AND (expires_at IS NULL OR expires_at > ?3)
      AND ((grantee_kind = 'person' AND grantee_id = ?2) OR (grantee_kind = 'workspace' AND grantee_id = ?1)
       OR (grantee_kind='team' AND grantee_id IN (
        SELECT m.team_id FROM team_member m JOIN team t ON t.org_id=m.org_id AND t.team_id=m.team_id
        WHERE m.org_id=?1 AND m.user_id=?2 AND t.deleted_at IS NULL)))
    ),
    inherited(id) AS (
      SELECT id FROM direct
      UNION SELECT f.id FROM folder f JOIN inherited i ON f.parent_id = i.id WHERE f.org_id = ?1
    ),
    nodes(id, parent, space_kind, space_ref, name, modified, bytes, created_by_type, created_by, media_type) AS (
      SELECT id, folder_id, space_kind, space_ref, name, ${trash ? "trashed_at" : "updated_at"}, bytes, created_by_type, created_by, media_type FROM file
       WHERE org_id = ?1 AND ${state} AND scan = 'clean'
      UNION ALL
      SELECT id, parent_id, space_kind, space_ref, name, ${trash ? "trashed_at" : "coalesce(updated_at,created_at)"}, NULL, created_by_type, created_by, NULL FROM folder
       WHERE org_id = ?1 AND ${state}
    ),
    eligible AS (
      SELECT n.* FROM nodes n WHERE (
        n.space_kind = 'workspace'
        OR (n.space_kind = 'private' AND (n.space_ref = ?2 OR (?4 AND n.space_ref IN (SELECT user_id FROM departed WHERE org_id = ?1))))
        OR (n.space_kind = 'app' AND ?4)
        OR (n.space_kind = 'team' AND n.space_ref IN (SELECT team_id FROM team WHERE org_id=?1)
           AND (?4 OR n.space_ref IN (SELECT team_id FROM team_member WHERE org_id = ?1 AND user_id = ?2)))
        OR n.id IN (SELECT id FROM direct) OR n.parent IN (SELECT id FROM inherited)
      ) AND (?4 OR n.space_kind<>'team' OR n.space_ref NOT IN (SELECT team_id FROM team WHERE org_id=?1 AND deleted_at IS NOT NULL))
    )
    `;
  const filters = [...args];
  let score = "0";
  let words = query;
  if (query) {
    const namesOnly = !!(at.filters?.nameOnly || browse?.filters?.nameOnly);
    const related = !namesOnly && !query.includes('"') && d.semantic ? await d.semantic.query(p.orgId, query, 50).catch(() => []) : [];
    const ranked = relevance(query, namesOnly, related, bind);
    score = ranked.score;
    terms = ranked.terms;
    words = ranked.literal;
    order = "n.score";
    filter = "n.score>0";
  }
  const sort = browse?.sort ?? "default";
  const column = { name: "lower(n.name)", size: "coalesce(n.bytes,0)", updated: "n.modified", type: kindSql, default: order };
  if (!Object.hasOwn(column, sort)) throw new DriveError("invalid", "Invalid order");
  const desc = sort === "default" || !browse?.ascending;
  const after = browse && at.cursor ? boundary(at.cursor, desc, bind) : "";
  const joinPreference = "LEFT JOIN file_preference pref ON pref.org_id=?1 AND pref.user_id=?2 AND pref.target_id=n.id";
  const rows = await d.db
    .prepare(
      `${cte},
    ranked AS ${query ? "MATERIALIZED" : ""} (
     SELECT n.*,${score} AS score FROM eligible n
    ),
    authorized AS (
      SELECT n.id AS target_id,n.score, pref.starred_at, pref.opened_at,pref.color,
         ${scope || sort !== "default" ? "n.bytes IS NOT NULL" : "0"} AS grp, ${column[sort]} AS keyval,
         ${browse ? "lower(n.name)" : "''"} AS tie, count(*) OVER () AS total
      FROM ranked n ${joinPreference}
      WHERE (${filter})${conditions}
    )
    SELECT * FROM authorized ${after}
    ORDER BY grp, keyval ${desc ? "DESC" : "ASC"}, tie, target_id LIMIT ${at.highlights ? (at.highlights === "folders" ? 4 : 6) : PAGE + 1} OFFSET ?`,
    )
    .bind(...args, offset)
    .all<Candidate>();
  const page = rows.results.slice(0, PAGE);
  const out: Omit<DriveListing, "folder"> = { files: [], folders: [], order: [], preferences: {}, readOnly: [] };
  if (browse) out.total = page[0]?.total ?? 0;
  if (!page.length && !at.cursor && query && mayCorrect(query)) {
    // Reuse every filter and the same inherited-grant set. Bound both
    // transfer and edit-distance work, then recheck access before returning.
    const names = await d.db
      .prepare(
        `${cte}
      SELECT n.id,n.name FROM eligible n ${joinPreference} WHERE 1 ${conditions}
      ORDER BY n.modified DESC,n.id LIMIT 1200`,
      )
      .bind(...filters)
      .all<{ id: string; name: string }>();
    const options = corrections(query, names.results);
    if (options.length) {
      const found = await visiblePage(d, p, [...new Set(options.map((c) => c.id))]);
      for (const c of options) {
        const v = found.get(c.id);
        if ((v?.file ?? v?.folder)?.name === c.name) {
          out.suggestion = c.query;
          break;
        }
      }
    }
  }
  if (rows.results.length > PAGE) {
    const last = page[PAGE - 1]!;
    out.cursor = browse ? JSON.stringify([last.grp, last.keyval, last.tie, last.target_id]) : String(offset + PAGE);
  }
  const levels = new Map<string, number>();
  const visible = await visiblePage(
    d,
    p,
    page.map((r) => r.target_id),
    trash,
    levels,
  );
  for (const r of page) {
    const node = visible.get(r.target_id);
    if (!node) continue;
    if (node.folder) out.folders.push(node.folder);
    if (node.file) out.files.push(node.file);
    out.order!.push(r.target_id);
    const match = reason(r.score);
    if (match) (out.matches ??= {})[r.target_id] = match;
    if((node.file??node.folder)?.space.kind==="team"){
      const assignment=libraryRoleOf(levels.get(r.target_id)??0);
      if(assignment)(out.libraryRoles??={})[r.target_id]=assignment;
    }
    if (!node.writable) out.readOnly!.push(r.target_id);
    if (node.file && roleFor(levels.get(r.target_id) ?? 0) === "commenter") (out.commentOnly ??= []).push(r.target_id);
    if (r.color || r.opened_at !== null || r.starred_at !== null) out.preferences![r.target_id] = describe(r);
  }
  if (terms && out.files.length) {
    const snippets = await d.db
      .prepare(
        `SELECT file_id,snippet(file_text,1,'','','…',18) AS body
      FROM file_text WHERE file_text MATCH ? AND org_id=? AND file_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(terms, p.orgId, JSON.stringify(out.files.map((f) => f.id)))
      .all<{ file_id: string; body: string }>();
    out.snippets = Object.fromEntries(snippets.results.filter((r) => r.body).map((r) => [r.file_id, r.body.slice(0, 260)]));
    const cues = await d.db
      .prepare(
        `SELECT ct.file_id,ct.language,ct.body,MIN(CAST(ct.ms AS INTEGER)) AS ms
      FROM file_text_captions ct JOIN file f ON f.version_id=ct.version_id
      WHERE file_text_captions MATCH ? AND ct.org_id=? AND ct.file_id IN (SELECT value FROM json_each(?))
      GROUP BY ct.file_id`,
      )
      .bind(terms, p.orgId, JSON.stringify(out.files.map((f) => f.id)))
      .all<{ file_id: string; language: string; body: string; ms: number }>();
    for (const row of cues.results) {
      const s = Math.floor(row.ms / 1000);
      out.snippets[row.file_id] = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + " · " + row.body.slice(0, 225);
      (out.moments ??= {})[row.file_id] = { language: row.language, timeMs: row.ms };
    }
  }
  if (out.order!.length) {
    const keys = JSON.stringify(out.order);
    if (!scope || trash) {
      const parents = [...out.files.map((f) => [f.id, f.folderId] as const), ...out.folders.map((f) => [f.id, f.parentId] as const)];
      const resolved = await visiblePage(d, p, [...new Set(parents.flatMap(([, id]) => (id ? [id] : [])))]);
      out.locations = {};
      for (const [id, parent] of parents) {
        if (!parent) continue;
        const location = resolved.get(parent)?.folder;
        out.locations[id] = location ? { id: location.id, name: location.name } : null;
      }
    }
    const labels = await d.db
      .prepare(
        `SELECT a.target_id,l.id,l.name,a.value FROM file_assignment a JOIN files_label l ON a.label_id=l.id AND l.org_id=a.org_id
       WHERE a.org_id=? AND a.target_id IN (SELECT value FROM json_each(?)) ORDER BY l.name`,
      )
      .bind(p.orgId, keys)
      .all<{ target_id: string; id: string; name: string; value: string }>();
    for (const { target_id, ...label } of labels.results) ((out.labels ??= {})[target_id] ??= []).push(label);
    if (query && !at.filters?.nameOnly) {
      const rows = await d.db
        .prepare(
          `SELECT target_id, description,instr(lower(description),lower(?)) AS pos FROM file_details WHERE org_id=? AND target_id IN (SELECT value FROM json_each(?)) AND pos>0`,
        )
        .bind(words, p.orgId, keys)
        .all<{ target_id: string; description: string; pos: number }>();
      for (const r of rows.results)
        (out.snippets ??= {})[r.target_id] = (r.pos > 55 ? "…" : "") + r.description.slice(Math.max(0, r.pos - 55), r.pos + 156);
    }
  }
  return out;
}
