import { DriveError, type Drive } from "../core/context.js";
import { releaseObjects } from "../storage/release.js";
import { multipartGone } from "../storage/objects.js";
import type { Guard } from "../core/journal.js";
import { claimStranded, lostClaim, ownsClaim, type UploadClaim } from "./claims.js";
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
  if (record) writes.push(...record({ when: expected, args: match }));
  writes.push(d.db.prepare("UPDATE upload SET status='aborted' WHERE " + where).bind(...match));
  const result = await d.db.batch(writes);
  if (!result.at(-1)?.meta.changes) {
    if (conflict) throw conflict;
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
    if (!multipartGone(err)) return;
  }
  await d.db.prepare("UPDATE upload SET store_upload_id=NULL WHERE id=? AND status='aborted'").bind(u.id).run();
}
