import { DRIVE_EVENT_TYPES, DRIVE_MAX_DEPTH, DRIVE_MEMORY_APP, DRIVE_WRITE_SCOPE, driveUrn } from "@admetos/contracts";
import { ancestors, fileRow, folderFor, folderNode, levelOn } from "../access/authority.js";
import { enforce, forRecipient } from "../access/delivery.js";
import { mayLink } from "../access/policy.js";
import { EDITOR } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { auditStmt, evActor, eventStmt } from "../core/journal.js";
import type { FileRow, FolderRow } from "../core/rows.js";
import { isText } from "../sniff.js";
import { textOf } from "../storage/text.js";
import { newId } from "../util.js";

const MEMORY_TREE_MAX = 1000;

const memoryText = (mediaType: string) => isText(mediaType) || mediaType === "application/pdf";

/** Whether a file can be remembered now: a text file at once, a PDF once its text exists. */
const memoryReady = (mediaType: string, hasText: boolean) => isText(mediaType) || (mediaType === "application/pdf" && hasText);

/**
 * A PDF's text was just extracted: if a remembered folder that still stands answers for the file, Stored is told
 * now rather than at the next sweep. Under the walk's single-owner rules: the row is stamped with the pass the
 * folder is in, so a pass that already read past this file without it keeps the row, and a pass that has yet to
 * reach it finds it there and says nothing. Whichever of the two writes first announces it; the other adds nothing.
 * `objectKey` is the object whose text was extracted; a file whose current version reads other bytes is left alone.
 */
export async function rememberExtracted(d: Drive, fileId: string, objectKey: string): Promise<void> {
  const file = await fileRow(d, fileId);
  if (!file || file.trashed_at !== null || file.scan !== "clean" || file.media_type !== "application/pdf") return;
  // Only the version whose text was extracted: a replacement that landed since waits for its own extraction.
  const v = await d.db.prepare("SELECT object_key FROM file_version WHERE id = ?").bind(file.version_id).first<{ object_key: string }>();
  if (v?.object_key !== objectKey) return;
  const root = (await rememberedFor(d, file)) as RememberedRow | null;
  if (!root || !(await rememberStands(d, root))) return;
  const w = { folderId: root.id, versionId: file.version_id, pass: root.memory_pass ?? undefined };
  const h = await d.db
    .prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE file_id = ? AND org_id = ?")
    .bind(file.id, file.org_id)
    .first<MemoryRow>();
  if (!h) await d.db.batch(memoryAddStmts(d, file.org_id, file.id, w));
  else if (h.version_id !== w.versionId || h.folder_id !== w.folderId) await d.db.batch(memoryChangeStmts(d, file.org_id, h, w));
}

/**
 * Ask Stored to remember a folder, or forget it. Whoever may make a link to the folder may; what Stored then
 * learns is ids, never names or content, and it reads each file's text through its own app credential.
 */
export async function rememberFolder(d: Drive, p: Principal, folderId: string, on: boolean): Promise<void> {
  if (p.kind !== "person") throw new DriveError("forbidden", "Only a person asks Stored to remember a folder");
  const { folder, level } = await folderFor(d, p, folderId, EDITOR);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
  if (on) await enforce(d, forRecipient(p), folder.org_id, folderId, ["apps"]);
  if (!mayLink(p.kind, level, folder.space_kind) || folder.space_kind === "app")
    throw new DriveError("forbidden", "Only whoever may share this folder asks Stored to remember it");
  const actor = actorOf(p);
  const was =
    (await d.db.prepare("SELECT remember_by FROM folder WHERE id = ?").bind(folder.id).first<{ remember_by: string | null }>())
      ?.remember_by ?? null;
  if ((was !== null) === on) return;
  await d.db.batch([
    d.db
      .prepare("UPDATE folder SET remember_by = ?, remember_at = ?, remember_role = ? WHERE id = ?")
      .bind(on ? p.userId : null, on ? d.now() : null, on ? p.role : null, folder.id),
    eventStmt(
      d,
      folder.org_id,
      on ? DRIVE_EVENT_TYPES.memoryRemembered : DRIVE_EVENT_TYPES.memoryForgotten,
      driveUrn("folder", folder.id),
      { org: folder.org_id, folderId: folder.id, by: evActor(actor) },
    ),
    auditStmt(d, folder.org_id, actor, on ? "folder.remembered" : "folder.forgotten", folder.id),
  ]);
  // Its files are told now, in this request; the sweep's round is left where it was.
  await syncFolder(d, folder.org_id, folder.id);
  if (on) return;
  // A folder forgotten inside another that is remembered: the outer one answers for those files again, at once.
  for (const f of (await ancestors(d, folder.parent_id)) as RememberedRow[]) {
    if (f.trashed_at !== null) return;
    if (f.remember_by) {
      if (await rememberStands(d, f)) await syncFolder(d, folder.org_id, f.id);
      return;
    }
  }
}

