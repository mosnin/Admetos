import {
  DRIVE_BULK_PLAN_SECONDS,
  DRIVE_COPY_MAX_ITEMS,
  DRIVE_EVENT_TYPES,
  DRIVE_MAX_DEPTH,
  driveUrn,
  type DriveFile,
  type DriveSpace,
} from "@admetos/contracts";
import { ancestors, fileFor, fileRow, folderFor } from "../access/authority.js";
import { enforce, enforceTree, forRecipient } from "../access/delivery.js";
import { placeFor } from "../access/destinations.js";
import { copyable, copyStays } from "../access/policy.js";
import { VIEWER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, canWrite, type Actor, type Principal } from "../core/identity.js";
import { auditStmt, evActor, eventStmt, iso, type Guard } from "../core/journal.js";
import { fileView, spaceOf, type FileRow, type FolderRow, type SpaceKind } from "../core/rows.js";
import { beginDrop } from "../drop.js";
import { BULK_LEASE_MS, finishPlan, stateOf, storePlan, type BulkResult, type PlanItem, type PlanRow } from "./plans.js";
import { sourceGuards } from "../source-access.js";
import { budgetError } from "../storage/capacity.js";
import { indexSaved } from "../storage/previews.js";
import { newId } from "../util.js";

const COPY_PREFIX = "Copy of ";

/** A copy landing beside what it copies is named as one; anywhere else it keeps its name. */
const copyName = (name: string, beside: boolean) => (beside ? `${COPY_PREFIX}${name}`.slice(0, 255) : name);

/** Nothing new is written while the workspace is being deleted. */
const notDeletingSql = "NOT EXISTS (SELECT 1 FROM org_usage WHERE org_id = ? AND deleting = 1)";

/**
 * The statements that copy `src` as it stands at `revision` to a new file `id` with version `versionId`: one
 * transaction, written only while the source is live, clean and at that revision. The copy's version reads the
 * source's current object and counts none of its bytes (`counted = 0`): the object is stored once and counted
 * once, and if the source goes first, `forgetStmts` hands the count to the copy. Shares are never copied.
 */
export function copyStmts(
  d: Drive,
  src: FileRow,
  to: { id: string; versionId: string; kind: SpaceKind; ref: string; folderId: string | null; name: string },
  actor: Actor,
  extra?: Guard,
): D1PreparedStatement[] {
  const now = d.now();
  const guard = `EXISTS (SELECT 1 FROM file s WHERE s.id = ? AND s.revision = ? AND s.trashed_at IS NULL AND s.scan = 'clean') AND ${notDeletingSql}${extra ? ` AND ${extra.when}` : ""}`;
  const args = [src.id, src.revision, src.org_id, ...(extra?.args ?? [])];
  const made: Guard = { when: "EXISTS (SELECT 1 FROM file WHERE id = ?)", args: [to.id] };
  return [
    d.db
      .prepare(
        `INSERT INTO file (id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, excerpt, thumbnail, created_by_type, created_by, created_at, updated_at)
         SELECT ?, org_id, ?, ?, ?, ?, 1, ?, media_type, bytes, sha256, scan, excerpt, thumbnail, ?, ?, ?, ? FROM file WHERE id = ? AND ${guard}`,
      )
      .bind(to.id, to.kind, to.ref, to.folderId, to.name, to.versionId, actor.type, actor.id, now, now, src.id, ...args),
    d.db
      .prepare(
        `INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at)
         SELECT ?, ?, v.org_id, 1, v.object_key, v.bytes, 0, v.sha256, v.media_type, v.scan, ?, ?, ? FROM file_version v
         WHERE v.id = (SELECT version_id FROM file WHERE id = ?) AND ${made.when}`,
      )
      .bind(to.versionId, to.id, actor.type, actor.id, now, src.id, ...made.args),
    eventStmt(
      d,
      src.org_id,
      DRIVE_EVENT_TYPES.fileCreated,
      driveUrn("file", to.id),
      { org: src.org_id, fileId: to.id, space: to.kind, by: evActor(actor), versionId: to.versionId, version: 1 },
      to.versionId,
    ),
    auditStmt(d, src.org_id, actor, "file.copied", to.id, { from: src.id, version: to.versionId }, to.versionId),
  ];
}

/**
 * Copy a file into a folder or the top of a space `p` may add to, in the same workspace. A person needs only to
 * read the source; an agent or app also keeps the copy in the source's own space (`copyStays`).
 */
