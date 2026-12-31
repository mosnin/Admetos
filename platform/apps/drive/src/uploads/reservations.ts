import { DRIVE_FREE_BYTES, DRIVE_PART_BYTES, DRIVE_UPLOAD_TTL_SECONDS, type DriveUploadTicket } from "@admetos/contracts";
import { outboundTraceparent } from "@admetos/sdk/trace";
import { DriveError, type Drive } from "../core/context.js";
import type { Actor } from "../core/identity.js";
import { iso } from "../core/journal.js";
import type { FileRow } from "../core/rows.js";
import { budgetError, checkRoom } from "../storage/capacity.js";
import { objectKey } from "../storage/keys.js";
import type { UploadRow } from "./record.js";
import { isTreeConflict, treeSlotWrites } from "./tree-slots.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, newId, randomText, sha256Hex } from "../util.js";

/**
 * Opening a ticket commits all holds together, including any limited link.
 * R2 reaps abandoned multiparts independently. A stored ticket is resumable
 * or expired by the sweep even after a lost response.
 */
export async function openUpload(
  d: Drive,
  orgId: string,
  place: { kind: FileRow["space_kind"]; ref: string; folderId: string | null },
  fileId: string,
  input: {
    name: string;
    bytes: number;
    mediaType?: string | undefined;
    replaceFileId?: string | undefined;
    baseVersionId?: string;
    checkoutToken?: string;
    resumable?: boolean;
    startKey?: string;
    dropReview?: string;
    excerpts?: string;
    tree?: import("@admetos/contracts").DropApproval;
  },
  actor: Actor,
  urlBase: string,
  role: "owner" | "admin" | "member" | null = null,
  guestInvite?: string,
  appGrant?: string,
  product?: { review: string; request: string },
  sync?: string,
  incoming?: { review: string; expires: number },
): Promise<DriveUploadTicket> {
  // An initial response can be lost after the quota hold commits. Repeat the
  // same ticket only *before* any part or handle rotation. Authentication,
  // destination, role, drop review and limits were checked before reaching
  // this point. A different file or a retired ticket must never start over.
  const tokenFor = async (id: string, key: string) =>
    "dut_" + (await hmacSha256Hex(d.urlSecret, canonicalJson(["files.upload.ticket.v1", id, key]))).slice(0, 40);
  const replay = async (key: string): Promise<DriveUploadTicket | null> => {
    const row = await d.db.prepare("SELECT * FROM upload WHERE start_key=?").bind(key).first<UploadRow>();
    if (!row) return null;
    const token = await tokenFor(row.id, key);
    if (
      row.org_id !== orgId ||
      row.by_type !== "user" ||
      actor.type !== "user" ||
      row.by_id !== actor.id ||
      row.by_role !== role ||
      row.status !== "open" ||
      row.expires_at <= d.now() ||
      row.parts_revision !== 0 ||
      row.replace_file_id !== null ||
      row.name !== input.name ||
      row.bytes !== input.bytes ||
      row.declared_type !== (input.mediaType?.slice(0, 100) ?? null) ||
      row.folder_id !== place.folderId ||
      row.space_kind !== place.kind ||
      row.space_ref !== place.ref ||
      row.drop_review !== (input.dropReview ?? null) ||
      !constantTimeEqual(row.token_hash, await sha256Hex(token)) ||
      (await d.db.prepare("SELECT 1 FROM upload_part WHERE upload_id=? LIMIT 1").bind(row.id).first())
    )
      throw new DriveError("conflict", "Review the earlier upload before sending this file again");
    return {
      uploadId: row.id,
      url: `${urlBase}/${row.id}`,
      token,
      parts: row.parts,
      partBytes: DRIVE_PART_BYTES,
      expiresAt: iso(row.expires_at),
    };
  };
  if (input.startKey) {
    const ticket = await replay(input.startKey);
    if (ticket) return ticket;
  }
  const id = newId("upl");
  const token = input.startKey ? await tokenFor(id, input.startKey) : `dut_${randomText(40)}`;
  const expires = incoming?.expires ?? d.now() + DRIVE_UPLOAD_TTL_SECONDS * 1000;
  const versionId = newId("ver");
  const key = objectKey(orgId, fileId, versionId);
  const parts = Math.max(1, Math.ceil(input.bytes / DRIVE_PART_BYTES));
  let storeUpload: string | null = null;
  try {
    if (parts > 1) {
      await checkRoom(d, orgId, input.bytes);
      storeUpload = await d.blobs.createMultipart(key, "application/octet-stream");
    }
    await d.db.batch([
      ...treeSlotWrites(d, input.tree, "file", id, input.name),
      d.db
        .prepare("INSERT INTO files_upload_hold(org_id,bytes,included,share_id,link_role,started) VALUES(?,?,?,?,?,?)")
        .bind(
          orgId,
          input.bytes,
          DRIVE_FREE_BYTES,
          actor.type === "link" ? actor.id : null,
          actor.type === "link" ? (input.replaceFileId ? "editor" : "upload") : null,
          d.now(),
        ),
      d.db
        .prepare(
          `INSERT INTO upload (id, org_id, token_hash, space_kind, space_ref, folder_id, name, declared_type, bytes, parts, replace_file_id, base_version_id, file_id, version_id, object_key, store_upload_id, status, by_type, by_id, by_role, trace_id, created_at, expires_at,web_resume,guest_invite,app_grant,product_review,product_request,sync_review,account_copy,checkout_token,drop_review,start_key,excerpt_refs)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .bind(
          id,
          orgId,
          await sha256Hex(token),
          place.kind,
          place.ref,
          place.folderId,
          input.name,
          input.mediaType?.slice(0, 100) ?? null,
          input.bytes,
          parts,
          input.replaceFileId ?? null,
          input.baseVersionId ?? null,
          fileId,
          versionId,
          key,
          storeUpload,
          actor.type,
          actor.id,
          role,
          outboundTraceparent() ?? null,
          d.now(),
          expires,
          input.resumable ? 1 : 0,
          guestInvite ?? null,
          appGrant ?? null,
          product?.review ?? null,
          product?.request ?? null,
          sync ?? null,
          incoming?.review ?? null,
          input.checkoutToken ?? null,
          input.dropReview ?? null,
          input.startKey ?? null,
          input.excerpts ?? null,
        ),
    ]);
  } catch (err) {
    if (storeUpload) await d.blobs.abortMultipart(key, storeUpload).catch(() => undefined);
    // A racing attempt may already have taken the last available bytes.
    // The failed batch rolled back its holds and its R2 upload was aborted.
    if (input.startKey) {
      const ticket = await replay(input.startKey);
      if (ticket) return ticket;
    }
    if (String(err).includes("files_content_locked")) throw new DriveError("conflict", "The check-out changed. Review the file again");
    if (input.tree && isTreeConflict(err)) throw new DriveError("conflict", "Check this folder upload in Storage");
    if (String(err).includes("incoming_copy")) throw new DriveError("conflict", "This copy has already started");
    if (String(err).includes("upload.product_request")) throw new DriveError("conflict", "This request has already started");
    throw budgetError(err);
  }
  return { uploadId: id, url: `${urlBase}/${id}`, token, partBytes: DRIVE_PART_BYTES, parts, expiresAt: iso(expires) };
}