type RememberedRow = FolderRow & WalkState & { remember_by: string | null; remember_role: "owner" | "admin" | "member" | null };

/**
 * Whether a remembered folder still answers for what is under it (decision 26): live, not in an app's space or an
 * archive, not in another member's private space, and asked by someone still in the workspace who may still
 * share it, under the role Drive last heard they hold. The one test the sweep and Stored's reads both make.
 */
async function rememberStands(d: Drive, g: RememberedRow): Promise<boolean> {
  if (!g.remember_by || !g.remember_role || g.trashed_at !== null || g.space_kind === "app") return false;
  if (g.space_kind === "private" && g.space_ref !== g.remember_by) return false;
  if (await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(g.org_id, g.remember_by).first())
    return false;
  const asker: Principal = {
    kind: "person",
    orgId: g.org_id,
    userId: g.remember_by,
    role: g.remember_role,
    personal: false,
    scopes: [DRIVE_WRITE_SCOPE],
  };
  return mayLink("person", await levelOn(d, asker, folderNode(g)), g.space_kind);
}

/**
 * The remembered folder nearest a file, which answers for it, or null. Null too when any folder on the way up
 * to it is in the trash: the sweep reads only live folders on its way down, so a trashed one hides what is in
 * it from both.
 */
async function rememberedFor(d: Drive, file: FileRow): Promise<RememberedRow | null> {
  for (const f of (await ancestors(d, file.folder_id)) as RememberedRow[]) {
    if (f.trashed_at !== null) return null;
    if (f.remember_by) return f;
  }
  return null;
}

/** How many remembered folders one sync reads; the next run reads on from where it stopped. */
const MEMORY_ROOTS = 50;

/** Where a remembered folder's walk stands: the pass it is in and the last file it read, in (folder, id) order. */
type WalkState = { memory_pass: string | null; memory_walk_folder: string | null; memory_walk_file: string | null };

type Walk = { rootId: string; from: WalkState; pass: string; next: [string, string] | null };

type Want = Map<string, { folderId: string; versionId: string; pass?: string }>;

/**
 * One bounded stretch of the files a remembered folder answers for, down its tree to the next remembered folder
 * (which answers for its own), added to `want`. A tree too big for one run is read across runs: each stretch
 * starts after the last file the one before it read, in (folder, id) order, which the folder keeps
 * (`memory_walk_folder`, `memory_walk_file`) with the pass it belongs to (`memory_pass`). A pass has one owner from
 * its start to its reconciliation: a walk that finds none claims a new one by a compare-and-set from the state it
 * read, and a walk that loses that claim stops without reading or writing anything (null). `next` is null once the
 * stretch reached the end, so the pass is whole.
 */