export async function copyFile(
  d: Drive,
  p: Principal,
  id: string,
  into: { drop?: import("@admetos/contracts").DropApproval; space?: DriveSpace; folderId: string | null; versionId?: string },
): Promise<DriveFile> {
  const { file } = await fileFor(d, p, id, VIEWER);
  await enforce(d, p, file.org_id, id, ["copy"]);
  if (into.versionId && file.version_id !== into.versionId)
    throw new DriveError("conflict", "The selected version changed. Select it again.");
  copyable(p, file, file.scan);
  const place = await placeFor(d, p, into.space, into.folderId);
  copyStays(p, file, place);
  if (into.drop) {
    if (p.kind !== "person" || into.drop.sources || !into.versionId) throw new DriveError("invalid", "Choose a current file");
    const review = await beginDrop(d, p, place, into.drop);
    const source = await sourceGuards(d, p, [{ id, version: into.versionId }]);
    return copyInto(d, p, file, place, [...review.guards, ...source]);
  }
  return copyInto(d, p, file, place);
}

/** Picker-only RPC. The web Worker has checked the installed app, its exact
 * HTTPS origin and drive:app grant, as the signed-in member. This operation
 * does not give the person read or edit access to any other app attachments. */
export async function attachFile(d: Drive, p: Principal, id: string, versionId: string, app: string): Promise<DriveFile> {
  if (p.kind !== "person" || !canWrite(p) || !/^[a-z][a-z0-9-]{1,39}$/.test(app)) throw new DriveError("forbidden", "Invalid recipient");
  const { file } = await fileFor(d, p, id, VIEWER);
  copyable(p, file, file.scan);
  await enforce(d, forRecipient(p), file.org_id, id, ["copy", "apps"]);
  if (file.version_id !== versionId) throw new DriveError("conflict", "The selected version changed");
  return copyInto(d, p, file, { kind: "app", ref: app, folderId: null });
}

async function copyInto(
  d: Drive,
  p: Principal,
  file: FileRow,
  place: { kind: SpaceKind; ref: string; folderId: string | null },
  guards: D1PreparedStatement[] = [],
) {
  const beside = place.kind === file.space_kind && place.ref === file.space_ref && place.folderId === file.folder_id;
  const to = {
    id: newId("fil"),
    versionId: newId("ver"),
    kind: place.kind,
    ref: place.ref,
    folderId: place.folderId,
    name: copyName(file.name, beside),
  };
  await d.db.batch([...guards, ...copyStmts(d, file, to, actorOf(p))]).catch((e) => {
    if (String(e).includes("upload_target_unavailable"))
      throw new DriveError("conflict", "Review the current source and destination again");
    throw budgetError(e);
  });
  const made = await fileRow(d, to.id);
  if (!made) throw new DriveError("conflict", "That file changed while it was copied; try again");
  await indexSaved(d, made.id, made.version_id);
  return fileView((await fileRow(d, made.id))!);
}

export interface CopyPlan {
  plan: string;
  digest: string;
  count: number;
  expiresAt: string;
  folders: number;
  files: number;
  /** Not copied: files blocked by the scan or still being scanned. */
  left: number;
}

/** A folder's live tree, breadth first, at most `max` nodes past which it refuses; names sorted within each folder. */
export async function treeOf(
  d: Drive,
  root: FolderRow,
  max: number,
  what: string,
): Promise<{ folders: { row: FolderRow; depth: number }[]; files: FileRow[] }> {
  // Read one bounded snapshot. Two queries per directory exhausted D1's
  // per-invocation query budget on wide trees, including empty directories.
  const tree = `(WITH RECURSIVE branch(id,depth) AS (
      SELECT id,0 FROM folder WHERE id=?1 AND org_id=?2 AND trashed_at IS NULL
      UNION ALL SELECT f.id,b.depth+1 FROM folder f JOIN branch b ON f.parent_id=b.id
        WHERE f.org_id=?2 AND f.trashed_at IS NULL LIMIT ?3
    ) SELECT * FROM branch) b`;
  const args = [root.id, root.org_id, max + 1];
  const result = await d.db.batch([
    d.db
      .prepare(
        `SELECT f.*,b.depth AS tree_depth FROM ${tree} JOIN folder f ON f.id=b.id
      ORDER BY b.depth,f.name,f.id LIMIT ?3`,
      )
      .bind(...args),
    d.db
      .prepare(
        `SELECT f.* FROM ${tree} JOIN file f ON f.folder_id=b.id
      WHERE f.org_id=?2 AND f.trashed_at IS NULL ORDER BY b.depth,b.id,f.name,f.id LIMIT ?3`,
      )
      .bind(...args),
  ]);
  const rows = result[0]!.results as unknown as (FolderRow & { tree_depth: number })[];
  const files = result[1]!.results as unknown as FileRow[];
  if (!rows.length) throw new DriveError("not_found", "The folder is unavailable");
  if (rows.length + files.length > max) throw new DriveError("too_large", `${what} holds at most ${max} files and folders`);
  const folders = rows.map((row) => ({ row, depth: row.tree_depth }));
  return { folders, files };
}

