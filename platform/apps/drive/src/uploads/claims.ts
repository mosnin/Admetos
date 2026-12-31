import { DRIVE_APP, DRIVE_PART_BYTES, DRIVE_UPLOAD_TTL_SECONDS } from "@admetos/contracts";
import { DriveError, type Drive } from "../core/context.js";
import { auditStmt, type Guard } from "../core/journal.js";
import type { UploadRow } from "./record.js";

export const STRANDED_MS = 5 * 60_000;

// A failed PUT can outlive its caller. If we retire a single-use key
// without a positive receipt, delete eagerly but keep a second pass for
// one ticket lifetime. Multipart handles have their own abort protocol.
export const LATE_PUT_MS = DRIVE_UPLOAD_TTL_SECONDS * 1000;
export const unconfirmedPut = `parts=1 AND parts_revision>0 AND NOT EXISTS (
  SELECT 1 FROM upload_part WHERE upload_id=upload.id AND n=1 AND writing IS NULL
)`;

/** Only a successful D1 transition returns this row. The timestamp changes
 * on takeover. A user retry also rotates the revision and upload token.
 * Every terminal write must compare these values in its own transaction. */
export type UploadClaim = UploadRow & { status: "completing"; completing_at: number; scan_wait: 0 | 2 };

export type Part = { n: number; bytes: number; etag: string; sha256: string };

export function partLength(u: Pick<UploadRow, "parts" | "bytes">, n: number) {
  return n < u.parts ? DRIVE_PART_BYTES : u.bytes - DRIVE_PART_BYTES * (u.parts - 1);
}

/** One manifest check for the original request, a manual review and cron.
 * A partial or unacknowledged set must never supply a publication digest. */
export async function manifest(d: Drive, u: UploadRow): Promise<Part[] | null> {
  const { results: parts } = await d.db
    .prepare("SELECT n, etag, bytes, sha256 FROM upload_part WHERE upload_id=? AND writing IS NULL ORDER BY n")
    .bind(u.id)
    .all<Part>();
  if (parts.length !== u.parts || u.parts !== Math.max(1, Math.ceil(u.bytes / DRIVE_PART_BYTES))) return null;
  if (
    parts.some((part, i) => part.n !== i + 1 || !part.etag || part.bytes !== partLength(u, part.n) || !/^[0-9a-f]{64}$/i.test(part.sha256))
  )
    return null;
  return parts;
}

export const lostClaim = () => new DriveError("conflict", "Another request took over this upload. Check the transfer again.");

export async function claimOpen(d: Drive, u: UploadRow): Promise<UploadClaim> {
  const now = d.now();
  const claim = await d.db
    .prepare(
      `UPDATE upload SET status='completing',completing_at=?
    WHERE id=? AND status='open' AND parts_revision=? AND token_hash=? AND expires_at>? AND scan_wait=0
    RETURNING *`,
    )
    .bind(now, u.id, u.parts_revision, u.token_hash, now)
    .first<UploadClaim>();
  if (!claim) throw lostClaim();
  return claim;
}

/** Only the holder of the still-current stale snapshot may take it over.
 * A held scan changes from 1 (awaiting review) to 2 (sealed, in review). */
export function claimStranded(d: Drive, u: UploadRow) {
  const now = d.now();
  return d.db
    .prepare(
      `UPDATE upload SET completing_at=?, scan_wait=CASE WHEN scan_wait=1 THEN 2 ELSE scan_wait END
     WHERE id=? AND status='completing' AND completing_at<=? AND completing_at=? AND parts_revision=?
       AND scan_wait=? AND token_hash=? RETURNING *`,
    )
    .bind(now, u.id, now - STRANDED_MS, u.completing_at, u.parts_revision, u.scan_wait, u.token_hash)
    .first<UploadClaim>();
}

export function ownsClaim(u: UploadClaim): Guard {
  return {
    when: "id=? AND status='completing' AND completing_at=? AND parts_revision=? AND token_hash=? AND scan_wait=?",
    args: [u.id, u.completing_at, u.parts_revision, u.token_hash, u.scan_wait],
  };
}

/** file_upload_guard also checks the live destination. A stale claim
 * supplies a null ID, which fails that assertion and rolls back the batch. */
export function publicationGuard(d: Drive, u: UploadClaim) {
  const guard = ownsClaim(u);
  return d.db.prepare(`INSERT INTO file_upload_guard(id) VALUES ((SELECT id FROM upload WHERE ${guard.when}))`).bind(...guard.args);
}

export async function holdClaim(d: Drive, u: UploadClaim, required: boolean, web: boolean) {
  const guard = ownsClaim(u);
  const [held] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE upload SET scan_wait=1, scan_attempts=scan_attempts+1, requires_engine=?,completing_at=?,parts_revision=parts_revision+?
      WHERE ${guard.when}`,
      )
      .bind(+required, d.now(), +web, ...guard.args),
    auditStmt(
      d,
      u.org_id,
      { type: "system", id: DRIVE_APP },
      "upload.held",
      u.folder_id ?? u.file_id,
      { attempt: u.scan_attempts + 1 },
      { when: "changes()=1", args: [] },
    ),
  ]);
  if (!held?.meta.changes) throw lostClaim();
}