async function walkRemembered(d: Drive, root: { id: string; org_id: string } & WalkState, want: Want): Promise<Walk | null> {
  let from: WalkState = {
    memory_pass: root.memory_pass,
    memory_walk_folder: root.memory_walk_folder,
    memory_walk_file: root.memory_walk_file,
  };
  let pass = from.memory_pass;
  if (pass === null) {
    pass = newId("mps");
    const won = await d.db
      .prepare(
        "UPDATE folder SET memory_pass = ?, memory_walk_folder = NULL, memory_walk_file = NULL WHERE id = ? AND memory_pass IS NULL AND memory_walk_folder IS ? AND memory_walk_file IS ?",
      )
      .bind(pass, root.id, from.memory_walk_folder, from.memory_walk_file)
      .run();
    if (!won.meta.changes) return null;
    from = { memory_pass: pass, memory_walk_folder: null, memory_walk_file: null };
  }
  const after: [string, string] = [from.memory_walk_folder ?? "", from.memory_walk_file ?? ""];
  // Down the tree to the next remembered folder; a trashed folder hides what is in it.
  const { results: files } = await d.db
    .prepare(
      `WITH RECURSIVE sub(id, depth) AS (SELECT ?, 0 UNION ALL SELECT f.id, sub.depth + 1 FROM folder f JOIN sub ON f.parent_id = sub.id
         WHERE f.org_id = ? AND f.trashed_at IS NULL AND f.remember_by IS NULL AND sub.depth < ${DRIVE_MAX_DEPTH})
       SELECT id, folder_id, version_id, media_type,
         EXISTS (SELECT 1 FROM file_version v JOIN preview pv ON pv.object_key = v.object_key WHERE v.id = file.version_id AND pv.text_bytes IS NOT NULL) AS has_text
       FROM file WHERE org_id = ? AND folder_id IN (SELECT id FROM sub) AND trashed_at IS NULL AND scan = 'clean'
         AND (folder_id, id) > (?, ?) ORDER BY folder_id, id LIMIT ?`,
    )
    .bind(root.id, root.org_id, root.org_id, after[0], after[1], MEMORY_TREE_MAX + 1)
    .all<{ id: string; folder_id: string; version_id: string; media_type: string; has_text: number }>();
  const read = files.slice(0, MEMORY_TREE_MAX);
  // A PDF joins only once its text has been extracted: until then Stored would be told of a file it cannot read.
  // Its extraction tells Stored then (`rememberExtracted`).
  for (const f of read)
    if (memoryReady(f.media_type, f.has_text === 1)) want.set(f.id, { folderId: root.id, versionId: f.version_id, pass });
  const last = read.at(-1);
  return { rootId: root.id, from, pass, next: files.length > MEMORY_TREE_MAX && last ? [last.folder_id, last.id] : null };
}

/**
 * After a stretch's rows are written, in one transaction: stamp the rows it read with its pass, only while the
 * folder is still in that pass, and move the walk on from exactly where this stretch read it. A stretch that ended
 * the pass also removes, in the same transaction, every row the folder answers for that the pass did not see, each
 * only while the folder is still in that pass and the row still unseen in it, and then clears the pass, so a walk
 * of another pass can never take back what this one stamped. Returns how many rows it told Stored are gone.
 */
async function walkSave(d: Drive, orgId: string, walk: Walk, want: Want): Promise<number> {
  const seen = [...want].filter(([, w]) => w.folderId === walk.rootId).map(([id]) => id);
  const stamp = d.db
    .prepare(
      "UPDATE memory_file SET pass = ? WHERE org_id = ? AND folder_id = ? AND file_id IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM folder WHERE id = ? AND memory_pass = ?)",
    )
    .bind(walk.pass, orgId, walk.rootId, JSON.stringify(seen), walk.rootId, walk.pass);
  const move = d.db
    .prepare(
      "UPDATE folder SET memory_pass = ?, memory_walk_folder = ?, memory_walk_file = ? WHERE id = ? AND memory_pass = ? AND memory_walk_folder IS ? AND memory_walk_file IS ?",
    )
    .bind(
      walk.next ? walk.pass : null,
      walk.next?.[0] ?? null,
      walk.next?.[1] ?? null,
      walk.rootId,
      walk.pass,
      walk.from.memory_walk_folder,
      walk.from.memory_walk_file,
    );
  if (walk.next) {
    await d.db.batch([stamp, move]);
    return 0;
  }
  const marked = new Set(seen);
  const { results } = await d.db
    .prepare(
      "SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? AND folder_id = ? AND (pass IS NULL OR pass <> ?) ORDER BY file_id",
    )
    .bind(orgId, walk.rootId, walk.pass)
    .all<MemoryRow>();
  const gone = results.filter((h) => !marked.has(h.file_id)).flatMap((h) => memoryRemoveStmts(d, orgId, h, walk));
  await d.db.batch([stamp, ...gone, move]);
  return gone.length / 2;
}

