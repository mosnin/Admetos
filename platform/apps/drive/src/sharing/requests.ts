import { DRIVE_REQUEST, DriveName, type DriveUploadTicket } from "@admetos/contracts";
import { archivedSql, folderFor } from "../access/authority.js";
import { enforce, forRecipient } from "../access/delivery.js";
import { mayLink, requireShare } from "../access/policy.js";
import { EDITOR } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import type { FileRow } from "../core/rows.js";
import { auditStmt, iso } from "../core/journal.js";
import { requireLinks } from "../guest.js";
import { contentOf } from "../items/content.js";
import { liveEditLink, liveRequest } from "./link-policy.js";
import { checkSize, uploadLimit } from "../storage/capacity.js";
import { abort } from "../uploads/abort.js";
import { finishOpen } from "../uploads/complete.js";
import { anyUpload, statusOf, storePart } from "../uploads/parts.js";
import { PendingScan, type UploadRow } from "../uploads/record.js";
import { openUpload } from "../uploads/reservations.js";
import { newId, randomText, sha256Hex } from "../util.js";

/**
 * A file request (ADR 0053 decision 18): a link on a folder that lets whoever holds it upload into it and
 * learn nothing else. Only a person makes one, and only where they may make a link; an agent never does, as it
 * never deletes, because it opens the workspace to people outside it. It ends within 30 days, its token is
 * shown once and only its digest is kept, and its caps are reserved with compare-and-set like the quota.
 */
export async function requestFiles(
  d: Drive,
  p: Principal,
  folderId: string,
  input: { expiresAt?: string | undefined; note?: string | undefined; maxFiles?: number | undefined; maxBytes?: number | undefined },
): Promise<{ shareId: string; token: string; expiresAt: string }> {
  if (p.kind !== "person") throw new DriveError("forbidden", "Only a person makes a file request");
  const { folder, level } = await folderFor(d, p, folderId, EDITOR);
  await requireShare(d, p, folderId, level, "link");
  await enforce(d, p, folder.org_id, folderId, ["share", "external"]);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
  if (folder.space_kind === "app") throw new DriveError("forbidden", "A product's files take no file requests");
  await requireLinks(d, folder.org_id);
  if (!mayLink(p.kind, level, folder.space_kind)) throw new DriveError("forbidden", "Only the space's owner makes links to it");
  const exp = input.expiresAt === undefined ? d.now() + DRIVE_REQUEST.defaultDays * 86_400_000 : Date.parse(input.expiresAt);
  if (!Number.isFinite(exp) || exp <= d.now() || exp > d.now() + DRIVE_REQUEST.maxDays * 86_400_000)
    throw new DriveError("invalid", "A file request needs an end within 30 days");
  const note = input.note?.trim() ? input.note.trim() : null;
  if (note !== null && (note.length > DRIVE_REQUEST.noteChars || /[\u0000-\u001f\u007f]/.test(note)))
    throw new DriveError("invalid", "A note is one line of at most 200 characters");
  const maxFiles = input.maxFiles ?? DRIVE_REQUEST.files.default;
  const maxBytes = input.maxBytes ?? DRIVE_REQUEST.bytes.default;
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > DRIVE_REQUEST.files.max)
    throw new DriveError("invalid", `maxFiles is 1 to ${DRIVE_REQUEST.files.max}`);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DRIVE_REQUEST.bytes.max)
    throw new DriveError("invalid", "maxBytes is at most 10 GiB");
  const actor = actorOf(p);
  const shareId = newId("shr");
  const token = `dfr_${randomText(40)}`;
  const [written] = await d.db.batch([
    d.db
      .prepare(
        "INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at, note, maker_role, max_files, max_bytes) SELECT ?, ?, 'folder', ?, 'link', '', 'upload', ?, ?, ?, ?, ?, ?, ?, ?, ? FROM folder WHERE id=? AND org_id=? AND space_kind=? AND space_ref=? AND trashed_at IS NULL",
      )
      .bind(
        shareId,
        folder.org_id,
        folder.id,
        await sha256Hex(token),
        exp,
        actor.type,
        actor.id,
        d.now(),
        note,
        p.role,
        maxFiles,
        maxBytes,
        folder.id,
        folder.org_id,
        folder.space_kind,
        folder.space_ref,
      ),
    auditStmt(
      d,
      folder.org_id,
      actor,
      "folder.shared",
      folder.id,
      { share: shareId, grantee: "link", role: "upload" },
      { when: "changes()=1", args: [] },
    ),
  ]);
  if (!written?.meta.changes) throw new DriveError("conflict", "The folder changed. Review the request again.");
  return { shareId, token, expiresAt: iso(exp) };
}

/** What a request's holder may know before uploading: the folder's name and the request's note, nothing else. */
export async function fileRequest(
  d: Drive,
  token: string,
): Promise<{ folderName: string; note: string | null; expiresAt: string; maxFileBytes?: number }> {
  const { request, folder } = await liveRequest(d, token);
  return {
    folderName: folder.name,
    note: request.note,
    expiresAt: iso(request.expires_at),
    ...(d.scanner?.maxFileBytes ? { maxFileBytes: uploadLimit(d) } : {}),
  };
}

