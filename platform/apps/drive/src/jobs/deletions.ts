import { fileFor, folderFor } from "../access/authority.js";
import { KEEPER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { canWrite, type Principal } from "../core/identity.js";
import { iso } from "../core/journal.js";
import { takeFiles, takeFolders } from "../delete-queue.js";
import { sameBytesVisible } from "../items/trash.js";
import { holdConflict } from "../items/versions.js";
import { releaseObjects, removeSearch } from "../storage/release.js";
import { newId } from "../util.js";

/** What `purge` would answer as `lastCopy`, asked first so a person is warned before the last copy goes. Changes nothing. */
export async function purgeCheck(d: Drive, p: Principal, id: string): Promise<{ lastCopy: boolean }> {
  if (p.kind === "agent") throw new DriveError("forbidden", "Only people empty the trash");
  const { file } = await fileFor(d, p, id, KEEPER);
  if (file.trashed_at === null) throw new DriveError("conflict", "Move it to the trash first");
  return { lastCopy: !(await sameBytesVisible(d, p, file)) };
}

/** Separate independently trashed descendants from a queued parent.
 * Called in the same transaction that marks a deletion final. */
export function detachDeleted(d: Drive, org: string, batch: string) {
  return [
    ...(["file", "folder"] as const).map((kind) => {
      const parent = kind === "file" ? "folder_id" : "parent_id";
      return d.db
        .prepare(
          `UPDATE ${kind} SET ${parent}=NULL${kind === "file" ? ",revision=revision+1" : ""}
        WHERE org_id=?1 AND trashed_at IS NOT NULL AND trashed_via IS NULL
        AND ${parent} IN (SELECT target_id FROM file_deletion WHERE batch_id=?2)
        AND id NOT IN (SELECT target_id FROM file_deletion WHERE batch_id=?2)`,
        )
        .bind(org, batch);
    }),
    d.db.prepare("DELETE FROM share WHERE target_id IN (SELECT target_id FROM file_deletion WHERE batch_id=?)").bind(batch),
  ];
}

/** Confirmed selection from one trash view. Match each root's exact trash
 * date and mark only the items trashed with that root. Independent trash
 * entries keep their own retention window even when a parent is removed. */
export async function deleteTrash(d: Drive, p: Principal, items: { id: string; trashedAt: string }[]) {
  if (p.kind !== "person" || !canWrite(p)) throw new DriveError("forbidden", "Only people empty the trash");
  if (!items.length || items.length > 100 || new Set(items.map((i) => i.id)).size !== items.length)
    throw new DriveError("invalid", "Choose up to 100 different items");
  const roots: { id: string; at: number }[] = [];
  for (const item of items) {
    const node = item.id.startsWith("fld_") ? (await folderFor(d, p, item.id, KEEPER)).folder : (await fileFor(d, p, item.id, KEEPER)).file;
    if (node.org_id !== p.orgId || node.trashed_at === null || node.trashed_via !== null || iso(node.trashed_at) !== item.trashedAt)
      throw new DriveError("conflict", "The trash changed. Refresh before deleting.");
    roots.push({ id: node.id, at: node.trashed_at });
  }
  const batch = newId("del");
  const now = d.now();
  const statements = [
    d.db
      .prepare(
        `WITH requested AS (
      SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.at') AS stamp FROM json_each(?1)
    ), roots(id) AS (
      SELECT f.id FROM file f JOIN requested r ON r.id=f.id
        WHERE f.org_id=?2 AND f.trashed_at=r.stamp AND f.trashed_via IS NULL
      UNION ALL
      SELECT f.id FROM folder f JOIN requested r ON r.id=f.id
        WHERE f.org_id=?2 AND f.trashed_at=r.stamp AND f.trashed_via IS NULL
    ), affected(id) AS (
      SELECT id FROM roots
      UNION ALL SELECT id FROM file WHERE org_id=?2 AND trashed_at IS NOT NULL AND trashed_via IN (SELECT id FROM roots)
      UNION ALL SELECT id FROM folder WHERE org_id=?2 AND trashed_at IS NOT NULL AND trashed_via IN (SELECT id FROM roots)
    )
    INSERT INTO file_deletion(target_id,batch_id,org_id,user_id,requested_at)
    SELECT id,?3,?2,?4,?5 FROM affected WHERE (SELECT COUNT(*) FROM roots)=(SELECT COUNT(*) FROM requested)
      AND NOT EXISTS (SELECT 1 FROM roots JOIN file_deletion q ON q.target_id=roots.id)`,
      )
      .bind(JSON.stringify(roots), p.orgId, batch, p.userId, now),
    ...detachDeleted(d, p.orgId, batch),
    d.db.prepare("SELECT count(*) AS n FROM file_deletion WHERE batch_id=?").bind(batch),
  ];
  const result = await d.db.batch<{ n: number }>(statements).catch(holdConflict);
  const total = Number(result.at(-1)?.results[0]?.n ?? 0);
  if (!total) throw new DriveError("conflict", "The trash changed. Refresh before deleting.");
  // A close or interrupted request cannot lose the work: sweep continues it.
  try {
    await drainDeletions(d, batch);
    const pending = await d.db.prepare("SELECT 1 AS x FROM file_deletion WHERE batch_id=? LIMIT 1").bind(batch).first();
    return { items: total, pending: !!pending };
  } catch {
    // The user cannot undo a committed deletion. Report its actual state and
    // let the durable queues finish D1, R2 and index cleanup on the next run.
    return { items: total, pending: true };
  }
}

/** Bounded per invocation, including when a single folder holds thousands of
 * versions. Folder foreign keys are respected by removing empty leaves first. */
export async function drainDeletions(d: Drive, batch?: string, continuing = false): Promise<number> {
  const initial = !!batch && !continuing;
  const page = await takeFiles(d, batch, initial ? 12 : 128);
  await releaseObjects(d, page.objects);
  for (const [org, ids] of page.ids) await removeSearch(d, org, ids);
  for (let layer = 0; layer < 8; layer++) {
    if (!(await takeFolders(d, batch, initial ? 24 : 128))) break;
  }
  return page.removed;
}

/** Retry external cleanup without retaining content or filenames in the queue. */
export async function drainCleanup(d: Drive) {
  const rows = await d.db
    .prepare("SELECT kind,ref,org_id FROM file_cleanup LIMIT 100")
    .all<{ kind: string; ref: string; org_id: string }>();
  const objects = rows.results.filter((r) => r.kind === "object").map((r) => r.ref);
  if (objects.length) await releaseObjects(d, objects);
  const indexes = new Map<string, string[]>();
  for (const row of rows.results)
    if (row.kind === "index") {
      const group = indexes.get(row.org_id) ?? [];
      group.push(row.ref);
      indexes.set(row.org_id, group);
    }
  for (const [org, ids] of indexes) await removeSearch(d, org, ids);
}