/**
 * Plan copying a folder with everything in it (decision 20). Nothing changes: the answer is a plan, as
 * `planBulk` makes, that `applyBulkPlan` applies exactly as planned: a folder for each folder, a copy of each
 * clean file, each made only while what it copies is as it was planned. Files the scan blocked or has not
 * finished are left out and counted. Bounded by DRIVE_COPY_MAX_ITEMS nodes, the folder itself included.
 */
export async function planCopy(
  d: Drive,
  p: Principal,
  input: { folderId: string; into: { drop?: import("@admetos/contracts").DropApproval; space?: DriveSpace; folderId: string | null } },
): Promise<CopyPlan> {
  const { folder } = await folderFor(d, p, input.folderId, VIEWER);
  copyable(p, folder);
  const place = await placeFor(d, p, input.into.space, input.into.folderId);
  copyStays(p, folder, place);
  const drop = input.into.drop;
  if (drop) {
    if (drop.sources || drop.root !== place.folderId) throw new DriveError("invalid", "Review this folder destination");
    await beginDrop(d, p, place, drop);
  }
  const above = await ancestors(d, place.folderId);
  if (above.some((f) => f.id === folder.id)) throw new DriveError("invalid", "A folder cannot be copied into itself");
  const tree = await treeOf(d, folder, DRIVE_COPY_MAX_ITEMS, "A copy");
  await enforceTree(d, p, folder.org_id, [...tree.folders.map((f) => f.row.id), ...tree.files.map((f) => f.id)], ["copy"]);
  const deepest = Math.max(...tree.folders.map((f) => f.depth));
  if (above.length + deepest + 1 >= DRIVE_MAX_DEPTH) throw new DriveError("invalid", "Folders nest at most 32 deep");
  const space = { kind: place.kind, ref: place.ref };
  const made = new Map<string, string>();
  const items: PlanItem[] = [];
  for (const { row } of tree.folders) {
    const id = newId("fld");
    const top = row.id === folder.id;
    made.set(row.id, id);
    const beside = top && place.kind === folder.space_kind && place.ref === folder.space_ref && place.folderId === folder.parent_id;
    items.push({
      ...(top && drop ? { drop } : {}),
      file: row.id,
      to: top ? place.folderId : made.get(row.parent_id!)!,
      state: { folderId: row.parent_id, revision: 0, trashed: false },
      copy: { id, kind: "folder", name: copyName(row.name, beside), space },
    });
  }
  let left = 0;
  for (const f of tree.files) {
    if (f.scan !== "clean") {
      left++;
      continue;
    }
    items.push({
      file: f.id,
      to: made.get(f.folder_id!)!,
      state: stateOf(f),
      copy: { id: newId("fil"), kind: "file", name: f.name, space },
    });
  }
  const stored = await storePlan(d, p, "copy", items, DRIVE_BULK_PLAN_SECONDS * 1000, null);
  await stored.stmt.run();
  return {
    plan: stored.id,
    digest: stored.digest,
    count: items.length,
    expiresAt: iso(stored.expiresAt),
    folders: tree.folders.length,
    files: tree.files.length - left,
    left,
  };
}

/**
 * Apply a copy plan, item by item in plan order (a folder before what goes in it), each checked again: the
 * source still read by `p`, live and (a file) at its planned revision and clean; the destination still one `p`
 * may add to, in the planned space. Each copy commits with its outcome; anything else is skipped and reported,
 * and what goes inside a folder that was skipped is skipped with it.
 */
