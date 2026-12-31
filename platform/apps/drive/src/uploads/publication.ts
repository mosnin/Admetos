import { DRIVE_EVENT_TYPES, driveUrn } from "@admetos/contracts";
import { DriveError, type Drive } from "../core/context.js";
import type { Actor } from "../core/identity.js";
import { auditStmt, evActor, eventStmt, versionEventStmt } from "../core/journal.js";
import type { FileRow } from "../core/rows.js";
import { requestPruning } from "../items/retention.js";
import { lockConflict } from "../items/locks.js";
import { peakStmt } from "../storage/capacity.js";
import { abortClaim } from "./abort.js";
import { publicationGuard, type UploadClaim } from "./claims.js";
import type { Inspection } from "./inspection.js";
import { proofStatements, type Origin } from "./proofs.js";

type Receipt = FileRow & { reused: number; existing_thumbnail: number };

export async function rejectBlocked(d: Drive, u: UploadClaim): Promise<never> {
  const by: Actor = { type: u.by_type, id: u.by_id };
  await abortClaim(d, u, (guard) => [
    auditStmt(d, u.org_id, by, "upload.blocked", u.file_id, { version: u.version_id, space: u.space_kind, ref: u.space_ref }, guard),
    eventStmt(
      d,
      u.org_id,
      DRIVE_EVENT_TYPES.fileBlocked,
      driveUrn("file", u.file_id),
      {
        org: u.org_id,
        fileId: u.file_id,
        space: u.space_kind,
        by: evActor(by),
        versionId: u.version_id,
      },
      guard,
    ),
  ]);
  throw new DriveError("blocked", "The file was blocked by the scan");
}

