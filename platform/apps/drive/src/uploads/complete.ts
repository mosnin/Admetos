import { DRIVE_APP, DRIVE_EVENT_TYPES, DRIVE_WRITE_SCOPE, driveUrn, type DriveFile } from "@admetos/contracts";
import { fileNode, fileRow, folderNode, folderRow, levelOn, type Node } from "../access/authority.js";
import { CONTRIBUTE } from "../access/roles.js";
import { appMayFinish } from "../access/selections.js";
import { DriveError, type Drive } from "../core/context.js";
import type { Actor, Principal } from "../core/identity.js";
import { auditStmt, evActor, eventStmt } from "../core/journal.js";
import { fileView } from "../core/rows.js";
import { currentActor } from "../current.js";
import { guardEarlierDestination, publishDrop } from "../drop.js";
import { stillInvited } from "../guest.js";
import { lockConflict } from "../items/locks.js";
import { pruneVersions } from "../items/versions.js";
import { publishProduct } from "../products.js";
import { builtinScanner } from "../scan.js";
import { uploadStands } from "../sharing/link-policy.js";
import { sniff } from "../sniff.js";
import { publishExcerpts } from "../source-access.js";
import { peakStmt } from "../storage/capacity.js";
import { indexSaved } from "../storage/previews.js";
import { releaseObjects } from "../storage/release.js";
import { readText } from "../storage/text.js";
import { publishSync } from "../sync.js";
import { abort } from "./abort.js";
import { publishCopy } from "./copy-proof.js";
import { sha256Bytes, unhex, uploadFor } from "./parts.js";
import { heldCheck, PendingScan, waitingForCheck, type UploadRow } from "./record.js";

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
  const { results: parts } = await d.db
    .prepare("SELECT n, etag, bytes, sha256 FROM upload_part WHERE upload_id = ? AND writing IS NULL ORDER BY n")
    .bind(u.id)
    .all<{ n: number; etag: string; bytes: number; sha256: string }>();
  if (parts.length !== u.parts || parts.reduce((s, x) => s + x.bytes, 0) !== u.bytes)
    throw new DriveError("invalid", `Send all ${u.parts} parts first`);
  // Access is asked again as it is now, before the claim: an upload whose uploader may no longer write there
  // is ended, its space given back and its bytes deleted.
  if (!(await mayFinish(d, u))) {
    await abort(d, u);
    throw u.by_type === "link"
      ? new DriveError("not_found", "No such upload")
      : new DriveError("forbidden", "You may no longer add this file there");
  }
  const won = await d.db
    .prepare("UPDATE upload SET status = 'completing', completing_at = ? WHERE id = ? AND status = 'open' AND parts_revision = ?")
    .bind(d.now(), u.id, u.parts_revision)
    .run();
  if (!won.meta.changes) throw new DriveError("conflict", "This upload is being completed");
  return finish(d, u, parts, blocked, via);
}

/**
 * Whether the upload may land now: its uploader, as Drive knows them now, still reaches its target at editor
 * or better through `levelOn` (the file a replacement versions, else the folder or the space's top it goes
 * into). A person is held to the role Accounts last handed over and reaches nothing once they left; an upload
 * through a file request has no principal and lands while its request stands. Asked when an upload is
 * completed and when the cron finishes one a crash left.
 */
export async function mayFinish(d: Drive, u: UploadRow): Promise<boolean> {
  if (u.app_grant)
    return (
      !!u.replace_file_id &&
      u.by_type === "app" &&
      appMayFinish(
        d,
        u.app_grant,
        u.org_id,
        u.by_id,
        u.replace_file_id,
        u.head_hex === null ? undefined : sniff(unhex(u.head_hex), u.declared_type),
      )
    );
  if (u.guest_invite) return !!u.replace_file_id && stillInvited(d, u.guest_invite, u.by_id, u.replace_file_id, u.org_id);
  if (u.by_type === "link") return uploadStands(d, u);
  let p: Principal;
  if (u.by_type === "user") {
    if (await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(u.org_id, u.by_id).first()) return false;
    p = { kind: "person", orgId: u.org_id, userId: u.by_id, role: u.by_role ?? "member", personal: false, scopes: [DRIVE_WRITE_SCOPE] };
  } else if (u.by_type === "agent") p = { kind: "agent", orgId: u.org_id, agentId: u.by_id, scopes: [DRIVE_WRITE_SCOPE] };
  else p = { kind: "app", orgId: u.org_id, appId: u.by_id, personal: false };
  const current = await currentActor(d, p);
  if (!current) return false;
  p = current;
  let node: Node | null;
  if (u.replace_file_id) {
    const file = await fileRow(d, u.replace_file_id);
    node = file ? fileNode(file) : null;
  } else if (u.folder_id) {
    const folder = await folderRow(d, u.folder_id);
    node = folder ? folderNode(folder) : null;
  } else
    node = {
      kind: "folder",
      id: `root:${u.space_kind}:${u.space_ref}`,
      org_id: u.org_id,
      space_kind: u.space_kind,
      space_ref: u.space_ref,
      parent: null,
    };
  return node !== null && (await levelOn(d, p, node)) >= CONTRIBUTE;
}

