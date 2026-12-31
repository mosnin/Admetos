import type { DriveListing, FilesSelection, FilesSelectionInput } from "@admetos/contracts";
import { libraryRoleOf, roleFor } from "./access/roles.js";
import { visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { canRead, type Principal } from "./core/identity.js";

type Person = Extract<Principal, { kind: "person" }>;
type Scope = { org: string; user: string; session: string };
type Receipt = {
  id: string;
  expires: number;
  trash: number;
  confirmed: number | null;
  exclusions: string;
  total: number;
  files: number;
  bytes: number;
  pages: number;
};
type Entry = [id: string, modified: number, parent: string | null, version: string | null];

const unavailable = () => new DriveError("not_found", "Selection unavailable");
const conflict = () => new DriveError("conflict", "Review the current results before selecting again");
const TTL = 30 * 60_000;
const empty = (): DriveListing => ({ folder: null, folders: [], files: [] });

function actor(p: Person): Scope {
  if (!canRead(p) || p.guest || !p.filesSession) throw unavailable();
  return { org: p.orgId, user: p.userId, session: p.filesSession };
}

async function load(d: Drive, scope: Scope, id: string): Promise<Receipt> {
  const row = await d.db
    .prepare(
      `SELECT id,trash,expires,confirmed,exclusions,pages,total,files,bytes
   FROM files_selection WHERE id=? AND org_id=? AND user_id=? AND session_key=? AND expires>?`,
    )
    .bind(id, scope.org, scope.user, scope.session, d.now())
    .first<Receipt>();
  if (!row) throw unavailable();
  return row;
}
function summary(r: Receipt): FilesSelection {
  return {
    id: r.id,
    expiresAt: new Date(r.expires).toISOString(),
    total: r.total,
    pages: r.pages,
    files: r.files,
    folders: r.total - r.files,
    bytes: r.bytes,
    trash: !!r.trash,
    confirmed: r.confirmed !== null,
    excluded: (JSON.parse(r.exclusions) as string[]).length,
  };
}

/** Capture exactly the ranked set the session may browse, in one D1
 * transaction. A page holds 100 references. No query, content, file name,
 * URL or auth grant is stored. The SQL fragments are made by library.ts. */
export async function freezeMatches(
  d: Drive,
  p: Person,
  trash: boolean,
  ranked: string,
  ordered: string,
  args: (string | number)[],
): Promise<DriveListing> {
  const a = actor(p),
    id = "sel_" + crypto.randomUUID().replaceAll("-", "");
  const now = d.now();
  const params = [...args, id];
  const ref = "?" + params.length;
  await d.db.batch([
    d.db
      .prepare(
        `DELETE FROM files_selection WHERE id IN (
       SELECT id FROM files_selection WHERE org_id=? AND user_id=? ORDER BY created DESC,rowid DESC LIMIT -1 OFFSET 3
   )`,
      )
      .bind(a.org, a.user),
    d.db
      .prepare(
        `INSERT INTO files_selection(id,org_id,user_id,session_key,created,expires,trash)
     SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=? AND deleting=1)
       AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=? AND user_id=?)`,
      )
      .bind(id, a.org, a.user, a.session, now, now + TTL, Number(trash), a.org, a.org, a.user),
    d.db
      .prepare(
        `${ranked},
     numbered AS (SELECT target_id,modified,parent,version_id,bytes,
       (row_number() OVER(ORDER BY ${ordered})-1) AS idx FROM ranked WHERE score>0 ORDER BY ${ordered} LIMIT 100001)
     INSERT INTO files_selection_page(selection_id,page,entries,n,files,bytes)
       SELECT ${ref},idx/100,json_group_array(json_array(target_id,modified,parent,version_id) ORDER BY idx),
         count(*),count(bytes),coalesce(sum(bytes),0)
       FROM numbered WHERE EXISTS(SELECT 1 FROM files_selection WHERE id=${ref})
       GROUP BY idx/100`,
      )
      .bind(...params),
    d.db
      .prepare(
        `UPDATE files_selection SET (pages,total,files,bytes)=(
     SELECT count(*),coalesce(sum(n),0),coalesce(sum(files),0),coalesce(sum(bytes),0)
     FROM files_selection_page WHERE selection_id=?1) WHERE id=?1`,
      )
      .bind(id),
  ]);
  const receipt = await load(d, a, id);
  if (receipt.total > 100000) {
    await d.db.prepare("DELETE FROM files_selection WHERE id=?").bind(id).run();
    throw new DriveError("too_large", "Narrow the selection to at most 100,000 matches");
  }
  return { ...empty(), selection: summary(receipt) };
}

async function confirm(d: Drive, a: Scope, r: Receipt, input: Extract<FilesSelectionInput, { op: "confirm" }>) {
  const excluded = [...new Set(input.exclude)].sort();
  if (excluded.length !== input.exclude.length || input.count !== r.total - excluded.length || input.count < 1) throw conflict();
  const json = JSON.stringify(excluded);
  if (r.confirmed !== null) {
    if (json !== r.exclusions) throw conflict();
    return r;
  }
  // Prevent an unchecked descendant from being swept up in the handling
  // of a checked folder. The user can always choose individual files.
  if (excluded.length && r.files < r.total) {
    const conflict = await d.db
      .prepare(
        `WITH RECURSIVE
    excluded(id) AS (SELECT value FROM json_each(?1)),
    ancestry(id) AS (
      SELECT folder_id FROM file WHERE org_id=?2 AND id IN excluded
      UNION SELECT parent_id FROM folder WHERE org_id=?2 AND id IN excluded
      UNION SELECT f.parent_id FROM folder f JOIN ancestry a ON f.id=a.id WHERE f.org_id=?2
    )
    SELECT 1 FROM files_selection_page p,json_each(p.entries) j WHERE p.selection_id=?3
      AND json_extract(j.value,'$[0]') IN (SELECT id FROM ancestry WHERE id NOT IN excluded) LIMIT 1`,
      )
      .bind(json, a.org, r.id)
      .first();
    if (conflict) throw new DriveError("invalid", "A selected folder contains an excluded item");
  }
  const updated = await d.db
    .prepare(
      `UPDATE files_selection SET confirmed=?1, exclusions=?2
 WHERE id=?3 AND org_id=?4 AND user_id=?5 AND session_key=?6 AND expires>?1 AND confirmed IS NULL
   AND (?7=0 OR ?7=(SELECT count(*) FROM files_selection_page p, json_each(p.entries) j
       WHERE p.selection_id=?3 AND json_extract(j.value,'$[0]') IN (SELECT value FROM json_each(?2))))`,
    )
    .bind(d.now(), json, r.id, a.org, a.user, a.session, excluded.length)
    .run();
  if (!updated.meta.changes) throw conflict();
  return load(d, a, r.id);
}

/** Reauthorize even a confirmed selection. If a revision, location, trash
 * date or grant changed, stop the page before returning any names or
 * applying an action. Unselected items are never consulted. */
export async function selectionPage(d: Drive, p: Person, request: Exclude<FilesSelectionInput, { op: "start" }>): Promise<DriveListing> {
  const a = actor(p);
  if (request.op === "clipboard") {
    const refs = request.items;
    if (!refs.length || refs.length > 100 || new Set(refs.map((r) => r.id)).size !== refs.length) throw conflict();
    const rows = refs.map(({ id, modified, version }) => [id, modified, undefined, version] as CheckedEntry);
    return checkPage(d, p, rows);
  }
  const receipt = await load(d, a, request.id);
  if (request.op === "discard") {
    await d.db
      .prepare("DELETE FROM files_selection WHERE id=? AND org_id=? AND user_id=? AND session_key=?")
      .bind(receipt.id, a.org, a.user, a.session)
      .run();
    return empty();
  }
  if (request.op === "confirm") return { ...empty(), selection: summary(await confirm(d, a, receipt, request)) };
  if (request.page >= receipt.pages || request.page < 0 || !Number.isInteger(request.page)) throw unavailable();
  const write = request.op === "star" || request.op === "unstar";
  if (write && (receipt.confirmed === null || receipt.trash)) throw conflict();
  const selection = summary(receipt);
  const row = await d.db
    .prepare("SELECT entries FROM files_selection_page WHERE selection_id=? AND page=?")
    .bind(receipt.id, request.page)
    .first<{ entries: string }>();
  if (!row) throw unavailable();
  const exclude = new Set<string>(JSON.parse(receipt.exclusions));
  const entries = (JSON.parse(row.entries) as Entry[]).filter(([id]) => !exclude.has(id));
  return checkPage(d, p, entries, selection, write ? request.op === "star" : undefined);
}

type CheckedEntry = [id: string, modified: number, parent: string | null | undefined, version: string | null];
/** Clipboard references come from a different tab. They never include a
 * parent, name or permission. Derive even the visible location from the
 * current listing and fail the whole page on a mismatch. */
async function checkPage(
  d: Drive,
  p: Person,
  entries: CheckedEntry[],
  selection?: FilesSelection,
  starred?: boolean,
): Promise<DriveListing> {
  const result: DriveListing = { ...empty(), ...(selection ? { selection } : {}), order: [], readOnly: [], commentOnly: [], locations: {} };
  const ids = entries.map(([id]) => id);
  const levels = new Map<string, number>();
  const visible = await visiblePage(d, p, ids, !!selection?.trash, levels);
  const parents = new Map<string, string>();
  for (const [id, modified, parent, version] of entries) {
    const item = visible.get(id);
    const node = item?.file ?? item?.folder;
    if (!item || !node) throw conflict();
    const actual = item.file ? item.file.folderId : item.folder!.parentId;
    const current = selection?.trash ? node.trashedAt : (node.updatedAt ?? node.createdAt);
    if (
      !current ||
      Date.parse(current) !== modified ||
      (item.file?.versionId ?? null) !== version ||
      (parent !== undefined && actual !== parent)
    )
      throw conflict();
    if (actual) parents.set(id, actual);
    if (item.file) result.files.push(item.file);
    if (item.folder) result.folders.push(item.folder);
    result.order!.push(id);
    if (!item.writable) result.readOnly!.push(id);
    const level = levels.get(id) ?? 0;
    const role = node.space.kind === "team" ? libraryRoleOf(level) : undefined;
    if (role) (result.libraryRoles ??= {})[id] = role;
    if (item.file && roleFor(level) === "commenter") result.commentOnly!.push(id);
  }
  if (selection && starred !== undefined) {
    await assign(d, p, ids, starred, selection.id);
    return { ...empty(), selection, total: ids.length };
  }
  const ancestors = await visiblePage(d, p, [...new Set(parents.values())]);
  for (const [id, parent] of parents) {
    const folder = ancestors.get(parent)?.folder;
    result.locations![id] = folder ? { id: parent, name: folder.name } : null;
  }
  return result;
}

async function assign(d: Drive, p: Person, ids: string[], starred: boolean, receipt?: string) {
  if (!ids.length) return;
  const stamp = starred ? d.now() : null;
  const [applied] = await d.db.batch([
    d.db
      .prepare(
        `INSERT INTO file_preference(org_id,user_id,target_id,starred_at)
       SELECT ?1,?2,j.value,?3 FROM json_each(?4) j
       WHERE ?5 IS NULL OR EXISTS(SELECT 1 FROM files_selection WHERE id=?5 AND org_id=?1 AND user_id=?2 AND session_key=?6 AND confirmed IS NOT NULL AND expires>?7)
       ON CONFLICT(org_id,user_id,target_id) DO UPDATE SET starred_at=excluded.starred_at`,
      )
      .bind(p.orgId, p.userId, stamp, JSON.stringify(ids), receipt ?? null, p.filesSession ?? null, d.now()),
    d.db
      .prepare(
        `DELETE FROM file_preference WHERE org_id=? AND user_id=? AND target_id IN(SELECT value FROM json_each(?))
       AND starred_at IS NULL AND opened_at IS NULL AND color IS NULL AND dismissed_at IS NULL`,
      )
      .bind(p.orgId, p.userId, JSON.stringify(ids)),
  ]);
  if (applied?.meta.changes !== ids.length) throw conflict();
}

export async function groupStars(d: Drive, p: Person, items: string[], starred: boolean) {
  if (!canRead(p) || p.guest || items.length > 100) throw unavailable();
  const unique = [...new Set(items)];
  const current = await visiblePage(d, p, unique);
  const ids = unique.filter((id) => current.has(id));
  await assign(d, p, ids, starred);
  return { updated: ids.length, skipped: unique.length - ids.length };
}