/** One memory row added, changed or removed, with its event, which is written only when the row changed. */
export function memoryAddStmts(
  d: Drive,
  orgId: string,
  fileId: string,
  w: { folderId: string; versionId: string; pass?: string },
): D1PreparedStatement[] {
  return [
    // Only while the folder is still marked: an unmark that lands between the read and this write wins. Stamped
    // with the walk's pass only while the folder is still in it, so the pass that reconciles counts it as seen.
    d.db
      .prepare(
        "INSERT OR IGNORE INTO memory_file (file_id, org_id, folder_id, version_id, at, pass) SELECT ?, ?, ?, ?, ?, (SELECT memory_pass FROM folder WHERE id = ? AND memory_pass = ?) WHERE EXISTS (SELECT 1 FROM folder WHERE id = ? AND remember_by IS NOT NULL)",
      )
      .bind(fileId, orgId, w.folderId, w.versionId, d.now(), w.folderId, w.pass ?? null, w.folderId),
    eventStmt(
      d,
      orgId,
      DRIVE_EVENT_TYPES.memoryFileAdded,
      driveUrn("file", fileId),
      { org: orgId, fileId, folderId: w.folderId, versionId: w.versionId },
      { when: "changes() > 0", args: [] },
    ),
  ];
}

export function memoryChangeStmts(
  d: Drive,
  orgId: string,
  h: MemoryRow,
  w: { folderId: string; versionId: string; pass?: string },
): D1PreparedStatement[] {
  return [
    // Only over the row as it was read, folder included, so a stale sweep never takes back what a mark just claimed.
    d.db
      .prepare(
        "UPDATE memory_file SET version_id = ?, folder_id = ?, at = ?, pass = (SELECT memory_pass FROM folder WHERE id = ? AND memory_pass = ?) WHERE file_id = ? AND version_id = ? AND folder_id = ? AND EXISTS (SELECT 1 FROM folder WHERE id = ? AND remember_by IS NOT NULL)",
      )
      .bind(w.versionId, w.folderId, d.now(), w.folderId, w.pass ?? null, h.file_id, h.version_id, h.folder_id, w.folderId),
    eventStmt(
      d,
      orgId,
      DRIVE_EVENT_TYPES.memoryFileChanged,
      driveUrn("file", h.file_id),
      { org: orgId, fileId: h.file_id, folderId: w.folderId, versionId: w.versionId },
      { when: "changes() > 0", args: [] },
    ),
  ];
}

function memoryRemoveStmts(d: Drive, orgId: string, h: MemoryRow, unseenIn?: Walk): D1PreparedStatement[] {
  return [
    // With a pass: only while the folder is still in it and the row still unseen in it, so a file another stretch
    // of the pass read stays, and a pass that lost the folder removes nothing.
    unseenIn === undefined
      ? d.db
          .prepare("DELETE FROM memory_file WHERE file_id = ? AND version_id = ? AND folder_id = ?")
          .bind(h.file_id, h.version_id, h.folder_id)
      : d.db
          .prepare(
            "DELETE FROM memory_file WHERE file_id = ? AND version_id = ? AND folder_id = ? AND (pass IS NULL OR pass <> ?) AND EXISTS (SELECT 1 FROM folder WHERE id = ? AND memory_pass = ? AND memory_walk_folder IS ? AND memory_walk_file IS ?)",
          )
          .bind(
            h.file_id,
            h.version_id,
            h.folder_id,
            unseenIn.pass,
            unseenIn.rootId,
            unseenIn.pass,
            unseenIn.from.memory_walk_folder,
            unseenIn.from.memory_walk_file,
          ),
    eventStmt(
      d,
      orgId,
      DRIVE_EVENT_TYPES.memoryFileRemoved,
      driveUrn("file", h.file_id),
      { org: orgId, fileId: h.file_id, folderId: h.folder_id },
      { when: "changes() > 0", args: [] },
    ),
  ];
}

type MemoryRow = { file_id: string; folder_id: string; version_id: string };

