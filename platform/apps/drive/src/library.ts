import { moreExcerpts,firstTextBytes,matchSnippet,cleanExcerpt } from "./text-sections.js";
import { documentRow } from "./search.js";
import { lookupLocations, matchOffset, type Point } from "./search-locations.js";
import { freezeMatches, selectionPage } from "./selection.js";
import { currentGrant } from "./page-access.js";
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
import { libraryRoleOf, roleFor } from "./access/roles.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import type { Principal } from "./core/identity.js";
import { listFolder } from "./items/list.js";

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

export async function directory(d: Drive, p: Principal, at: FilesDirectory) {
  if (at.selection && at.selection.op!=="start") {
    if (p.kind!=="person") throw new DriveError("not_found","Selection unavailable");
    return selectionPage(d,p,at.selection);
  }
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
  return `(grp>${grp} OR (grp=${grp} AND (keyval ${desc ? "<" : ">"} ${key} OR (keyval=${key} AND (tie,target_id) > (${tie},${id})))))`;
}

async function results(d: Drive, p: Principal, at: FilesQuery, scope?: Scope): Promise<Omit<DriveListing, "folder">> {
  if (p.kind !== "person") throw new DriveError("not_found", "Collection unavailable");
  const { browse } = at;
  if (at.selection && (!browse || at.selection.op!=="start" || at.cursor || at.highlights || !p.filesSession || p.guest))
    throw new DriveError("invalid","Select a filtered listing");
  if (!browse && at.cursor && !/^\d{1,9}$/.test(at.cursor)) throw new DriveError("invalid", "Invalid cursor");
  const offset = browse ? 0 : Number(at.cursor || 0);
  const search = !scope && at.view === "search";
  // A Trash search is explicit, name-only, and uses the same space
  // authority as opening each Trash separately. A share with a file or
  // folder is never standing in somebody else's private or app Trash.
  const trashSearch = search && at.filters?.in === "trash";
  if (at.trashed && !scope && at.view !== "apps") throw new DriveError("invalid", "Use a trash space");
  if (at.trashed && !scope && p.role === "member") throw new DriveError("forbidden", "App trash is limited to workspace managers");
  if (trashSearch && p.guest) throw new DriveError("not_found", "Collection unavailable");
  const trash = at.trashed === true || trashSearch;
  const state = trash
    ? "trashed_at IS NOT NULL AND trashed_via IS NULL AND id NOT IN (SELECT target_id FROM file_deletion)"
    : "trashed_at IS NULL";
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
  let collection = "";
  if (at.view === "collection") {
    await checkCollection(d, p, at.collection ?? "");
    collection = bind(at.collection!);
  }
  if (at.highlights) {
    if (at.view !== "recent" || scope || trash) throw new DriveError("invalid", "Invalid suggestions");
    filter = `n.bytes IS ${at.highlights === "folders" ? "" : "NOT "}NULL AND (pref.dismissed_at IS NULL OR max(coalesce(pref.opened_at,0),n.modified)>pref.dismissed_at)`;
    order = "max(coalesce(pref.opened_at,0),n.modified)";
  }
  let terms: string | null = null;
  // Push parent and sparse membership checks into both branches of
  // the union. In particular, a placed private folder should not turn
  // a lookup of its public siblings into an account-wide file scan.
  let sparse = "";
  let placed = "";
  let fileWhere = "",
    folderWhere = "";
  if (scope) {
    const here =
      "parent" in scope
        ? "PARENT=" + bind(scope.parent)
        : `space_kind=${bind(scope.kind)} AND space_ref=${bind(scope.ref)}${trash ? "" : " AND PARENT IS NULL"}`;
    fileWhere = " AND " + here.replace("PARENT", "folder_id");
    const local = here.replace("PARENT", "parent_id");
    folderWhere = " AND " + local;
    if (!trash && ("parent" in scope || scope.kind === "team" || scope.kind === "workspace")) {
      const key = "parent" in scope ? scope.parent : scope.kind === "team" ? "team:" + scope.ref : "workspace";
      // Keep each seek on its own index. A single OR across unrelated
      // indexes can scan every folder in the workspace, even for an empty
      // leaf. UNION counts each placement once.
      placed = `(SELECT id AS hit FROM folder WHERE org_id=?1 AND ${local}
        UNION SELECT root AS hit FROM files_anchor WHERE org_id=?1 AND location=${bind(key)}) CROSS JOIN `;
      folderWhere = " AND id=hit";
    }
    filter = "1";
  } else if (at.view === "shared" || at.view === "collection") {
    const keys =
      at.view === "shared"
        ? "SELECT DISTINCT id AS hit FROM direct"
        : "SELECT DISTINCT target_id AS hit FROM file_reference WHERE org_id=?1 AND user_id=?2 AND location=" + collection;
    sparse = `(${keys}) CROSS JOIN `;
    fileWhere = folderWhere = " AND id=hit";
    filter = "1";
  } else if (!at.highlights && (at.view === "recent" || at.view === "starred")) {
    sparse = `(SELECT target_id AS hit FROM file_preference WHERE org_id=?1 AND user_id=?2 AND ${at.view === "recent" ? "opened_at" : "starred_at"} IS NOT NULL) CROSS JOIN `;
    fileWhere = folderWhere = " AND id=hit";
  } else if (at.highlights) {
    if (at.highlights === "folders") fileWhere = " AND 0";
    else folderWhere = " AND 0";
  } else if (at.view === "storage") folderWhere = " AND 0";
  let conditions = "";
  if (at.filters?.tasks) {
    if (!at.taskCandidates || at.taskCandidates.length > 3000) throw new DriveError("unavailable", "Assignment search unavailable");
    conditions += " AND n.id IN (SELECT value FROM json_each(" + bind(JSON.stringify(at.taskCandidates)) + "))";
  }
  for (const filters of [at.filters, browse?.filters]) {
    if (!filters) continue;
    if (filters.in === "trash" && !trashSearch) throw new DriveError("invalid","Use Search to find deleted items");
    if ((filters.recipient || filters.sharedBy || filters.via) && (!search || p.guest))
      throw new DriveError("invalid", "Search active files to filter shares");
    // A sharing constraint must never be relaxed when searching deleted names.
    if (trash && (filters.recipient || filters.sharedBy || filters.via)) return {files: [], folders: [], total: 0, order: []};
    if (filters.within && !(await visibleItem(d, p, filters.within))?.folder) throw new DriveError("not_found", "Folder unavailable");
    if (filters.modifiedDays !== undefined && ![1, 7, 30, 365].includes(filters.modifiedDays))
      throw new DriveError("invalid", "Invalid date range");
    conditions += searchConditions(
      {
        ...filters,
        ...(filters.modifiedDays ? {modifiedSince: Math.max(0, d.now() - filters.modifiedDays * 86400000)} : {}),
        ...(trashSearch ? {nameOnly: true} : {}),
      },
      args,
    );
  }
  const cte = `
    WITH RECURSIVE
    direct(id) AS (
      SELECT s.target_id FROM share s WHERE ${currentGrant}
    ),
    inherited(id) AS (
      SELECT id FROM direct
      UNION SELECT f.id FROM folder f JOIN inherited i ON f.parent_id = i.id WHERE f.org_id = ?1
    ),
    nodes(id, parent, space_kind, space_ref, name, modified, bytes, created_by_type, created_by, media_type${at.selection ? ",version_id":""}) AS ${scope ? "NOT MATERIALIZED" : ""} (
      SELECT id, folder_id, space_kind, space_ref, name, ${trash ? "trashed_at" : "updated_at"}, bytes, created_by_type, created_by, media_type${at.selection ? ",version_id":""} FROM ${sparse}file
       WHERE org_id = ?1 AND ${state} AND scan = 'clean'${fileWhere}
      UNION ALL
      SELECT id, parent_id, space_kind, space_ref, name, ${trash ? "trashed_at" : "coalesce(updated_at,created_at)"}, NULL, created_by_type, created_by, NULL${at.selection ? ",NULL":""} FROM ${placed || sparse}folder
       WHERE org_id = ?1 AND ${state}${folderWhere}
    ),
    eligible AS ${scope ? "NOT MATERIALIZED" : ""} (
      SELECT n.* FROM nodes n WHERE (
        n.space_kind = 'workspace'
        OR (n.space_kind = 'private' AND (n.space_ref = ?2 ${trashSearch ? "" : "OR (?4 AND n.space_ref IN (SELECT user_id FROM departed WHERE org_id = ?1))"}))
        OR (n.space_kind = 'app' AND ?4)
        OR (n.space_kind = 'team' AND n.space_ref IN (SELECT team_id FROM team WHERE org_id=?1)
           AND (?4 OR n.space_ref IN (SELECT team_id FROM team_member WHERE org_id = ?1 AND user_id = ?2)))
        ${trashSearch ? "" : "OR n.id IN (SELECT id FROM direct) OR n.parent IN (SELECT id FROM inherited)"}
      ) AND (?4 OR n.space_kind<>'team' OR n.space_ref NOT IN (SELECT team_id FROM team WHERE org_id=?1 AND deleted_at IS NOT NULL))
    )
    `;
  const filters = [...args];
  let score = "0";
  let words = query;
  if (query) {
    const namesOnly = trashSearch || !!(at.filters?.nameOnly || browse?.filters?.nameOnly);
    const related = !namesOnly && !query.includes('"') && d.semantic ? await d.semantic.query(p.orgId, query, 50).catch(() => []) : [];
    const ranked = relevance(query, namesOnly, related, bind);
    score = ranked.score;
    terms = ranked.terms;
    words = ranked.literal;
    order = "n.score";
  }
  const sort = browse?.sort ?? "default";
  const column = { name: "lower(n.name)", size: "coalesce(n.bytes,0)", updated: "n.modified", type: kindSql, default: order };
  if (!Object.hasOwn(column, sort)) throw new DriveError("invalid", "Invalid order");
  const desc = sort === "default" || !browse?.ascending;
  const after = browse && at.cursor ? boundary(at.cursor, desc, bind) : "";
  const joinPreference = "LEFT JOIN file_preference pref ON pref.org_id=?1 AND pref.user_id=?2 AND pref.target_id=n.id";
  // Materialize only the fields used for ranking. Apply user filters
  // before the score, and join personal display state only on the final
  // page unless it is itself a filter or the requested sort order.
  const restrictions = [query ? "score>0" : "", after].filter(Boolean);
  const preferences = !!at.filters?.starred || !!browse?.filters?.starred || at.view === "recent" || at.view === "starred";
  const key = sort === "default" && query ? "score" : column[sort];
  const group = !browse?.mixed && (scope || sort !== "default") ? "n.bytes IS NOT NULL" : "0";
  const count = browse ? `(SELECT count(*) FROM ranked ${query ? "WHERE score>0" : ""})` : "0";
  const limited = at.highlights ? (at.highlights === "folders" ? 4 : 6) : PAGE + 1;
  const rankedSql = `${cte},
      ranked AS ${query ? "MATERIALIZED" : "NOT MATERIALIZED"} (
       SELECT n.id AS target_id,${at.selection && !query ? "1" : score} AS score,${group} AS grp,
        ${at.selection ? "n.modified,n.parent,n.version_id,n.bytes," : ""}
        ${key === "score" ? "" : key + " AS keyval,"}${browse ? "lower(n.name)" : "''"} AS tie
       FROM eligible n ${preferences ? joinPreference : ""}
       WHERE (${query ? "1" : filter})${conditions}
      )`;
  if(at.selection) {
    const orderBy = `grp,${key === "score" ? "score":"keyval"} ${desc?"DESC":"ASC"},tie,target_id`;
    const {folder,...snapshot} = await freezeMatches(d,p,trash,rankedSql,orderBy,args);
    return snapshot;
  }
  const rows = await d.db
    .prepare(
      `${rankedSql},
      limited AS (
       SELECT *${key === "score" ? ",score AS keyval" : ""} FROM ranked
       ${restrictions.length ? "WHERE " + restrictions.join(" AND ") : ""}
       ORDER BY grp,keyval ${desc ? "DESC" : "ASC"},tie,target_id LIMIT ${limited} OFFSET ?
      )
      SELECT l.*,pref.starred_at,pref.opened_at,pref.color,${count} AS total
      FROM limited l LEFT JOIN file_preference pref ON pref.org_id=?1 AND pref.user_id=?2 AND pref.target_id=l.target_id
      ORDER BY l.grp,l.keyval ${desc ? "DESC" : "ASC"},l.tie,l.target_id`,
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
      const found = await visiblePage(d, p, [...new Set(options.map((c) => c.id))], trash);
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
    if ((node.file ?? node.folder)?.space.kind === "team") {
      const assignment = libraryRoleOf(levels.get(r.target_id) ?? 0);
      if (assignment) (out.libraryRoles ??= {})[r.target_id] = assignment;
    }
    if (!node.writable) out.readOnly!.push(r.target_id);
    if (node.file && roleFor(levels.get(r.target_id) ?? 0) === "commenter") (out.commentOnly ??= []).push(r.target_id);
    if (r.color || r.opened_at !== null || r.starred_at !== null) out.preferences![r.target_id] = describe(r);
  }
  if (terms && out.files.length) {
    // An exact filename hit is already explained. Avoid enumerating
    // unrelated FTS snippets for a ubiquitous name or extension.
    const matchedText = out.files.filter((f) => ["File contents", "Exact text"].includes(out.matches?.[f.id] ?? ""));
    const documents=new Map(matchedText.filter(f=>f.mediaType==="application/zip"||f.mediaType==="application/pdf").map(f=>[f.id,f.versionId]));
    const snippets = matchedText.length
      ? await d.db
          .prepare(
            `SELECT file_id,${matchSnippet("file_text")} AS body,${documents.size?matchOffset:"0"} AS pos
      FROM file_text WHERE file_text MATCH ?1 AND org_id=?2 AND rowid IN (
       SELECT ${documentRow("j.value")} FROM json_each(?3) j
      ) AND file_id IN (SELECT value FROM json_each(?3))`,
          )
          .bind(terms, p.orgId, JSON.stringify(matchedText.map((f) => f.id)))
          .all<{ file_id: string; body: string; pos:number|null }>()
      : { results: [] };
    out.snippets = Object.fromEntries(snippets.results.filter((r) => r.body).map((r) => [r.file_id, cleanExcerpt(r.body,documents.has(r.file_id))]));
    const points:Point[]=[];
    for(const {file_id,pos} of snippets.results){
      const version=documents.get(file_id);
      if(version&&pos&&pos>0)points.push([file_id,version,pos]);
    }
    for(const [index,location] of await lookupLocations(d,p.orgId,points))
      (out.textLocations??={})[points[index]![0]]=location;
    const remaining=matchedText.filter(f=>f.bytes>firstTextBytes&&!out.snippets?.[f.id]);
    for(const [id,body] of await moreExcerpts(d,p.orgId,terms,remaining.map(f=>f.id)))out.snippets[id]=body;
    const cues = await d.db
      .prepare(
        `SELECT ct.file_id,ct.language,ct.body,MIN(CAST(ct.ms AS INTEGER)) AS ms
      FROM file_text_captions ct JOIN file f ON f.id=ct.file_id AND f.version_id=ct.version_id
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
    if (query && !trash && !at.filters?.nameOnly) {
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
