import { DriveError, type Drive } from "../core/context.js";
import { releaseCommittedObjects } from "../storage/release.js";
import { releaseMultipart } from "../storage/multipart.js";
import type { Guard } from "../core/journal.js";
import { claimStranded, LATE_PUT_MS, lostClaim, ownsClaim, unconfirmedPut, type UploadClaim } from "./claims.js";
import { waitingForCheck, type UploadRow } from "./record.js";

/** User cancellations apply to an open transfer or a specific revision
 * waiting on the signed-in uploader. Active completions require a claim. */
export function abort(d: Drive, u: UploadRow, revision?: number) {
  const held = revision !== undefined && waitingForCheck(u);
  const guard: Guard = {
    when: "id=? AND status=? AND token_hash=?" + (revision !== undefined ? " AND parts_revision=?" : "") + (held ? " AND scan_wait=1" : ""),
    args: [u.id, held ? "completing" : "open", u.token_hash, ...(revision !== undefined ? [revision] : [])],
  };
  return release(d, u, guard, held, revision === undefined ? undefined : new DriveError("conflict", "This transfer has changed"));
}

type OnRelease = (condition: Guard) => D1PreparedStatement[];

export function abortClaim(d: Drive, claim: UploadClaim, record?: OnRelease) {
  return release(d, claim, ownsClaim(claim), true, lostClaim(), record);
}

/** A revocation may interrupt a stale completion only after acquiring it. */
export async function abortRevoked(d: Drive, u: UploadRow) {
  if (u.status === "open") return abort(d, u);
  const claim = await claimStranded(d, u);
  if (claim) await abortClaim(d, claim);
}

async function release(d: Drive, u: UploadRow, guard: Guard, sealed: boolean, conflict?: DriveError, record?: OnRelease): Promise<void> {
  // The same predicate protects the release, cleanup, audit and transition.
  const { when: where, args: match } = guard;
  const expected = "EXISTS (SELECT 1 FROM upload WHERE " + where + ")";
  const remove = u.parts === 1 || sealed;
  const writes = [
    d.db
      .prepare(`UPDATE org_usage SET reserved_bytes=max(0,reserved_bytes-?) WHERE org_id=? AND ${expected}`)
      .bind(u.bytes, u.org_id, ...match),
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
          `INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id,retry_at)
    SELECT 'object',object_key,org_id,CASE WHEN ${unconfirmedPut} THEN ? ELSE 0 END FROM upload WHERE ${where}`,
        )
        .bind(d.now() + LATE_PUT_MS, ...match),
    );
  // Decide whether we have a PUT receipt before removing the manifest.
  writes.push(d.db.prepare(`DELETE FROM upload_part WHERE upload_id=? AND ${expected}`).bind(u.id, ...match));
  if (record) writes.push(...record({ when: expected, args: match }));
  writes.push(d.db.prepare("UPDATE upload SET status='aborted' WHERE " + where).bind(...match));
  const result = await d.db.batch(writes);
  if (!result.at(-1)?.meta.changes) {
    if (conflict) throw conflict;
    return;
  }
  // The abort trigger has retained the handle for maintenance. A failed
  // eager release cannot undo the committed cancellation.
  if (u.store_upload_id)
    await releaseMultipart(d, { ticket: u.id, object_key: u.object_key, handle: u.store_upload_id }).catch(() => undefined);
  if (remove) await releaseCommittedObjects(d, [u.object_key]);
}
