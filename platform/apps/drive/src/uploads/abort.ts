import { DriveError, type Drive } from "../core/context.js";
import { releaseObjects } from "../storage/release.js";
import type { UploadRow } from "./record.js";

export async function abort(d: Drive, u: UploadRow, from: "open" | "completing" = "open", revision?: number): Promise<void> {
  // Gate every statement on the same state in one transaction. A competing
  // cancellation or a retried request can give back this reservation only once.
  const where =
    "id=? AND status=? AND token_hash=?" +
    (revision !== undefined ? " AND parts_revision=?" : "") +
    (from === "completing" && revision !== undefined ? " AND scan_wait=1" : "");
  const match = [u.id, from, u.token_hash, ...(revision !== undefined ? [revision] : [])];
  const expected = "EXISTS (SELECT 1 FROM upload WHERE " + where + ")";
  const remove = u.parts === 1 || from === "completing";
  const writes = [
    d.db
      .prepare(`UPDATE org_usage SET reserved_bytes=max(0,reserved_bytes-?) WHERE org_id=? AND ${expected}`)
      .bind(u.bytes, u.org_id, ...match),
    d.db.prepare(`DELETE FROM upload_part WHERE upload_id=? AND ${expected}`).bind(u.id, ...match),
  ];
  if (u.by_type === "link")
    writes.push(
      d.db
        .prepare(
          `UPDATE share SET used_files=max(0,used_files-1),
      used_bytes=CASE WHEN role='upload' THEN max(0,used_bytes-?) ELSE used_bytes END
      WHERE id=? AND role IN ('upload','editor') AND ${expected}`,
        )
        .bind(u.bytes, u.by_id, ...match),
    );
  if (remove)
    writes.push(
      d.db
        .prepare(
          `INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id)
    SELECT 'object',object_key,org_id FROM upload WHERE ${where}`,
        )
        .bind(...match),
    );
  writes.push(d.db.prepare("UPDATE upload SET status='aborted' WHERE " + where).bind(...match));
  const result = await d.db.batch(writes);
  if (!result.at(-1)?.meta.changes) {
    if (revision !== undefined) throw new DriveError("conflict", "This transfer has changed");
    return;
  }
  if (u.store_upload_id) await releaseMultipart(d, u);
  if (remove) await releaseObjects(d, [u.object_key]).catch(() => undefined);
}

/** A failed abort keeps its R2 upload id for the next sweep. */
export async function releaseMultipart(d: Drive, u: UploadRow) {
  if (!u.store_upload_id) return;
  try {
    await d.blobs.abortMultipart(u.object_key, u.store_upload_id);
  } catch (err) {
    if (!(err instanceof Error && /missing|no such|does not exist|NoSuchUpload/i.test(err.message))) return;
  }
  await d.db.prepare("UPDATE upload SET store_upload_id=NULL WHERE id=? AND status='aborted'").bind(u.id).run();
}

/** Claim a completion nobody has answered for five minutes, so only one caller recovers it. */
export async function claimStranded(d: Drive, u: UploadRow): Promise<boolean> {
  const now = d.now();
  const won = await d.db
    .prepare(
      "UPDATE upload SET completing_at = ?,scan_wait=CASE WHEN scan_wait=1 THEN 2 ELSE scan_wait END WHERE id = ? AND status = 'completing' AND completing_at <= ?",
    )
    .bind(now, u.id, now - STRANDED_MS)
    .run();
  return won.meta.changes > 0;
}

export const STRANDED_MS = 5 * 60_000;
