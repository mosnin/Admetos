import { DRIVE_PART_BYTES, type DriveUploadTicket, type FilesTransfers, type ResumeTransfer } from "@admetos/contracts";
import { fileNode, fileRow, folderFor, levelOn } from "../access/authority.js";
import { placeFor } from "../access/destinations.js";
import { CONTRIBUTE, VIEWER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { canWrite, type Principal } from "../core/identity.js";
import { iso } from "../core/journal.js";
import { spaceOf } from "../core/rows.js";
import { recoveryAudience } from "../drop.js";
import { checkSize } from "../storage/capacity.js";
import { abort, STRANDED_MS } from "./abort.js";
import { mayFinish } from "./complete.js";
import { uploadFor } from "./parts.js";
import { heldCheck, nextCheck, waitingForCheck, type UploadRow } from "./record.js";
import { constantTimeEqual, randomText, sha256Hex } from "../util.js";

// Only new resumable uploads from the signed-in queue can wait on the
// uploader. Replacement, integration and link flows keep their own rules.
export const heldWeb =
  "web_resume=1 AND by_type='user' AND start_key IS NOT NULL AND replace_file_id IS NULL AND status='completing' AND scan_wait=1";

const openWeb = "web_resume=1 AND by_type='user' AND replace_file_id IS NULL AND status='open'";

const pendingOwner = "by_id=?1 AND org_id=?2 AND expires_at>?3";

export async function recoverable(d: Drive, p: Principal, id: string, revision: number) {
  if (p.kind !== "person" || p.guest || p.consent || !canWrite(p)) throw new DriveError("forbidden", "A signed-in person is required");
  const u = await d.db
    .prepare(`SELECT * FROM upload WHERE ${pendingOwner} AND id=?4 AND ((${openWeb}) OR (${heldWeb}))`)
    .bind(p.userId, p.orgId, d.now(), id)
    .first<UploadRow>();
  if (!u) throw new DriveError("not_found", "No unfinished upload");
  if (revision !== u.parts_revision) throw new DriveError("conflict", "This upload has changed");
  return u;
}

/** Describe only destinations the uploader can still write to. No folder
 * names or parent paths from expired grants are returned to a former editor. */
export async function transferDestination(d: Drive, p: Principal, u: UploadRow) {
  if (p.kind !== "person" || p.guest || p.consent || u.space_kind === "app") return null;
  try {
    const place = { kind: u.space_kind, ref: u.space_ref, folderId: u.folder_id };
    let destination: string;
    if (u.folder_id) {
      const { folder } = await folderFor(d, p, u.folder_id, CONTRIBUTE);
      if (
        folder.trashed_at !== null ||
        folder.org_id !== u.org_id ||
        folder.space_kind !== u.space_kind ||
        folder.space_ref !== u.space_ref
      )
        return null;
      destination = folder.name;
    } else {
      await placeFor(d, p, spaceOf(u.space_kind, u.space_ref), null);
      destination = u.space_kind === "private" ? "Only me" : u.space_kind === "team" ? "Team files" : p.personal ? "My files" : "Workspace";
    }
    const result = await recoveryAudience(d, p, place, destination, u);
    return { destination, ...result };
  } catch (e) {
    if (e instanceof DriveError) return null;
    throw e;
  }
}

/** An old tab may still have a person-bound upload from before Files.
 * Its sealed Web handle is not proof of the current workspace. Read the
 * original reservation on every use without exposing its metadata, adding
 * it to recovery lists or issuing a new credential. Never adopt an old
 * replacement, which lacks a reviewed base revision. */
export async function confirmLegacyUpload(d: Drive, p: Principal, id: string, token: string): Promise<boolean> {
  if (p.kind !== "person" || !p.filesSession || p.guest || p.consent || !canWrite(p)) return false;
  const u = await uploadFor(d, id, token);
  if (
    u.org_id !== p.orgId ||
    u.by_type !== "user" ||
    u.by_id !== p.userId ||
    u.expires_at <= d.now() ||
    u.status === "aborted" ||
    u.space_kind === "app" ||
    u.web_resume !== 0 ||
    u.start_key ||
    u.replace_file_id ||
    u.base_version_id ||
    u.account_copy ||
    u.sync_review ||
    u.drop_review ||
    u.excerpt_refs ||
    u.product_review ||
    u.proposal_id ||
    u.app_grant ||
    u.guest_invite ||
    u.scan_wait
  )
    return false;
  if (!(await mayFinish(d, u))) return false;
  if (u.status === "completed") {
    const file = await fileRow(d, u.file_id);
    return (
      !!file &&
      file.org_id === p.orgId &&
      file.trashed_at === null &&
      file.version_id === u.version_id &&
      (await levelOn(d, p, fileNode(file))) >= VIEWER
    );
  }
  checkSize(d, u.bytes);
  return !!(await transferDestination(d, p, u));
}

export async function pendingTransfers(d: Drive, p: Principal): Promise<FilesTransfers> {
  if (p.kind !== "person" || p.guest || p.consent || !canWrite(p)) throw new DriveError("forbidden", "A signed-in person is required");
  // Keep both branches on scoped indexes instead of scanning the global expiry queue.
  const rows = await d.db
    .prepare(
      `SELECT * FROM upload INDEXED BY upload_pending_person WHERE ${pendingOwner} AND ${openWeb}
    UNION ALL SELECT * FROM upload INDEXED BY held_uploads WHERE ${pendingOwner} AND ${heldWeb}
    ORDER BY created_at DESC,id LIMIT 21`,
    )
    .bind(p.userId, p.orgId, d.now())
    .all<UploadRow>();
  const selected = rows.results.slice(0, 20);
  if (!selected.length) return { items: [], more: false };
  const parts = await d.db
    .prepare(
      `SELECT upload_id,n,bytes,writing IS NOT NULL AS writing,claimed_at FROM upload_part
    WHERE upload_id IN (SELECT value FROM json_each(?)) ORDER BY upload_id,n`,
    )
    .bind(JSON.stringify(selected.map((r) => r.id)))
    .all<{ upload_id: string; n: number; bytes: number; writing: number; claimed_at: number | null }>();
  const items: FilesTransfers["items"] = [];
  for (const u of selected) {
    const own = parts.results.filter((row) => row.upload_id === u.id);
    const received = own.filter((r) => !r.writing);
    const target = await transferDestination(d, p, u);
    const retry = nextCheck(u);
    items.push({
      ...(waitingForCheck(u) && { inspection: { attempts: u.scan_attempts, ...(retry && { retryAt: iso(retry) }) } }),
      id: u.id,
      name: u.name,
      bytes: u.bytes,
      revision: u.parts_revision,
      expiresAt: iso(u.expires_at),
      partBytes: DRIVE_PART_BYTES,
      received: received.map((row) => row.n),
      receivedBytes: received.reduce((n, row) => n + row.bytes, 0),
      busy: own.some((row) => row.writing && (row.claimed_at ?? 0) > d.now() - STRANDED_MS),
      destination: target?.destination ?? null,
      ...(target && { review: target.review }),
      ...(target && !u.folder_id && u.space_kind === "team" && { teamRoot: u.space_ref }),
    });
  }
  return { items, more: rows.results.length > selected.length };
}

/** Require the same user, workspace, destination permission, part snapshot,
 * and matching bytes for all acknowledged parts. Rotate the upload handle
 * inside the compare-and-set so an older tab cannot send or cancel it. */
export async function resumeTransfer(d: Drive, p: Principal, input: ResumeTransfer): Promise<DriveUploadTicket> {
  const u = await recoverable(d, p, input.id, input.revision);
  if (waitingForCheck(u)) throw heldCheck();
  const target = await transferDestination(d, p, u);
  if (!target || p.kind !== "person") throw new DriveError("forbidden", "The destination is unavailable");
  if (typeof input.review !== "string" || !constantTimeEqual(target.review.proof, input.review))
    throw new DriveError("conflict", "Review the current upload destination and sharing");
  const parts = await d.db
    .prepare("SELECT n,sha256 FROM upload_part WHERE upload_id=? AND writing IS NULL ORDER BY n")
    .bind(u.id)
    .all<{ n: number; sha256: string }>();
  const expected = await sha256Hex(parts.results.map((row) => row.n + "=" + row.sha256).join(","));
  if (!constantTimeEqual(expected, input.proof)) throw new DriveError("invalid", "Select the original file");
  const token = "dut_" + randomText(40);
  const claimed = await d.db
    .prepare(
      `UPDATE upload SET token_hash=?,by_role=?,drop_review=?,parts_revision=parts_revision+1
    WHERE id=? AND token_hash=? AND parts_revision=? AND status='open' AND expires_at>?
    AND NOT EXISTS (SELECT 1 FROM upload_part WHERE upload_id=? AND writing IS NOT NULL AND claimed_at>?)`,
    )
    .bind(await sha256Hex(token), p.role, target.stamp, u.id, u.token_hash, input.revision, d.now(), u.id, d.now() - STRANDED_MS)
    .run();
  if (!claimed.meta.changes) throw new DriveError("conflict", "This transfer is already active or has changed");
  return {
    uploadId: u.id,
    token,
    url: d.publicUrl + "/v1/uploads/" + u.id,
    parts: u.parts,
    partBytes: DRIVE_PART_BYTES,
    expiresAt: iso(u.expires_at),
  };
}

export async function discardTransfer(d: Drive, p: Principal, id: string, revision: number) {
  const u = await recoverable(d, p, id, revision);
  await abort(d, u, waitingForCheck(u) ? "completing" : "open", revision);
}
