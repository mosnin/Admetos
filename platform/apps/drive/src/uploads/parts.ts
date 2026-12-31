import { DriveError, type Drive } from "../core/context.js";
import { iso } from "../core/journal.js";
import { objectKey } from "../storage/keys.js";
import { releaseCommittedObjects } from "../storage/release.js";
import { abort } from "./abort.js";
import { LATE_PUT_MS, partLength, STRANDED_MS, unconfirmedPut } from "./claims.js";
import { completedReceipt } from "./eligibility.js";
import { heldCheck, waitingForCheck, type UploadRow } from "./record.js";
import { constantTimeEqual, hex, newId, sha256Bytes, sha256Hex } from "../util.js";

/**
 * The upload this credential opens. One begun through a file request is reached only with the request's token
 * too (`requestUploadFor`), so a request that has ended stops its uploads at their next call, and its
 * credential alone never reads back the file it made.
 */
export async function uploadFor(d: Drive, id: string, token: string): Promise<UploadRow> {
  const row = await anyUpload(d, id, token);
  if (row.by_type === "link") throw new DriveError("not_found", "No such upload");
  return row;
}

export async function anyUpload(d: Drive, id: string, token: string): Promise<UploadRow> {
  const row = /^upl_[A-Za-z0-9]{16,40}$/.test(id)
    ? await d.db.prepare("SELECT * FROM upload WHERE id = ?").bind(id).first<UploadRow>()
    : null;
  // The same answer for a wrong id and a wrong token.
  if (!row || !constantTimeEqual(row.token_hash, await sha256Hex(token))) throw new DriveError("not_found", "No such upload");
  return row;
}

/** Store part `n`. Sending a part again replaces it, which is what makes an upload resumable. */
export async function putPart(d: Drive, id: string, token: string, n: number, bytes: Uint8Array): Promise<{ n: number; bytes: number }> {
  return storePart(d, await uploadFor(d, id, token), n, bytes);
}

/** D1 chooses the writer before any R2 work. For a single part a new
 * attempt needs a fresh key. A suspended PUT may finish after the lease
 * expires, even after a replacement has already been published. Multipart
 * completion selects specific part ETags and has its own R2 upload ID. */
async function claimPart(d: Drive, u: UploadRow, n: number) {
  const id = u.id;
  const claim = newId("wrt");
  const now = d.now();
  const rotate = u.parts === 1 && u.parts_revision > 0;
  const key = rotate ? objectKey(u.org_id, u.file_id, newId("ver")) : u.object_key;
  // Claim before touching R2. Retrying a previously acknowledged part makes
  // it incomplete again until the new bytes, digest and first bytes agree.
  // Only a crashed writer needs the lease to expire. Failed writes release it.
  const writes = [
    d.db
      .prepare(
        `INSERT INTO upload_part (upload_id,n,etag,bytes,sha256,writing,claimed_at)
      SELECT id,?2,'',0,'',?3,?4 FROM upload WHERE id=?1 AND status='open' AND expires_at>?4 AND token_hash=?6
      AND (parts>1 OR (parts_revision=?7 AND object_key=?8))
      ON CONFLICT(upload_id,n) DO UPDATE SET etag='',bytes=0,sha256='',writing=?3,claimed_at=?4
      WHERE writing IS NULL OR claimed_at<=?5`,
      )
      .bind(id, n, claim, now, now - STRANDED_MS, u.token_hash, u.parts_revision, u.object_key),
    d.db
      .prepare(
        `UPDATE upload SET parts_revision=parts_revision+1,object_key=?4 WHERE id=?1 AND
      EXISTS (SELECT 1 FROM upload_part WHERE upload_id=?1 AND n=?2 AND writing=?3)`,
      )
      .bind(id, n, claim, key),
  ];
  if (rotate) {
    // Only retries pay for this read. The claim above compares the same
    // revision and key. Any intervening claim or receipt loses that CAS.
    const uncertain = await d.db.prepare(`SELECT 1 FROM upload WHERE id=? AND ${unconfirmedPut}`).bind(id).first();
    writes.push(
      d.db
        .prepare(
          `INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id,retry_at)
      SELECT 'object',?,?,? WHERE EXISTS (SELECT 1 FROM upload_part WHERE upload_id=? AND n=? AND writing=?)`,
        )
        .bind(u.object_key, u.org_id, uncertain ? now + LATE_PUT_MS : 0, id, n, claim),
    );
  }
  const result = await d.db.batch(writes);
  if (!result[0]?.meta.changes) throw new DriveError("conflict", "This part is busy or its upload has closed");
  if (rotate) await releaseCommittedObjects(d, [u.object_key]);
  return { claim, key };
}

