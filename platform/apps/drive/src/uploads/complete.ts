import { DRIVE_MAX_VERSIONS, type DriveFile } from "@admetos/contracts";
import { fileRow } from "../access/authority.js";
import { DriveError, type Drive } from "../core/context.js";
import { fileView } from "../core/rows.js";
import { pruneAfterCommit } from "../items/retention.js";
import { indexSaved } from "../storage/previews.js";
import { releaseCommittedObjects } from "../storage/release.js";
import { abort, abortClaim } from "./abort.js";
import { claimOpen, manifest, type Part, type UploadClaim } from "./claims.js";
import { mayFinish } from "./eligibility.js";
import { inspect } from "./inspection.js";
import { uploadFor } from "./parts.js";
import type { Origin } from "./proofs.js";
import { publish, rejectBlocked } from "./publication.js";
import { heldCheck, waitingForCheck, type UploadRow } from "./record.js";

/** Finish an upload: the file (or its new version) exists after this, scanned and indexed. A repeat answers the same file. */
export async function completeUpload(
  d: Drive,
  id: string,
  token: string,
  blocked: "reject" | "retain" = "retain",
  via: "api" | "web" = "api",
): Promise<DriveFile> {
  const u = await uploadFor(d, id, token);
  if (waitingForCheck(u)) throw heldCheck();
  if (u.status === "completed") {
    const current = await fileRow(d, u.file_id);
    if (!current) throw new DriveError("not_found", "The completed upload no longer exists");
    if ((d.filePrincipal || u.guest_invite || u.app_grant) && !(await mayFinish(d, u)))
      throw new DriveError("not_found", "File unavailable");
    if ((u.guest_invite || u.app_grant) && current.version_id !== u.version_id) throw new DriveError("not_found", "File unavailable");
    return u.guest_invite || u.app_grant ? { ...fileView(current), folderId: null } : fileView(current);
  }
  const saved = await finishOpen(d, u, blocked, via);
  return u.guest_invite || u.app_grant ? { ...saved, folderId: null } : saved;
}

/** Win the right to finish an open upload with all its parts, then finish it. */
export async function finishOpen(
  d: Drive,
  u: UploadRow,
  blocked: "reject" | "retain" = "retain",
  via: "api" | "web" = "api",
): Promise<DriveFile> {
  if (u.status !== "open" || u.expires_at <= d.now()) throw new DriveError("upload_closed", "This upload is closed");
  const parts = await manifest(d, u);
  if (!parts) throw new DriveError("invalid", `Send all ${u.parts} parts first`);
  // Access is asked again as it is now, before the claim: an upload whose uploader may no longer write there
  // is ended, its space given back and its bytes deleted.
  if (!(await mayFinish(d, u))) {
    await abort(d, u);
    throw u.by_type === "link"
      ? new DriveError("not_found", "No such upload")
      : new DriveError("forbidden", "You may no longer add this file there");
  }
  return finish(d, await claimOpen(d, u), parts, blocked, via);
}

/** Resume only with the current claim and its validated parts. The same
 * sequence serves a direct completion, a manual review and cron recovery. */
export async function finish(
  d: Drive,
  u: UploadClaim,
  parts: Part[],
  blocked: "reject" | "retain",
  via: Origin = "api",
): Promise<DriveFile> {
  const inspection = await inspect(d, u, parts);
  // A grant or upload-only link can expire while a managed scanner streams.
  if (!(await mayFinish(d, u))) {
    await abortClaim(d, u);
    throw new DriveError("forbidden", "Access changed while the upload was being checked");
  }
  const { verdict, excerpt } = inspection;
  const replacing = u.replace_file_id !== null;
  // A rejected version must never hide a clean original. Browser and SDK
  // uploads have no quarantine UI: release their space immediately. Requests
  // retain their original, content-free receipt and moderation contract.
  if (verdict === "blocked" && (blocked === "reject" || replacing || !!u.product_review || !!u.account_copy)) {
    return rejectBlocked(d, u);
  }
  const saved = await publish(d, u, inspection, via);
  if (saved.reused) await releaseCommittedObjects(d, [u.object_key]);
  if (verdict === "clean") await indexSaved(d, u.file_id, u.version_id);
  if (saved.version > DRIVE_MAX_VERSIONS) await pruneAfterCommit(d, u.file_id, u.by_type === "link");
  // Migration 0072 clears the previous search excerpt on replacement.
  // Supply only the inspected excerpt of the version we just committed.
  return fileView({ ...saved, excerpt, thumbnail: saved.existing_thumbnail });
}