async function runBatches(d: Drive, stmts: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += 100) await d.db.batch(stmts.slice(i, i + 100));
}

/**
 * Bring one folder's part of what Stored is told up to date at once, when it is remembered or forgotten, rather
 * than when the sweep's round reaches it. It reads one stretch of that folder's tree and writes only its files: it
 * adds or changes rows for files under it (a file an outer remembered folder answered for moves to it through the
 * change path), and removes only rows the folder answers for, when it no longer stands or a whole pass of its tree
 * did not see them. The sweep's cursor and synced time are never touched, so the round goes on where it was.
 */
export async function syncFolder(d: Drive, orgId: string, folderId: string): Promise<number> {
  const g = await d.db.prepare("SELECT * FROM folder WHERE id = ? AND org_id = ?").bind(folderId, orgId).first<RememberedRow>();
  const stands = !!g && !!g.remember_by && (await rememberStands(d, g));
  const want: Want = new Map();
  const walk = stands ? await walkRemembered(d, g!, want) : null;
  const { results: under } = await d.db
    .prepare(
      "SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? AND file_id IN (SELECT value FROM json_each(?)) ORDER BY file_id",
    )
    .bind(orgId, JSON.stringify([...want.keys()]))
    .all<MemoryRow>();
  const stmts: D1PreparedStatement[] = [];
  const known = new Map(under.map((h) => [h.file_id, h]));
  for (const [fileId, w] of want) {
    const h = known.get(fileId);
    if (!h) stmts.push(...memoryAddStmts(d, orgId, fileId, w));
    else if (h.version_id !== w.versionId || h.folder_id !== w.folderId) stmts.push(...memoryChangeStmts(d, orgId, h, w));
  }
  if (!stands) {
    const { results: its } = await d.db
      .prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? AND folder_id = ? ORDER BY file_id")
      .bind(orgId, folderId)
      .all<MemoryRow>();
    for (const h of its) stmts.push(...memoryRemoveStmts(d, orgId, h));
  }
  await runBatches(d, stmts);
  return stmts.length / 2 + (walk ? await walkSave(d, orgId, walk, want) : 0);
}

/**
 * Bring what Stored is told about a workspace up to date: every live, clean file with text, under a remembered
 * folder that still stands (`rememberStands`), is in `memory_file` at its current version. Each difference is one
 * event, written with the row that records it, so a crash halfway leaves the rest for the next sweep and never
 * tells Stored twice. Each run reads one stretch of each remembered folder on its page, from where that folder's
 * last stretch stopped, so a tree bigger than one run is read whole across runs; a file is told removed only once
 * a whole pass of the folder that held it did not see it, or that folder no longer stands, never because a bound
 * cut one run's reading short.
 */