function versionWrites(d: Drive, u: UploadClaim, { sha256, mediaType, verdict, excerpt }: Inspection, by: Actor) {
  const now = d.now();
  const key = u.object_key;
  const replacing = u.replace_file_id !== null;
  const stmts: D1PreparedStatement[] = [];
  if (replacing) {
    stmts.push(
      d.db
        .prepare(
          "INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at) SELECT ?, id, org_id, version + 1, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM file WHERE id = ?",
        )
        .bind(u.version_id, key, u.bytes, 1, sha256, mediaType, verdict, by.type, by.id, now, u.file_id),
      d.db
        .prepare(
          "UPDATE file SET version = version + 1, version_id = ?, media_type = ?, bytes = ?, sha256 = ?, scan = ?, excerpt = ?, thumbnail = 0, updated_at = ?, revision = revision + 1 WHERE id = ?",
        )
        .bind(u.version_id, mediaType, u.bytes, sha256, verdict, excerpt, now, u.file_id),
    );
  } else {
    stmts.push(
      d.db
        .prepare(
          "INSERT INTO file (id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, excerpt, created_by_type, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          u.file_id,
          u.org_id,
          u.space_kind,
          u.space_ref,
          u.folder_id,
          u.name,
          u.version_id,
          mediaType,
          u.bytes,
          sha256,
          verdict,
          excerpt,
          by.type,
          by.id,
          now,
          now,
        ),
      d.db
        .prepare(
          "INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(u.version_id, u.file_id, u.org_id, key, u.bytes, 1, sha256, mediaType, verdict, by.type, by.id, now),
    );
  }
  return stmts;
}

function storageWrites(d: Drive, u: UploadClaim, { sha256, digests, verdict, method }: Inspection, by: Actor) {
  const key = u.object_key;
  const stmts: D1PreparedStatement[] = [];
  // Choose a live same-space backing object inside the publication
  // transaction. The final physical byte count is what reaches the meter.
  if (verdict === "clean")
    stmts.push(
      d.db
        .prepare(
          `WITH existing AS MATERIALIZED (
        SELECT v.object_key FROM file f JOIN file_version v ON (v.id=f.version_id OR (f.id=?8 AND v.file_id=f.id AND v.sha256=?4 AND v.bytes=?5))
        WHERE f.org_id=?1 AND f.space_kind=?2 AND f.space_ref=?3 AND f.sha256=?4 AND f.bytes=?5
         AND f.trashed_at IS NULL AND f.scan='clean' AND v.scan='clean' AND v.object_key<>?6
         AND EXISTS(SELECT 1 FROM file_version responsible WHERE responsible.object_key=v.object_key AND responsible.counted=1)
        LIMIT 1)
       UPDATE file_version SET object_key=(SELECT object_key FROM existing), counted=0
       WHERE id=?7 AND object_key=?6 AND EXISTS(SELECT 1 FROM existing)`,
        )
        .bind(u.org_id, u.space_kind, u.space_ref, sha256, u.bytes, key, u.version_id, u.file_id),
      d.db
        .prepare(
          `INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id)
       SELECT 'object',?1,?2 WHERE NOT EXISTS(SELECT 1 FROM file_version WHERE object_key=?1)`,
        )
        .bind(key, u.org_id),
      auditStmt(
        d,
        u.org_id,
        by,
        "file.deduplicated",
        u.file_id,
        { version: u.version_id },
        { when: "EXISTS(SELECT 1 FROM file_version WHERE id=? AND counted=0)", args: [u.version_id] },
      ),
    );
  // After deduplication, pin the original ordered part digests to the
  // retained bytes. Copies and later versions sharing them use one map.
  if (verdict === "clean" && u.parts > 1) {
    stmts.push(
      d.db
        .prepare(
          `INSERT INTO files_download_parts(org_id,object_key,digests)
      SELECT org_id,object_key,? FROM file_version WHERE id=? AND org_id=? AND scan='clean'
      ON CONFLICT(org_id,object_key) DO NOTHING`,
        )
        .bind(digests, u.version_id, u.org_id),
    );
  }
  stmts.push(
    d.db
      .prepare(
        `UPDATE org_usage SET reserved_bytes=max(0,reserved_bytes-?1),
      used_bytes=used_bytes+COALESCE((SELECT bytes FROM file_version WHERE id=?2 AND counted=1),0)
      WHERE org_id=?3`,
      )
      .bind(u.bytes, u.version_id, u.org_id),
    peakStmt(d, u.org_id),
    d.db.prepare("UPDATE file_version SET inspection=? WHERE id=?").bind(method, u.version_id),
    d.db.prepare("UPDATE upload SET status = 'completed',scan_wait=0 WHERE id = ?").bind(u.id),
    d.db.prepare("DELETE FROM upload_part WHERE upload_id = ?").bind(u.id),
  );
  return stmts;
}

function publicationEvents(d: Drive, u: UploadClaim, { verdict }: Inspection, by: Actor) {
  const replacing = u.replace_file_id !== null;
  const stmts = [
    auditStmt(d, u.org_id, by, replacing ? "file.versioned" : "file.created", u.file_id, { version: u.version_id, scan: verdict }),
  ];
  const subject = driveUrn("file", u.file_id);
  const base = { org: u.org_id, fileId: u.file_id, space: u.space_kind, by: evActor(by) };
  if (u.proposal_id)
    stmts.push(
      auditStmt(d, u.org_id, by, "suggestion.accepted", u.file_id, {
        version: u.version_id,
        source: u.base_version_id,
        proposal: u.proposal_id,
      }),
    );
  if (verdict === "blocked")
    stmts.push(eventStmt(d, u.org_id, DRIVE_EVENT_TYPES.fileBlocked, subject, { ...base, versionId: u.version_id }));
  else
    stmts.push(
      versionEventStmt(d, replacing ? DRIVE_EVENT_TYPES.fileVersioned : DRIVE_EVENT_TYPES.fileCreated, {
        ...base,
        versionId: u.version_id,
      }),
    );
  return stmts;
}

/** The only commit point for an uploaded version. Guard the destination,
 * include all source proofs, then write identity, accounting and events.
 * Do not perform object-store or indexing work inside this transaction. */
export async function publish(d: Drive, u: UploadClaim, inspection: Inspection, via: Origin): Promise<Receipt> {
  const by: Actor = { type: u.by_type, id: u.by_id };
  const stmts = [
    publicationGuard(d, u),
    ...(await proofStatements(d, u, inspection, via)),
    ...versionWrites(d, u, inspection, by),
    ...storageWrites(d, u, inspection, by),
    ...publicationEvents(d, u, inspection, by),
    ...(u.replace_file_id ? [requestPruning(d, u.file_id)] : []),
  ];
  // Resolve the receipt, physical key and already generated thumbnail in
  // the publication snapshot. A deduplicated image can have a cover now.
  // Post-commit work can overlap a replacement, rename or purge.
  stmts.push(
    d.db
      .prepare(
        `SELECT f.*, v.object_key<>? AS reused,
      EXISTS(SELECT 1 FROM preview p WHERE p.object_key=v.object_key AND p.thumbnail=1 AND v.scan='clean') AS existing_thumbnail
    FROM file f
    JOIN file_version v ON v.id=f.version_id AND v.file_id=f.id AND v.org_id=f.org_id
    WHERE f.id=? AND f.org_id=? AND v.id=?`,
      )
      .bind(u.object_key, u.file_id, u.org_id, u.version_id),
  );
  let saved: Receipt | undefined;
  try {
    const published = await d.db.batch<Receipt>(stmts);
    saved = published.at(-1)?.results[0];
  } catch (err) {
    if (String(err).includes("files_encrypted_disabled")) {
      await abortClaim(d, u);
      throw new DriveError("forbidden", "Encrypted uploads are disabled in this workspace");
    }
    if (String(err).includes("files_content_locked")) {
      await abortClaim(d, u);
      lockConflict(err);
    }
    if (String(err).includes("upload_target_unavailable") || String(err).includes("files_product_changed")) {
      await abortClaim(d, u);
      throw new DriveError("conflict", "The destination is no longer available");
    }
    if (!u.base_version_id || !String(err).includes("stale_file_version")) throw err;
    await abortClaim(d, u);
    throw new DriveError("conflict", "This file changed while you were editing it");
  }
  if (!saved) throw new DriveError("unavailable", "The saved version receipt is unavailable");
  return saved;
}
