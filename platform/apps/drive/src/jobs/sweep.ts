import { DRIVE_APP, DRIVE_TRASH_DAYS } from "@admetos/contracts";
import { fileRow } from "../access/authority.js";
import { DriveError, type Drive } from "../core/context.js";
import type { Actor } from "../core/identity.js";
import { auditStmt, type Guard } from "../core/journal.js";
import type { FileRow, SpaceKind } from "../core/rows.js";
import { fileDiagnostic, log } from "../diagnostics.js";
import { purgeFile } from "../items/trash.js";
import { pruneVersions } from "../items/versions.js";
import { drainCleanup, drainDeletions } from "./deletions.js";
import { syncMemory } from "./memory.js";
import { expireChecks } from "../label-checks.js";
import { sweepHolds } from "../preservation.js";
import { backfillLocations } from "../search-locations.js";
import { endTrashedEditLinks } from "../sharing/revocation.js";
import { utcDay } from "../storage/capacity.js";
import { indexSaved, makePreviews, queueEarlierCovers } from "../storage/previews.js";
import { continueSections } from "../text-sections.js";
import { abort, claimStranded, releaseMultipart, STRANDED_MS } from "../uploads/abort.js";
import { finish, mayFinish } from "../uploads/complete.js";
import { PendingScan, type UploadRow } from "../uploads/record.js";
import { heldWeb } from "../uploads/recovery.js";