/** A previous cleanup may have already run before the delayed PUT landed.
 * Keep the active key on ambiguous database errors and retry abandoned
 * deletes from the durable queue. */
async function releaseLostPart(d: Drive, u: UploadRow, key: string, confirmed: boolean) {
  const queued = await d.db
    .prepare(
      `INSERT OR REPLACE INTO file_cleanup(kind,ref,org_id,retry_at)
    SELECT 'object',?1,?2,?4 WHERE NOT EXISTS (SELECT 1 FROM upload WHERE id=?3 AND object_key=?1 AND status<>'aborted')
    AND NOT EXISTS (SELECT 1 FROM file_version WHERE object_key=?1)`,
    )
    .bind(key, u.org_id, u.id, confirmed ? 0 : d.now() + LATE_PUT_MS)
    .run();
  if (queued.meta.changes) await releaseCommittedObjects(d, [key]);
}

export async function storePart(d: Drive, u: UploadRow, n: number, bytes: Uint8Array): Promise<{ n: number; bytes: number }> {
  const id = u.id;
  if (u.status !== "open" || u.expires_at <= d.now()) throw new DriveError("upload_closed", "This upload is closed");
  if (!Number.isInteger(n) || n < 1 || n > u.parts) throw new DriveError("invalid", `Parts are numbered 1 to ${u.parts}`);
  const want = partLength(u, n);
  if (bytes.length !== want) throw new DriveError("invalid", `Part ${n} must be exactly ${want} bytes`);
  const { claim, key } = await claimPart(d, u, n);
  let confirmed = false;
  try {
    const etag = u.parts === 1 ? "single" : await d.blobs.uploadPart(key, u.store_upload_id!, n, bytes);
    if (u.parts === 1) {
      await d.blobs.put(key, bytes, "application/octet-stream");
      confirmed = true;
    }
    const stmts = [];
    stmts.push(
      d.db
        .prepare(
          `UPDATE upload SET parts_revision=parts_revision+1,head_hex=coalesce(?,head_hex)
      WHERE id=? AND status='open' AND EXISTS (SELECT 1 FROM upload_part WHERE upload_id=? AND n=? AND writing=?)`,
        )
        .bind(n === 1 ? hex(bytes.subarray(0, 512)) : null, id, id, n, claim),
    );
    stmts.push(
      d.db
        .prepare(
          `UPDATE upload_part SET etag=?,bytes=?,sha256=?,writing=NULL,claimed_at=NULL
      WHERE upload_id=? AND n=? AND writing=? AND EXISTS (SELECT 1 FROM upload WHERE id=? AND status='open')`,
        )
        .bind(etag, bytes.length, await sha256Bytes(bytes), id, n, claim, id),
    );
    const stored = await d.db.batch(stmts);
    if (!stored.at(-1)?.meta.changes) throw new DriveError("upload_closed", "This upload is closed");
    return { n, bytes: bytes.length };
  } catch (err) {
    await d.db.prepare("DELETE FROM upload_part WHERE upload_id=? AND n=? AND writing=?").bind(id, n, claim).run();
    if (u.parts === 1) await releaseLostPart(d, u, key, confirmed);
    throw err;
  }
}

/** For a still-authorized receipt, always identify the submitted version,
 * including when a subsequent save has become current. */
export async function uploadStatus(
  d: Drive,
  id: string,
  token: string,
): Promise<{ status: string; parts: number; received: number[]; expiresAt: string; fileId?: string; versionId?: string }> {
  const u = await uploadFor(d, id, token);
  if (waitingForCheck(u)) throw heldCheck();
  if (u.status !== "completed") return statusOf(d, u);
  await completedReceipt(d, u);
  // Publication removes the part manifest in the same transaction.
  return { status: u.status, parts: u.parts, received: [], expiresAt: iso(u.expires_at), fileId: u.file_id, versionId: u.version_id };
}

export async function statusOf(
  d: Drive,
  u: UploadRow,
): Promise<{ status: string; parts: number; received: number[]; expiresAt: string }> {
  const { results } = await d.db
    .prepare("SELECT n FROM upload_part WHERE upload_id = ? AND writing IS NULL ORDER BY n")
    .bind(u.id)
    .all<{ n: number }>();
  return { status: u.status, parts: u.parts, received: results.map((r) => r.n), expiresAt: iso(u.expires_at) };
}

export async function abortUpload(d: Drive, id: string, token: string): Promise<void> {
  const u = await uploadFor(d, id, token);
  if (waitingForCheck(u)) await abort(d, u, u.parts_revision);
  else await abort(d, u);
}