/**
 * Begin an upload through a request: always a new file in the request's folder, attributed to the request.
 * File count, bytes and storage capacity are held together by openUpload.
 */
export async function startRequestUpload(
  d: Drive,
  token: string,
  input: { name: string; bytes: number; mediaType?: string | undefined },
): Promise<DriveUploadTicket> {
  const { request, folder } = await liveRequest(d, token);
  const name = DriveName.safeParse(input.name);
  if (!name.success) throw new DriveError("invalid", "A file needs a name without slashes");
  if (!Number.isSafeInteger(input.bytes) || input.bytes < 0) throw new DriveError("invalid", "bytes must be a whole number");
  checkSize(d, input.bytes);
  return openUpload(
    d,
    folder.org_id,
    { kind: folder.space_kind, ref: folder.space_ref, folderId: folder.id },
    newId("fil"),
    { name: name.data, bytes: input.bytes, mediaType: input.mediaType },
    { type: "link", id: request.id },
    `${d.publicUrl}/r/${token}/uploads`,
  );
}

/** An upload begun through this request, or this edit link (decision 24), while it is live. */
async function requestUploadFor(d: Drive, token: string, id: string, uploadToken: string): Promise<UploadRow> {
  const request = token.startsWith("dle_") ? (await liveEditLink(d, token)).share : (await liveRequest(d, token)).request;
  const u = await anyUpload(d, id, uploadToken);
  if (u.by_type !== "link" || u.by_id !== request.id || (u.status === "completed" && u.expires_at <= d.now()))
    throw new DriveError("not_found", "No such upload");
  return u;
}

export async function requestPutPart(
  d: Drive,
  token: string,
  id: string,
  uploadToken: string,
  n: number,
  bytes: Uint8Array,
): Promise<{ n: number; bytes: number }> {
  return storePart(d, await requestUploadFor(d, token, id, uploadToken), n, bytes);
}

/** Which parts arrived: never the file or version an upload made. */
export async function requestUploadStatus(
  d: Drive,
  token: string,
  id: string,
  uploadToken: string,
): Promise<{ status: string; parts: number; received: number[]; expiresAt: string }> {
  return statusOf(d, await requestUploadFor(d, token, id, uploadToken));
}

/**
 * Finish an upload through a request. The answer is what the holder sent and whether the scan refused it;
 * never the file it made, its id, its folder or anything beside it. A repeat answers the same.
 */
export async function completeRequestUpload(
  d: Drive,
  token: string,
  id: string,
  uploadToken: string,
): Promise<{ name: string; bytes: number; blocked: boolean; pending?: boolean }> {
  const u = await requestUploadFor(d, token, id, uploadToken);
  const waiting = { name: u.name, bytes: u.bytes, blocked: false, pending: true };
  if (u.status === "completing" && u.scan_wait) return waiting;
  if (u.status !== "completed") {
    try {
      await finishOpen(d, u);
    } catch (error) {
      if (error instanceof PendingScan) return waiting;
      throw error;
    }
  }
  const v = await d.db.prepare("SELECT scan FROM file_version WHERE id = ?").bind(u.version_id).first<{ scan: string }>();
  return { name: u.name, bytes: u.bytes, blocked: v?.scan === "blocked" };
}

export async function abortRequestUpload(d: Drive, token: string, id: string, uploadToken: string): Promise<void> {
  await abort(d, await requestUploadFor(d, token, id, uploadToken));
}

/** A link's file, if the link is live. An edit link reads its file too (decision 24). */
export async function readLink(d: Drive, token: string, range?: { offset: number; length: number }) {
  if (token.startsWith("dle_")) {
    const { file } = await liveEditLink(d, token);
    if (file.scan !== "clean") throw new DriveError("not_found", "This link has expired");
    return contentOf(d, file, { range });
  }
  const file = await liveViewFile(d, token);
  return contentOf(d, file, { range });
}

/** Both the signed-out reader and existing direct links may only see this
 * grant's current, scanned version. Never expose a parent or a revision list. */
export async function liveViewFile(d: Drive, token: string) {
  const unavailable = () => new DriveError("not_found", "This link has expired");
  if (!/^dlk_[A-Za-z0-9]{32,64}$/.test(token)) throw unavailable();
  const file = await d.db.prepare(
    `SELECT f.*, s.expires_at AS link_expiry, v.object_key AS linked_object
       FROM share s JOIN file f ON f.id=s.target_id AND f.org_id=s.org_id
       JOIN file_version v ON v.id=f.version_id AND v.file_id=f.id
       JOIN org_usage o ON o.org_id=f.org_id
      WHERE s.link_hash=? AND s.role='viewer' AND s.grantee_kind='link' AND s.target_kind='file'
        AND s.expires_at>? AND o.deleting=0 AND f.trashed_at IS NULL AND f.scan='clean' AND v.scan='clean'
        AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=f.id)
        AND NOT ${archivedSql("f")}`,
  ).bind(await sha256Hex(token), d.now()).first<FileRow & { link_expiry: number; linked_object: string }>();
  if (!file) throw unavailable();
  await enforce(d, forRecipient(null), file.org_id, file.id, ["download", "external"]);
  return file;
}
