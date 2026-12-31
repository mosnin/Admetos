import { DRIVE_PART_BYTES } from "@admetos/contracts";
import { DriveError, type Drive } from "../core/context.js";
import { iso } from "../core/journal.js";
import { releaseObjects } from "../storage/release.js";
import { abort, STRANDED_MS } from "./abort.js";
import { heldCheck, waitingForCheck, type UploadRow } from "./record.js";
import { constantTimeEqual, newId, sha256Hex } from "../util.js";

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

function hex(b: Uint8Array): string {
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function unhex(s: string): Uint8Array {
  return new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));
}

export async function sha256Bytes(b: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>)));
}

/** Store part `n`. Sending a part again replaces it, which is what makes an upload resumable. */
export async function putPart(d: Drive, id: string, token: string, n: number, bytes: Uint8Array): Promise<{ n: number; bytes: number }> {
  return storePart(d, await uploadFor(d, id, token), n, bytes);
}

export async function storePart(d: Drive, u: UploadRow, n: number, bytes: Uint8Array): Promise<{ n: number; bytes: number }> {
  const id = u.id;
  if (u.status !== "open" || u.expires_at <= d.now()) throw new DriveError("upload_closed", "This upload is closed");
  if (!Number.isInteger(n) || n < 1 || n > u.parts) throw new DriveError("invalid", `Parts are numbered 1 to ${u.parts}`);
  const want = n < u.parts ? DRIVE_PART_BYTES : u.bytes - DRIVE_PART_BYTES * (u.parts - 1);
  if (bytes.length !== want) throw new DriveError("invalid", `Part ${n} must be exactly ${want} bytes`);
  const claim = newId("wrt");
  const now = d.now();
  // Claim before touching R2. Retrying a previously acknowledged part makes
  // it incomplete again until the new bytes, digest and first bytes agree.
  // Only a crashed writer needs the lease to expire. Failed writes release it.
  const result = await d.db.batch([
    d.db
      .prepare(
        `INSERT INTO upload_part (upload_id,n,etag,bytes,sha256,writing,claimed_at)
      SELECT id,?2,'',0,'',?3,?4 FROM upload WHERE id=?1 AND status='open' AND expires_at>?4 AND token_hash=?6
      ON CONFLICT(upload_id,n) DO UPDATE SET etag='',bytes=0,sha256='',writing=?3,claimed_at=?4
      WHERE writing IS NULL OR claimed_at<=?5`,
      )
      .bind(id, n, claim, now, now - STRANDED_MS, u.token_hash),
    d.db
      .prepare(
        `UPDATE upload SET parts_revision=parts_revision+1 WHERE id=?1 AND
      EXISTS (SELECT 1 FROM upload_part WHERE upload_id=?1 AND n=?2 AND writing=?3)`,
      )
      .bind(id, n, claim),
  ]);
  if (!result[0]?.meta.changes) throw new DriveError("conflict", "This part is busy or its upload has closed");
  try {
    const etag = u.parts === 1 ? "single" : await d.blobs.uploadPart(u.object_key, u.store_upload_id!, n, bytes);
    if (u.parts === 1) await d.blobs.put(u.object_key, bytes, "application/octet-stream");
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
    if (!stored.at(-1)?.meta.changes) {
      // Cancel may have deleted the object while R2 was still receiving it.
      // Only an aborted upload can release its key. Never delete a winner's.
      if (u.parts === 1 && (await d.db.prepare("SELECT 1 FROM upload WHERE id=? AND status='aborted'").bind(id).first())) {
        await d.db.prepare("INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id) VALUES ('object',?,?)").bind(u.object_key, u.org_id).run();
        await releaseObjects(d, [u.object_key]).catch(() => undefined);
      }
      throw new DriveError("upload_closed", "This upload is closed");
    }
    return { n, bytes: bytes.length };
  } catch (err) {
    await d.db.prepare("DELETE FROM upload_part WHERE upload_id=? AND n=? AND writing=?").bind(id, n, claim).run();
    throw err;
  }
}

/** Where an upload stands. A completed one names its file and version: completing it again answers the same file. */
export async function uploadStatus(
  d: Drive,
  id: string,
  token: string,
): Promise<{ status: string; parts: number; received: number[]; expiresAt: string; fileId?: string; versionId?: string }> {
  const u = await uploadFor(d, id, token);
  if (waitingForCheck(u)) throw heldCheck();
  return { ...(await statusOf(d, u)), ...(u.status === "completed" ? { fileId: u.file_id, versionId: u.version_id } : {}) };
}

export async function statusOf(d: Drive, u: UploadRow): Promise<{ status: string; parts: number; received: number[]; expiresAt: string }> {
  const { results } = await d.db
    .prepare("SELECT n FROM upload_part WHERE upload_id = ? AND writing IS NULL ORDER BY n")
    .bind(u.id)
    .all<{ n: number }>();
  return { status: u.status, parts: u.parts, received: results.map((r) => r.n), expiresAt: iso(u.expires_at) };
}

export async function abortUpload(d: Drive, id: string, token: string): Promise<void> {
  const u = await uploadFor(d, id, token);
  if (waitingForCheck(u)) await abort(d, u, "completing", u.parts_revision);
  else await abort(d, u);
}
