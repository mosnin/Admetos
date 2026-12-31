import { DRIVE_APP } from "@admetos/contracts";
import type { Drive } from "../core/context.js";
import { auditStmt } from "../core/journal.js";
import { pruneAfterCommit, requestPruning } from "../items/retention.js";
import { endTrashedEditLinks } from "../sharing/revocation.js";
import { utcDay } from "../storage/capacity.js";
import type { Maintenance } from "./maintenance.js";

/** Delete a bounded page from each expiring metadata table. Blob-bearing
 * records have D1 triggers that retain the separate external cleanup job. */
export async function expireMetadata(d: Drive, now: number) {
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
}

export async function expireVersions(d: Drive, now: number, jobs: Maintenance) {
  const expiredVersions = await d.db
    .prepare(
      `SELECT id,file_id,org_id,created_by_type FROM file_version
    WHERE retain_until<=? OR undo_until<=? LIMIT 24`,
    )
    .bind(now, now)
    .all<{ id: string; file_id: string; org_id: string; created_by_type: string }>();
  for (const v of expiredVersions.results)
    await jobs.run("versions", async () => {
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
        requestPruning(d, v.file_id),
      ]);
      await pruneAfterCommit(d, v.file_id, v.created_by_type === "link");
    });
}

export async function expireAccess(d: Drive, now: number) {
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
}

export async function expirePlans(d: Drive, now: number) {
  // Plans past their time, applied or not: an expired plan is refused anyway.
  await d.db.batch([
    d.db.prepare("DELETE FROM bulk_plan_item WHERE plan_id IN (SELECT id FROM bulk_plan WHERE expires_at <= ?)").bind(now),
    d.db.prepare("DELETE FROM bulk_plan WHERE expires_at <= ?").bind(now),
    d.db.prepare("DELETE FROM zip_ticket WHERE expires_at <= ?").bind(now),
  ]);
}