export async function applyCopyPlan(d: Drive, p: Principal, row: PlanRow, items: PlanItem[]): Promise<BulkResult> {
  const actor = actorOf(p);
  const done = new Set(
    (await d.db.prepare("SELECT n FROM bulk_plan_item WHERE plan_id = ?").bind(row.id).all<{ n: number }>()).results.map((r) => r.n),
  );
  const outcome = (n: number, source: string, what: "applied" | "skipped", reason: string | null, undo: PlanItem | null, guard?: Guard) =>
    d.db
      .prepare(
        `INSERT OR IGNORE INTO bulk_plan_item (plan_id, n, file_id, outcome, reason, undo) SELECT ?, ?, ?, ?, ?, ?${guard ? ` WHERE ${guard.when}` : ""}`,
      )
      .bind(row.id, n, source, what, reason, undo ? JSON.stringify(undo) : null, ...(guard?.args ?? []));
  const renew = () =>
    d.db.prepare("UPDATE bulk_plan SET claimed_until = ? WHERE id = ? AND result IS NULL").bind(d.now() + BULK_LEASE_MS, row.id);
  // What lands in a folder this plan makes is taken back with that folder; only what lands elsewhere carries an undo.
  const drop = items[0]?.drop;
  const making = new Set(items.flatMap((i) => (i.copy?.kind === "folder" ? [i.copy.id] : [])));
  const undoOf = (item: PlanItem, place: { folderId: string | null }): PlanItem | null =>
    item.to !== null && making.has(item.to)
      ? null
      : {
          file: item.copy!.id,
          to: place.folderId,
          state: { folderId: place.folderId, revision: 0, trashed: false },
          ...(item.copy!.kind === "folder" ? { copyOf: row.id } : {}),
        };
  for (const [n, item] of items.entries()) {
    if (done.has(n) || !item.copy) continue;
    const c = item.copy;
    try {
      await enforce(d, p, p.orgId, item.file, ["copy"]);
      const place = await placeFor(d, p, item.to === null ? spaceOf(c.space.kind, c.space.ref) : undefined, item.to);
      if (place.kind !== c.space.kind || place.ref !== c.space.ref) throw new DriveError("invalid", "moved");
      // Recheck every child. A new grant on a partially copied branch
      // must not make the remaining contents visible to new readers.
      const access = drop ? await beginDrop(d, p, place, drop) : undefined;
      const guards = access?.guards ?? [];
      const made: Guard = {
        when: "EXISTS (SELECT 1 FROM file WHERE id = ?) OR EXISTS (SELECT 1 FROM folder WHERE id = ?)",
        args: [c.id, c.id],
      };
      if (c.kind === "folder") {
        const { folder } = await folderFor(d, p, item.file, VIEWER);
        copyable(p, folder);
        copyStays(p, folder, place);
        await d.db.batch([
          ...guards,
          d.db
            .prepare(
              `INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at, drop_batch) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM folder WHERE id = ? AND trashed_at IS NULL) AND ${notDeletingSql}`,
            )
            .bind(
              c.id,
              p.orgId,
              place.kind,
              place.ref,
              place.folderId,
              c.name,
              actor.type,
              actor.id,
              d.now(),
              access?.batch ?? null,
              folder.id,
              p.orgId,
            ),
          eventStmt(
            d,
            p.orgId,
            DRIVE_EVENT_TYPES.folderCreated,
            driveUrn("folder", c.id),
            { org: p.orgId, folderId: c.id, space: place.kind, by: evActor(actor) },
            made,
          ),
          auditStmt(d, p.orgId, actor, "folder.copied", c.id, { from: folder.id, plan: row.id }, made),
          outcome(n, item.file, "applied", null, undoOf(item, place), made),
          outcome(n, item.file, "skipped", "changed", null),
          renew(),
        ]);
        continue;
      }
      const { file } = await fileFor(d, p, item.file, VIEWER);
      copyable(p, file, file.scan);
      copyStays(p, file, place);
      if (file.revision !== item.state.revision) throw new DriveError("conflict", "changed");
      const versionId = newId("ver");
      await d.db
        .batch([
          ...guards,
          ...copyStmts(
            d,
            { ...file, revision: item.state.revision },
            { id: c.id, versionId, kind: place.kind, ref: place.ref, folderId: place.folderId, name: c.name },
            actor,
          ),
          outcome(n, item.file, "applied", null, undoOf(item, place), made),
          outcome(n, item.file, "skipped", "changed", null),
          renew(),
        ])
        .catch((e) => {
          throw budgetError(e);
        });
      if (await fileRow(d, c.id)) await indexSaved(d, c.id, versionId);
    } catch (err) {
      if (String(err).includes("upload_target_unavailable")) err = new DriveError("conflict", "changed");
      if (!(err instanceof DriveError)) throw err;
      await d.db.batch([
        outcome(n, item.file, "skipped", err.message === "changed" || err.message === "moved" ? "changed" : err.code, null),
        renew(),
      ]);
    }
  }
  return finishPlan(d, p, row);
}