/** Abort expired uploads, finish ones left completing, purge expired trash and deleted workspaces. Bounded per run. */
export async function sweep(d: Drive): Promise<{ aborted: number; finished: number; purged: number; previews: number }> {
  const now = d.now();
  await d.db.batch([
    d.db
      .prepare(
        `UPDATE file_invitation SET state='declined',updated_at=?1 WHERE id IN
     (SELECT id FROM file_invitation WHERE state='pending' AND spam_at IS NOT NULL
       AND min(expires_at, spam_at+2592000000)<=?1 LIMIT 250)`,
      )
      .bind(now),
    // Each request can own at most 1,000 small receipts. Expiry also
    // bounds history after a link was withdrawn before its end date.
    d.db
      .prepare("DELETE FROM files_intake WHERE id IN (SELECT id FROM files_intake WHERE expires_at<=? ORDER BY expires_at LIMIT 10)")
      .bind(now - 30 * 86400000),
    d.db
      .prepare("DELETE FROM files_archive_part WHERE rowid IN (SELECT rowid FROM files_archive_part WHERE expires_at<=? LIMIT 500)")
      .bind(now),
    d.db.prepare("DELETE FROM files_selection WHERE id IN (SELECT id FROM files_selection WHERE expires<=? LIMIT 30)").bind(now),
    d.db
      .prepare(
        `DELETE FROM files_trash_job WHERE id IN (SELECT id FROM files_trash_job t
      WHERE expires<=? AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE batch_id=t.id)
      ORDER BY expires LIMIT 10)`,
      )
      .bind(now),
    d.db.prepare("DELETE FROM files_rewind WHERE id IN (SELECT id FROM files_rewind WHERE expires_at<=? LIMIT 200)").bind(now),
    // Byte-days continue when no one uploads. Fill only today's record
    // from live usage, never infer a peak for a day missed in the past.
    d.db
      .prepare(
        `INSERT OR IGNORE INTO storage_day(org_id,day,peak_bytes,statement_version)
     SELECT org_id,?1,used_bytes,1 FROM org_usage u WHERE used_bytes>0 AND deleting=0
      AND NOT EXISTS(SELECT 1 FROM storage_day s WHERE s.org_id=u.org_id AND s.day=?1)
     LIMIT 1000`,
      )
      .bind(utcDay(now)),
    d.db.prepare("DELETE FROM files_draft WHERE id IN (SELECT id FROM files_draft WHERE expires_at<=? LIMIT 100)").bind(now),
    d.db
      .prepare("DELETE FROM files_draft_stage WHERE object_key IN (SELECT object_key FROM files_draft_stage WHERE expires_at<=? LIMIT 100)")
      .bind(now),
    d.db.prepare("DELETE FROM files_rendition WHERE rowid IN (SELECT rowid FROM files_rendition WHERE expires_at<=? LIMIT 100)").bind(now),
    d.db.prepare("DELETE FROM files_play WHERE rowid IN (SELECT rowid FROM files_play WHERE expires<=? LIMIT 2500)").bind(now),
    d.db
      .prepare(
        "DELETE FROM files_capacity_request WHERE id IN (SELECT id FROM files_capacity_request WHERE expires<=? ORDER BY expires LIMIT 100)",
      )
      .bind(now - 30 * 86400_000),
    d.db
      .prepare("DELETE FROM files_throttle WHERE rowid IN (SELECT rowid FROM files_throttle WHERE window<? LIMIT 500)")
      .bind(Math.floor(now / 3600000) - 1),
    d.db
      .prepare(
        "DELETE FROM files_visitor WHERE invitation IN (SELECT invitation FROM files_visitor WHERE expires<=? ORDER BY expires LIMIT 200)",
      )
      .bind(now),
    d.db
      .prepare("DELETE FROM files_tree_batch WHERE id IN (SELECT id FROM files_tree_batch WHERE expires<=? ORDER BY expires LIMIT 20)")
      .bind(now),
    d.db
      .prepare("DELETE FROM files_account_copy WHERE id IN (SELECT id FROM files_account_copy WHERE expires<=? ORDER BY expires LIMIT 100)")
      .bind(now),
    d.db
      .prepare("DELETE FROM files_sync_pair WHERE id IN (SELECT id FROM files_sync_pair WHERE updated<=? ORDER BY updated LIMIT 10)")
      .bind(now - 90 * 86400000),
    d.db
      .prepare("DELETE FROM files_session_grant WHERE rowid IN (SELECT rowid FROM files_session_grant WHERE expires<=? LIMIT 500)")
      .bind(now),
    d.db
      .prepare("DELETE FROM files_desktop WHERE id IN (SELECT id FROM files_desktop WHERE expires<=? ORDER BY expires LIMIT 500)")
      .bind(now),
    d.db
      .prepare("DELETE FROM files_position WHERE rowid IN (SELECT rowid FROM files_position WHERE updated_at<=? LIMIT 1000)")
      .bind(now - 90 * 86400000),
    d.db
      .prepare(
        "DELETE FROM files_record WHERE id IN (SELECT id FROM files_record WHERE due_at<=? AND (kind='read' OR state<>'completed') LIMIT 100)",
      )
      .bind(now - 180 * 86400000),
  ]);
  const out = { aborted: 0, finished: 0, purged: 0, previews: 0 };
  await sweepHolds(d, pruneVersions);
  await expireChecks(d);
  const expiredVersions = await d.db
    .prepare(
      `SELECT id,file_id,org_id,created_by_type FROM file_version
    WHERE retain_until<=? OR undo_until<=? LIMIT 24`,
    )
    .bind(now, now)
    .all<{ id: string; file_id: string; org_id: string; created_by_type: string }>();
  for (const v of expiredVersions.results) {
    await d.db.batch([
      d.db.prepare("UPDATE file_version SET undo_until=NULL WHERE id=? AND undo_until<=?").bind(v.id, now),
      d.db
        .prepare(
          `UPDATE file_version SET retained_by=NULL,retained_at=NULL,retain_reason=NULL,retain_until=NULL
        WHERE id=? AND retain_until<=? AND retained_for IS NULL
        AND NOT EXISTS(SELECT 1 FROM files_record WHERE version_id=file_version.id AND kind='signature' AND state='completed')
        AND NOT EXISTS(SELECT 1 FROM files_approval a WHERE a.version_id=file_version.id AND
          (a.state='approved' OR (a.state='pending' AND a.due_at>?)))`,
        )
        .bind(v.id, now, now),
      auditStmt(
        d,
        v.org_id,
        { type: "system", id: DRIVE_APP },
        "version.expired",
        v.file_id,
        { version: v.id },
        { when: "changes()=1", args: [] },
      ),
      d.db.prepare("UPDATE file_version SET retain_until=NULL WHERE id=? AND retain_until<=?").bind(v.id, now),
    ]);
    await pruneVersions(d, v.file_id, v.created_by_type === "link");
  }
  await endTrashedEditLinks(d, null, { type: "system", id: DRIVE_APP });
  await d.db
    .prepare("DELETE FROM files_app_receipt WHERE id IN(SELECT id FROM files_app_receipt WHERE expires_at<=? LIMIT 500)")
    .bind(now)
    .run();
  await d.db
    .prepare("DELETE FROM files_template_start WHERE id IN(SELECT id FROM files_template_start WHERE expires_at<=? LIMIT 500)")
    .bind(d.now())
    .run();
  await d.db
    .prepare(
      "UPDATE files_app_grant SET revoked_at=? WHERE id IN (SELECT id FROM files_app_grant WHERE revoked_at IS NULL AND expires_at<=? LIMIT 250)",
    )
    .bind(now, now)
    .run();
  const { results: expired } = await d.db
    .prepare("SELECT * FROM upload WHERE status = 'open' AND expires_at <= ? LIMIT 100")
    .bind(now)
    .all<UploadRow>();
  for (const u of expired) {
    await abort(d, u);
    out.aborted++;
  }
  // A held personal upload needs a deliberate retry. Do not publish it
  // automatically or let it starve interrupted completions in this batch.
  const { results: stuck } = await d.db
    .prepare(
      `SELECT * FROM upload WHERE status='completing'
    AND completing_at<=? AND NOT (${heldWeb} AND expires_at>?) LIMIT 20`,
    )
    .bind(now - STRANDED_MS, now)
    .all<UploadRow>();
  for (const u of stuck) {
    if (!(await claimStranded(d, u))) continue;
    const { results: parts } = await d.db
      .prepare("SELECT n, etag, sha256 FROM upload_part WHERE upload_id = ? ORDER BY n")
      .bind(u.id)
      .all<{ n: number; etag: string; sha256: string }>();
    if ((await fileRow(d, u.file_id))?.version_id === u.version_id)
      await d.db.prepare("UPDATE upload SET status = 'completed' WHERE id = ?").bind(u.id).run();
    // Finished only while its uploader may still write there (a file request's, while its request stands), as on completion; otherwise it gives back what it held.
    else if ((u.scan_wait && u.expires_at <= now) || !(await mayFinish(d, u))) await abort(d, u, "completing");
    else {
      try {
        await finish(d, u, parts, u.by_type === "link" ? "retain" : "reject", "recovery");
      } catch (err) {
        if (err instanceof PendingScan) continue;
        // These terminal outcomes have already cleaned up the upload.
        if (!(err instanceof DriveError && (err.code === "blocked" || err.code === "conflict"))) throw err;
      }
    }
    out.finished++;
  }
  const abandoned = await d.db
    .prepare("SELECT * FROM upload WHERE status='aborted' AND store_upload_id IS NOT NULL LIMIT 20")
    .all<UploadRow>();
  for (const u of abandoned.results) await releaseMultipart(d, u);
  await drainCleanup(d);
  for (let page = 0; page < 3; page++) {
    const count = await drainDeletions(d);
    out.purged += count;
    if (count < 128) break;
  }
  const { results: old } = await d.db
    .prepare(
      "SELECT * FROM file WHERE ((trashed_at IS NOT NULL AND trashed_at <= ? AND NOT EXISTS (SELECT 1 FROM files_hold_item WHERE file_id=file.id)) OR org_id IN (SELECT org_id FROM org_usage WHERE deleting = 1)) AND id NOT IN (SELECT target_id FROM file_deletion) LIMIT 60",
    )
    .bind(now - DRIVE_TRASH_DAYS * 86_400_000)
    .all<FileRow>();
  const deleting = new Set(
    (await d.db.prepare("SELECT org_id FROM org_usage WHERE deleting = 1").all<{ org_id: string }>()).results.map((r) => r.org_id),
  );
  for (const f of old) {
    try {
      await purgeFile(d, f, { type: "system", id: DRIVE_APP }, deleting.has(f.org_id) ? "organization_deleted" : "trash_expired");
      out.purged++;
    } catch (err) {
      // A restore, rename, or another sweep won. Re-read any new state next time.
      if (!(err instanceof DriveError && (err.code === "conflict" || err.code === "preserved"))) throw err;
    }
  }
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
  // Plans past their time, applied or not: an expired plan is refused anyway.
  await d.db.batch([
    d.db.prepare("DELETE FROM bulk_plan_item WHERE plan_id IN (SELECT id FROM bulk_plan WHERE expires_at <= ?)").bind(now),
    d.db.prepare("DELETE FROM bulk_plan WHERE expires_at <= ?").bind(now),
    d.db.prepare("DELETE FROM zip_ticket WHERE expires_at <= ?").bind(now),
  ]);
  // Reindex old and interrupted clean uploads in bounded chunks. A per-file
  // failure cannot stop the trash sweep or suppress processing of other files.
  const pending = await d.db
    .prepare(
      `SELECT id,version_id FROM file WHERE (indexed_version IS NULL OR indexed_version<>version_id)
    AND index_failures<3 AND index_retry_at<=? AND scan='clean' AND trashed_at IS NULL ORDER BY updated_at,id LIMIT 12`,
    )
    .bind(now)
    .all<{ id: string; version_id: string }>();
  for (const row of pending.results) {
    await indexSaved(d, row.id, row.version_id, "scheduled");
  }
  await continueSections(d);
  await backfillLocations(d);
  await queueEarlierCovers(d);
  out.previews = await makePreviews(d);
  // What Stored is told about remembered folders, caught up with every change since the last run (decision 26).
  // Least recently synced first, so every workspace gets its turn however many there are.
  const { results: remembering } = await d.db
    .prepare(
      `SELECT org_id FROM org_usage WHERE org_id IN (SELECT org_id FROM folder WHERE remember_by IS NOT NULL UNION SELECT org_id FROM memory_file)
       ORDER BY memory_synced_at IS NOT NULL, memory_synced_at, org_id LIMIT 50`,
    )
    .all<{ org_id: string }>();
  for (const r of remembering)
    await syncMemory(d, r.org_id).catch((e: unknown) => log.warn("memory sync failed", { org: r.org_id, ...fileDiagnostic(e) }));
  return out;
}
