import type { Drive } from "../core/context.js";
import { multipartGone } from "./objects.js";
import { cleanupRetry } from "./retry.js";

type Handle = { ticket: string; object_key: string; handle: string };

const START_WINDOW = 5 * 60_000;

/** Record the fresh R2 handle before attempting to reserve space. If the
 * Worker stops here, maintenance owns it after the start window. R2's
 * incomplete-upload lifecycle covers the gap before this first D1 write. */
export async function stageMultipart(d: Drive, ticket: string, key: string): Promise<Handle> {
  const handle = await d.blobs.createMultipart(key, "application/octet-stream");
  try {
    await d.db
      .prepare(
        `INSERT INTO files_multipart_cleanup(ticket,object_key,handle,phase,retry_at)
      VALUES(?,?,?,'starting',?)`,
      )
      .bind(ticket, key, handle, d.now() + START_WINDOW)
      .run();
    return { ticket, object_key: key, handle };
  } catch (error) {
    // No reservation has been submitted. A committed staging row will also
    // retry the abort if the reply to this write was lost.
    await d.blobs.abortMultipart(key, handle).catch(() => undefined);
    throw error;
  }
}

/** Consume the staging record in the same transaction as the quota hold
 * and upload. A recovery worker that has taken it first wins the race. */
export function adoptMultipart(d: Drive, h: Handle) {
  return [
    d.db
      .prepare(
        `INSERT INTO files_upload_guard(valid) SELECT EXISTS (
      SELECT 1 FROM files_multipart_cleanup WHERE ticket=? AND object_key=? AND handle=? AND phase='starting')`,
      )
      .bind(h.ticket, h.object_key, h.handle),
    d.db.prepare("DELETE FROM files_multipart_cleanup WHERE ticket=? AND phase='starting'").bind(h.ticket),
  ];
}

/** Withdraw an uncommitted reservation only by winning its staging row.
 * If D1 committed but its response was lost, the row is already gone. */
export async function withdrawMultipart(d: Drive, h: Handle) {
  const won = await d.db
    .prepare(
      `UPDATE files_multipart_cleanup SET phase='release',retry_at=0
    WHERE ticket=? AND handle=? AND phase='starting'`,
    )
    .bind(h.ticket, h.handle)
    .run();
  if (won.meta.changes) await releaseMultipart(d, h);
}

export async function releaseMultipart(d: Drive, h: Handle) {
  try {
    await d.blobs.abortMultipart(h.object_key, h.handle);
  } catch (error) {
    if (!multipartGone(error)) throw error;
  }
  await d.db.batch([
    d.db.prepare("UPDATE upload SET store_upload_id=NULL WHERE id=? AND status='aborted' AND store_upload_id=?").bind(h.ticket, h.handle),
    d.db.prepare("DELETE FROM files_multipart_cleanup WHERE ticket=? AND handle=? AND phase='release'").bind(h.ticket, h.handle),
  ]);
}

export async function abandonedMultipart(d: Drive) {
  const { results } = await d.db
    .prepare(
      `WITH
     fresh AS (SELECT ticket FROM files_multipart_cleanup WHERE retry_at=0 ORDER BY rowid LIMIT 20),
     due AS (SELECT ticket FROM files_multipart_cleanup WHERE retry_at>0 AND retry_at<=?1 ORDER BY retry_at,rowid LIMIT 8)
     UPDATE files_multipart_cleanup SET phase='release',${cleanupRetry}
     WHERE ticket IN (SELECT ticket FROM fresh UNION ALL SELECT ticket FROM due)
     RETURNING ticket,object_key,handle`,
    )
    .bind(d.now())
    .all<Handle>();
  return results;
}
