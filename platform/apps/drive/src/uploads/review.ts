import type { HeldSubmission, ResumeTransfer } from "@admetos/contracts";
import { fileFor, fileNode, folderFor, levelOn } from "../access/authority.js";
import { MANAGER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { auditStmt, iso } from "../core/journal.js";
import type { FileRow } from "../core/rows.js";
import { throttle } from "../core/throttle.js";
import { purgeFile } from "../items/trash.js";
import { abortClaim } from "./abort.js";
import { manifest, type UploadClaim } from "./claims.js";
import { finish } from "./complete.js";
import { mayFinish } from "./eligibility.js";
import { heldCheck, nextCheck, waitingForCheck, type UploadRow } from "./record.js";
import { heldWeb, recoverable, transferDestination } from "./recovery.js";
import { constantTimeEqual, randomText, sha256Hex } from "../util.js";

/** Only the uploader can release a sealed object, after reviewing its
 * destination again. No part can change and there is no second R2 completion. */
export async function retryUploadCheck(d: Drive, p: Principal, input: Pick<ResumeTransfer, "id" | "revision" | "review">) {
  const u = await recoverable(d, p, input.id, input.revision);
  if (p.kind !== "person" || !waitingForCheck(u) || !u.requires_engine)
    throw new DriveError("conflict", "This upload is not waiting for a safety check");
  const retry = nextCheck(u);
  if (!retry || retry > d.now()) throw new DriveError("rate_limited", "Check the retry time in Storage");
  if (!d.scanner?.managed) throw heldCheck();
  const target = await transferDestination(d, p, u);
  if (!target || !constantTimeEqual(target.review.proof, input.review)) throw new DriveError("conflict", "Review the destination again");
  await throttle(d, p, "upload.retryCheck", 60);
  const claimed = await d.db
    .prepare(
      `UPDATE upload SET scan_wait=2, completing_at=?, by_role=?, drop_review=?,
      parts_revision=parts_revision+1, token_hash=?
    WHERE id=? AND org_id=? AND by_id=? AND parts_revision=? AND expires_at>? AND ${heldWeb} RETURNING *`,
    )
    .bind(d.now(), p.role, target.stamp, await sha256Hex(randomText(40)), u.id, p.orgId, p.userId, u.parts_revision, d.now())
    .first<UploadClaim>();
  if (!claimed) throw new DriveError("conflict", "The upload changed during review");
  const results = await manifest(d, claimed);
  if (!results || !(await mayFinish(d, claimed))) {
    await abortClaim(d, claimed);
    throw new DriveError("conflict", "The upload or destination is no longer available");
  }
  const file = await finish(d, claimed, results, "reject");
  return { id: file.id, version: file.versionId };
}

/** Account managers see names only for destinations they manage. Private
 * items of other members stay invisible, even in a moderation queue. */
export async function quarantine(d: Drive, p: Principal) {
  if (p.kind !== "person") throw new DriveError("forbidden", "People only");
  const items: HeldSubmission[] = [];
  for (const kind of ["held", "blocked"] as const) {
    const held = kind === "held";
    const rows = await d.db
      .prepare(
        `SELECT id,name,bytes,${held ? "completing_at" : "updated_at"} AS stamp,
        ${held ? "scan_attempts" : "1"} AS attempts,space_kind,space_ref,folder_id,org_id
      FROM ${held ? "upload" : "file"} WHERE org_id=? AND ${held ? "status='completing' AND scan_wait=1 AND by_type='link'" : "scan='blocked' AND trashed_at IS NULL"}
        AND ((space_kind='private' AND space_ref=?) OR (space_kind<>'private' AND ?)) ORDER BY stamp DESC LIMIT 50`,
      )
      .bind(p.orgId, p.userId, p.role === "member" ? 0 : 1)
      .all<FileRow & { stamp: number; attempts: number }>();
    for (const row of rows.results) {
      if ((await levelOn(d, p, fileNode(row))) < MANAGER) continue;
      items.push({
        id: row.id,
        name: row.name,
        bytes: row.bytes,
        state: held ? "waiting" : "blocked",
        attempts: row.attempts,
        at: iso(row.stamp),
      });
    }
  }
  return { items, engine: d.scanner?.managed ? "managed" : d.requireScanner ? "required" : "basic" } as const;
}

export async function inspectUpload(d: Drive, p: Principal, id: string, action: "discard" | "retry") {
  if (p.kind !== "person") throw new DriveError("forbidden", "Only people can review submissions");
  if (id.startsWith("fil_")) {
    const { file } = await fileFor(d, p, id, MANAGER);
    if (file.scan !== "blocked" || file.trashed_at !== null || action !== "discard")
      throw new DriveError("conflict", "Submission no longer blocked");
    await purgeFile(d, file, actorOf(p), "purged");
    return null;
  }
  const u = await d.db
    .prepare(
      "SELECT * FROM upload WHERE id=? AND org_id=? AND scan_wait=1 AND status='completing' AND by_type='link' AND replace_file_id IS NULL",
    )
    .bind(id, p.orgId)
    .first<UploadRow>();
  if (!u || !u.folder_id) throw new DriveError("not_found", "No such submission");
  await folderFor(d, p, u.folder_id, MANAGER);
  const claim = await d.db
    .prepare(
      `UPDATE upload SET scan_wait=2,completing_at=? WHERE id=? AND scan_wait=1 AND status='completing'
      AND completing_at IS ? AND scan_attempts=? AND parts_revision=? RETURNING *`,
    )
    .bind(d.now(), id, u.completing_at, u.scan_attempts, u.parts_revision)
    .first<UploadClaim>();
  if (!claim) throw new DriveError("conflict", "Already being reviewed");
  const parts = action === "retry" ? await manifest(d, claim) : null;
  const folderId = u.folder_id;
  if (!parts || claim.expires_at <= d.now() || !(await mayFinish(d, claim))) {
    await abortClaim(d, claim, (guard) => [auditStmt(d, p.orgId, actorOf(p), "upload.discarded", folderId, {}, guard)]);
    return null;
  }
  await finish(d, claim, parts, "retain");
  return null;
}