export async function syncMemory(d: Drive, orgId: string): Promise<number> {
  // A page of remembered folders a run, by id, from where the last run stopped; the round ends when it wraps.
  const after =
    (await d.db.prepare("SELECT memory_cursor FROM org_usage WHERE org_id = ?").bind(orgId).first<{ memory_cursor: string | null }>())
      ?.memory_cursor ?? "";
  const { results: page } = await d.db
    .prepare("SELECT * FROM folder WHERE org_id = ? AND remember_by IS NOT NULL AND id > ? ORDER BY id LIMIT ?")
    .bind(orgId, after, MEMORY_ROOTS + 1)
    .all<RememberedRow>();
  const marked = page.slice(0, MEMORY_ROOTS);
  const wraps = page.length <= MEMORY_ROOTS;
  const roots: RememberedRow[] = [];
  for (const g of marked) if (await rememberStands(d, g)) roots.push(g);
  const want: Want = new Map();
  const walks: Walk[] = [];
  for (const root of roots) {
    const walk = await walkRemembered(d, root, want);
    if (walk) walks.push(walk);
  }
  const { results: have } = await d.db
    .prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? ORDER BY file_id")
    .bind(orgId)
    .all<MemoryRow>();
  // A row whose folder no longer stands is removed now; one whose folder stands waits for that folder's whole pass.
  const gone = new Map<string, boolean>();
  const mayRemove = async (folderId: string): Promise<boolean> => {
    if (!gone.has(folderId)) {
      const g = await d.db.prepare("SELECT * FROM folder WHERE id = ?").bind(folderId).first<RememberedRow>();
      gone.set(folderId, !g || !g.remember_by || !(await rememberStands(d, g)));
    }
    return gone.get(folderId)!;
  };
  const stmts: D1PreparedStatement[] = [];
  const known = new Set<string>();
  for (const h of have) {
    known.add(h.file_id);
    const w = want.get(h.file_id);
    if (!w) {
      if (await mayRemove(h.folder_id)) stmts.push(...memoryRemoveStmts(d, orgId, h));
    } else if (w.versionId !== h.version_id || w.folderId !== h.folder_id) stmts.push(...memoryChangeStmts(d, orgId, h, w));
  }
  for (const [fileId, w] of want) if (!known.has(fileId)) stmts.push(...memoryAddStmts(d, orgId, fileId, w));
  await runBatches(d, stmts);
  let told = stmts.length / 2;
  for (const walk of walks) told += await walkSave(d, orgId, walk, want);
  // Synced only once a round has read every remembered folder; until then the next run reads on.
  if (wraps)
    await d.db.prepare("UPDATE org_usage SET memory_cursor = NULL, memory_synced_at = ? WHERE org_id = ?").bind(d.now(), orgId).run();
  else await d.db.prepare("UPDATE org_usage SET memory_cursor = ? WHERE org_id = ?").bind(marked.at(-1)!.id, orgId).run();
  return told;
}

function storedOnly(p: Principal): void {
  if (p.kind !== "app" || p.appId !== DRIVE_MEMORY_APP) throw new DriveError("not_found", "Not found");
}

/** The files Stored is to remember, a page at a time: ids and versions only. Stored alone. */
export async function memoryFiles(
  d: Drive,
  p: Principal,
  cursor?: string,
): Promise<{ items: { fileId: string; folderId: string; versionId: string }[]; cursor: string | null }> {
  storedOnly(p);
  if (cursor !== undefined && !/^fil_[A-Za-z0-9]{8,40}$/.test(cursor)) throw new DriveError("invalid", "Unknown cursor");
  const { results } = await d.db
    .prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? AND file_id > ? ORDER BY file_id LIMIT 201")
    .bind(p.orgId, cursor ?? "")
    .all<{ file_id: string; folder_id: string; version_id: string }>();
  const items = results.slice(0, 200).map((r) => ({ fileId: r.file_id, folderId: r.folder_id, versionId: r.version_id }));
  return { items, cursor: results.length > 200 ? items[199]!.fileId : null };
}

/** A remembered file's text, as `read_file` gives it. Stored alone, and only while the file is remembered. */
export async function memoryFileText(
  d: Drive,
  p: Principal,
  fileId: string,
  max: number,
): Promise<{ versionId: string; text: string; truncated: boolean }> {
  storedOnly(p);
  const m = await d.db
    .prepare("SELECT version_id FROM memory_file WHERE file_id = ? AND org_id = ?")
    .bind(fileId, p.orgId)
    .first<{ version_id: string }>();
  const file = m ? await fileRow(d, fileId) : null;
  if (!m || !file || file.org_id !== p.orgId || file.trashed_at !== null || file.scan !== "clean" || !memoryText(file.media_type))
    throw new DriveError("not_found", "Not found");
  await enforce(d, p, file.org_id, fileId, ["apps", "download"]);
  // Asked again as it is read, by the sweep's own test: the row may be older than the folder's last change.
  const root = await rememberedFor(d, file);
  if (!root || !(await rememberStands(d, root))) throw new DriveError("not_found", "Not found");
  const v = await d.db
    .prepare("SELECT object_key, media_type, bytes FROM file_version WHERE id = ?")
    .bind(file.version_id)
    .first<{ object_key: string; media_type: string; bytes: number }>();
  const t = v ? await textOf(d, v.object_key, v.media_type, v.bytes, max) : null;
  if (!t) throw new DriveError("not_found", "Not found");
  return { versionId: file.version_id, ...t };
}
