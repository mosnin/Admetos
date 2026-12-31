import { DRIVE_APP, DRIVE_TRASH_DAYS } from "@admetos/contracts";
import { DriveError, type Drive } from "../core/context.js";
import type { Actor } from "../core/identity.js";
import { auditStmt, type Guard } from "../core/journal.js";
import type { FileRow, SpaceKind } from "../core/rows.js";
import { purgeFile } from "../items/trash.js";
import { drainDeletions } from "./deletions.js";
import type { Maintenance } from "./maintenance.js";

export async function drainTrash(d: Drive) {
  let purged = 0;
  for (let page = 0; page < 3; page++) {
    const count = await drainDeletions(d);
    purged += count;
    if (count < 128) break;
  }
  return purged;
}

async function deletingOrgs(d: Drive) {
  const deleting = new Set(
    (await d.db.prepare("SELECT org_id FROM org_usage WHERE deleting = 1").all<{ org_id: string }>()).results.map((r) => r.org_id),
  );
  return deleting;
}

export async function expireTrash(d: Drive, now: number, jobs: Maintenance) {
  let purged = 0;
  const { results: old } = await d.db
    .prepare(
      "SELECT * FROM file WHERE ((trashed_at IS NOT NULL AND trashed_at <= ? AND NOT EXISTS (SELECT 1 FROM files_hold_item WHERE file_id=file.id)) OR org_id IN (SELECT org_id FROM org_usage WHERE deleting = 1)) AND id NOT IN (SELECT target_id FROM file_deletion) LIMIT 60",
    )
    .bind(now - DRIVE_TRASH_DAYS * 86_400_000)
    .all<FileRow>();
  if (!old.length) return purged;
  const deleting = await deletingOrgs(d);
  for (const f of old)
    await jobs.run("trash", async () => {
      try {
        await purgeFile(d, f, { type: "system", id: DRIVE_APP }, deleting.has(f.org_id) ? "organization_deleted" : "trash_expired");
        purged++;
      } catch (err) {
        // A restore, rename, or another sweep won. Re-read any new state next time.
        if (!(err instanceof DriveError && (err.code === "conflict" || err.code === "preserved"))) throw err;
      }
    });
  return purged;
}

export async function expireFolders(d: Drive, now: number) {
  // Empty folders of a deleted workspace, and folders past the trash window with nothing left in them (leaves first, one level a run).
  // Each with a `folder.deleted` row naming its space, as a purged file's, so activity can tell whose it was.
  const empty =
    "NOT EXISTS (SELECT 1 FROM file WHERE folder_id = folder.id) AND NOT EXISTS (SELECT 1 FROM folder c WHERE c.parent_id = folder.id)";
  const eligible =
    "folder.id NOT IN (SELECT target_id FROM file_deletion) AND (folder.org_id IN (SELECT org_id FROM org_usage WHERE deleting = 1) OR (folder.trashed_at IS NOT NULL AND folder.trashed_at <= ?))";
  const cutoff = now - DRIVE_TRASH_DAYS * 86_400_000;
  const { results: gone } = await d.db
    .prepare(`SELECT id, org_id, space_kind, space_ref FROM folder WHERE ${eligible} AND ${empty} LIMIT 200`)
    .bind(cutoff)
    .all<{ id: string; org_id: string; space_kind: SpaceKind; space_ref: string }>();
  if (gone.length) {
    const deleting = await deletingOrgs(d);
    const system: Actor = { type: "system", id: DRIVE_APP };
    await d.db.batch(
      gone.flatMap((f) => {
        // Still eligible, not only still empty: a restore that lands after the select above keeps its folder.
        const still: Guard = { when: `EXISTS (SELECT 1 FROM folder WHERE id = ? AND ${eligible} AND ${empty})`, args: [f.id, cutoff] };
        return [
          auditStmt(
            d,
            f.org_id,
            system,
            "folder.deleted",
            f.id,
            { reason: deleting.has(f.org_id) ? "organization_deleted" : "trash_expired", space: f.space_kind, ref: f.space_ref },
            still,
          ),
          d.db.prepare(`DELETE FROM folder WHERE id = ? AND ${eligible} AND ${empty}`).bind(f.id, cutoff),
        ];
      }),
    );
  }
}