export async function finish(
  d: Drive,
  u: UploadRow,
  parts: { n: number; etag: string; sha256: string }[],
  blocked: "reject" | "retain",
  via: "api" | "web" | "recovery" = "api",
): Promise<DriveFile> {
  if (u.parts > 1 && !u.scan_wait)
    await d.blobs
      .completeMultipart(
        u.object_key,
        u.store_upload_id!,
        parts.map((p) => ({ n: p.n, etag: p.etag })),
      )
      .catch((err: unknown) => {
        // Completed already by an earlier attempt that lost its answer: the object is there.
        if (!(err instanceof Error && /missing|no such/i.test(err.message))) throw err;
      });
  // One part: its own digest. Several: the digest of the part digests, the way an R2 multipart ETag is formed.
  const digests = parts.map((p) => p.sha256).join("");
  const sha256 = parts.length === 1 ? digests : await sha256Bytes(unhex(digests));
  const head = unhex(u.head_hex ?? "");
  const mediaType = sniff(head, u.declared_type);
  // An inspector can check the encrypted envelope only. Keep it out of
  // public intake and never silently downgrade an explicit encrypted job.
  if (
    (u.declared_type === "application/x-age" && mediaType !== "application/x-age") ||
    (mediaType === "application/x-age" &&
      (u.by_type !== "user" ||
        u.guest_invite ||
        u.product_review ||
        !(await d.db.prepare("SELECT 1 FROM files_accept_encrypted WHERE org_id=?").bind(u.org_id).first())))
  ) {
    await abort(d, u, "completing");
    throw new DriveError("forbidden", "Check encrypted uploads under Devices and transfers");
  }
  const text = await readText(d, u.object_key, mediaType, u.bytes);
  const external = u.by_type === "link" || !!u.guest_invite || !!u.app_grant || !!u.product_review || !!u.account_copy;
  const required = u.requires_engine === 1 || !!d.scanner?.managed || !!d.requireScanner;
  let verdict: "clean" | "blocked";
  try {
    if (required && !d.scanner?.managed) throw new Error("Scanner required");
    const open = async () => {
      const o = await d.blobs.get(u.object_key);
      if (!o || o.size !== u.bytes) throw new Error("Uploaded bytes unavailable");
      return o.body;
    };
    verdict = await (d.scanner ?? builtinScanner).scan({
      head,
      mediaType,
      bytes: u.bytes,
      text,
      ...(external || d.scanner ? { open } : {}),
    });
    if (verdict !== "blocked" && verdict !== "clean") throw new Error("Unknown verdict");
  } catch {
    const web = required && !external && u.web_resume === 1 && !!u.start_key && u.by_type === "user" && !u.replace_file_id;
    if (web || (external && !u.replace_file_id && !u.product_review && !u.account_copy)) {
      await d.db.batch([
        d.db
          .prepare(
            `UPDATE upload SET scan_wait=1, scan_attempts=scan_attempts+1, requires_engine=?,completing_at=?,parts_revision=parts_revision+?
          WHERE id=? AND status='completing'`,
          )
          .bind(required ? 1 : 0, d.now(), web ? 1 : 0, u.id),
        auditStmt(d, u.org_id, { type: "system", id: DRIVE_APP }, "upload.held", u.folder_id ?? u.file_id, {
          attempt: u.scan_attempts + 1,
        }),
      ]);
      if (web) throw new PendingScan("inspection_held", "Review the safety check in Storage");
      throw new PendingScan("unavailable", "The submission is awaiting inspection");
    }
    await abort(d, u, "completing");
    throw new DriveError("unavailable", "File inspection could not be completed");
  }
  // A grant or upload-only link can expire while a managed scanner streams.
  if (!(await mayFinish(d, u))) {
    await abort(d, u, "completing");
    throw new DriveError("forbidden", "Access changed while the upload was being checked");
  }
  const excerpt = text === null || verdict !== "clean" ? null : text.slice(0, 500);
  const by: Actor = { type: u.by_type, id: u.by_id };
  const now = d.now();
  const replacing = u.replace_file_id !== null;
  // A rejected version must never hide a clean original. Browser and SDK
  // uploads have no quarantine UI: release their space immediately. Requests
  // retain their original, content-free receipt and moderation contract.
  if (verdict === "blocked" && (blocked === "reject" || replacing || !!u.product_review || !!u.account_copy)) {
    await abort(d, u, "completing");
    await d.db.batch([
      auditStmt(d, u.org_id, by, "upload.blocked", u.file_id, { version: u.version_id, space: u.space_kind, ref: u.space_ref }),
      eventStmt(d, u.org_id, DRIVE_EVENT_TYPES.fileBlocked, driveUrn("file", u.file_id), {
        org: u.org_id,
        fileId: u.file_id,
        space: u.space_kind,
        by: evActor(by),
        versionId: u.version_id,
      }),
    ]);
    throw new DriveError("blocked", "The file was blocked by the scan");
  }
  const key = u.object_key;
  const stmts: D1PreparedStatement[] = [d.db.prepare("INSERT INTO file_upload_guard(id) VALUES (?)").bind(u.id)];
  if (u.account_copy) {
    try {
      stmts.push(...(await publishCopy(d, u, sha256)));
    } catch (e) {
      await abort(d, u, "completing");
      throw e;
    }
  }
  if (u.drop_review) {
    try {
      stmts.push(...(await publishDrop(d, u)));
    } catch (e) {
      await abort(d, u, "completing");
      throw e;
    }
  } else if (
    (via !== "api" || u.web_resume === 1) &&
    u.by_type === "user" &&
    u.folder_id &&
    !replacing &&
    !u.product_review &&
    !u.account_copy &&
    !u.sync_review &&
    !u.excerpt_refs
  ) {
    // A stranded completion may come from an earlier Web tab. That client
    // had no web_resume flag, so recovery must apply the same protection.
    stmts.push(guardEarlierDestination(d, u.id));
  }
  if (u.excerpt_refs) {
    try {
      stmts.push(...(await publishExcerpts(d, u)));
    } catch (e) {
      await abort(d, u, "completing");
      throw e;
    }
  }
  if (u.sync_review) {
    try {
      stmts.push(...(await publishSync(d, u, sha256)));
    } catch (e) {
      await abort(d, u, "completing");
      throw e;
    }
  }
  if (u.product_review) {
    try {
      stmts.push(...(await publishProduct(d, { ...u, product_review: u.product_review }, sha256, mediaType)));
    } catch (e) {
      await abort(d, u, "completing");
      throw e;
    }
  }
  if (replacing) {
    stmts.push(
      d.db
        .prepare(
          "INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at) SELECT ?, id, org_id, version + 1, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM file WHERE id = ?",
        )
        .bind(u.version_id, key, u.bytes, 1, sha256, mediaType, verdict, by.type, by.id, now, u.file_id),
      d.db
        .prepare(
          "UPDATE file SET version = version + 1, version_id = ?, media_type = ?, bytes = ?, sha256 = ?, scan = ?, excerpt = ?, thumbnail = 0, updated_at = ?, revision = revision + 1 WHERE id = ?",
        )
        .bind(u.version_id, mediaType, u.bytes, sha256, verdict, excerpt, now, u.file_id),
    );
  } else {
    stmts.push(
      d.db
        .prepare(
          "INSERT INTO file (id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, excerpt, created_by_type, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          u.file_id,
          u.org_id,
          u.space_kind,
          u.space_ref,
          u.folder_id,
          u.name,
          u.version_id,
          mediaType,
          u.bytes,
          sha256,
          verdict,
          excerpt,
          by.type,
          by.id,
          now,
          now,
        ),
      d.db
        .prepare(
          "INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(u.version_id, u.file_id, u.org_id, key, u.bytes, 1, sha256, mediaType, verdict, by.type, by.id, now),
    );
  }
  // Choose a live same-space backing object inside the publication
  // transaction. The final physical byte count is what reaches the meter.
  const reuse = verdict === "clean" ? stmts.length : -1;
  if (reuse >= 0)
    stmts.push(
      d.db
        .prepare(
          `WITH existing AS MATERIALIZED (
        SELECT v.object_key FROM file f JOIN file_version v ON (v.id=f.version_id OR (f.id=?8 AND v.file_id=f.id AND v.sha256=?4 AND v.bytes=?5))
        WHERE f.org_id=?1 AND f.space_kind=?2 AND f.space_ref=?3 AND f.sha256=?4 AND f.bytes=?5
         AND f.trashed_at IS NULL AND f.scan='clean' AND v.scan='clean' AND v.object_key<>?6
         AND EXISTS(SELECT 1 FROM file_version responsible WHERE responsible.object_key=v.object_key AND responsible.counted=1)
        LIMIT 1)
       UPDATE file_version SET object_key=(SELECT object_key FROM existing), counted=0
       WHERE id=?7 AND object_key=?6 AND EXISTS(SELECT 1 FROM existing)`,
        )
        .bind(u.org_id, u.space_kind, u.space_ref, sha256, u.bytes, key, u.version_id, u.file_id),
      d.db
        .prepare(
          `INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id)
       SELECT 'object',?1,?2 WHERE NOT EXISTS(SELECT 1 FROM file_version WHERE object_key=?1)`,
        )
        .bind(key, u.org_id),
      auditStmt(
        d,
        u.org_id,
        by,
        "file.deduplicated",
        u.file_id,
        { version: u.version_id },
        { when: "EXISTS(SELECT 1 FROM file_version WHERE id=? AND counted=0)", args: [u.version_id] },
      ),
    );
  // After deduplication, pin the original ordered part digests to the
  // retained bytes. Copies and later versions sharing them use one map.
  if (verdict === "clean" && parts.length > 1) {
    stmts.push(
      d.db
        .prepare(
          `INSERT INTO files_download_parts(org_id,object_key,digests)
      SELECT org_id,object_key,? FROM file_version WHERE id=? AND org_id=? AND scan='clean'
      ON CONFLICT(org_id,object_key) DO NOTHING`,
        )
        .bind(digests, u.version_id, u.org_id),
    );
  }
  stmts.push(
    d.db
      .prepare(
        `UPDATE org_usage SET reserved_bytes=max(0,reserved_bytes-?1),
      used_bytes=used_bytes+COALESCE((SELECT bytes FROM file_version WHERE id=?2 AND counted=1),0)
      WHERE org_id=?3`,
      )
      .bind(u.bytes, u.version_id, u.org_id),
    peakStmt(d, u.org_id),
    d.db
      .prepare("UPDATE file_version SET inspection=? WHERE id=?")
      .bind(d.scanner?.managed ? "managed" : external ? "basic-stream" : "basic", u.version_id),
    d.db.prepare("UPDATE upload SET status = 'completed',scan_wait=0 WHERE id = ?").bind(u.id),
    d.db.prepare("DELETE FROM upload_part WHERE upload_id = ?").bind(u.id),
    auditStmt(d, u.org_id, by, replacing ? "file.versioned" : "file.created", u.file_id, { version: u.version_id, scan: verdict }),
  );
  const subject = driveUrn("file", u.file_id);
  const base = { org: u.org_id, fileId: u.file_id, space: u.space_kind, by: evActor(by) };
  if (u.proposal_id)
    stmts.push(
      auditStmt(d, u.org_id, by, "suggestion.accepted", u.file_id, {
        version: u.version_id,
        source: u.base_version_id,
        proposal: u.proposal_id,
      }),
    );
  if (verdict === "blocked")
    stmts.push(eventStmt(d, u.org_id, DRIVE_EVENT_TYPES.fileBlocked, subject, { ...base, versionId: u.version_id }));
  else {
    const version = replacing ? ((await fileRow(d, u.file_id))?.version ?? 0) + 1 : 1;
    stmts.push(
      eventStmt(d, u.org_id, replacing ? DRIVE_EVENT_TYPES.fileVersioned : DRIVE_EVENT_TYPES.fileCreated, subject, {
        ...base,
        versionId: u.version_id,
        version,
      }),
    );
  }
  let shared = false;
  try {
    const published = await d.db.batch(stmts);
    shared = reuse >= 0 && !!published[reuse]?.meta.changes;
  } catch (err) {
    if (String(err).includes("files_encrypted_disabled")) {
      await abort(d, u, "completing");
      throw new DriveError("forbidden", "Encrypted uploads are disabled in this workspace");
    }
    if (String(err).includes("files_content_locked")) {
      await abort(d, u, "completing");
      lockConflict(err);
    }
    if (String(err).includes("upload_target_unavailable") || String(err).includes("files_product_changed")) {
      await abort(d, u, "completing");
      throw new DriveError("conflict", "The destination is no longer available");
    }
    if (!u.base_version_id || !String(err).includes("stale_file_version")) throw err;
    await abort(d, u, "completing");
    throw new DriveError("conflict", "This file changed while you were editing it");
  }
  if (shared) await releaseObjects(d, [key]).catch(() => undefined);
  if (verdict === "clean") await indexSaved(d, u.file_id, u.version_id);
  await pruneVersions(d, u.file_id, by.type === "link");
  return fileView((await fileRow(d, u.file_id))!);
}
