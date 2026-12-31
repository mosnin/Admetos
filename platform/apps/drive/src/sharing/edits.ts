import type { DriveEditLink, DriveUploadTicket } from "@admetos/contracts";
import { outboundTraceparent } from "@admetos/sdk/trace";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { auditStmt, iso } from "../core/journal.js";
import { checkContentLock } from "../items/locks.js";
import { liveEditLink } from "./link-policy.js";
import { abortRequestUploads } from "./revocation.js";
import { checkSize, ensureOrg, uploadLimit } from "../storage/capacity.js";
import { openUpload } from "../uploads/reservations.js";

export async function editLinksOn(d: Drive, orgId: string): Promise<boolean> {
  const r = await d.db.prepare("SELECT edit_links FROM org_usage WHERE org_id = ?").bind(orgId).first<{ edit_links: number }>();
  return r?.edit_links === 1;
}

/** Turn edit links on or off. Off ends every edit link at once, and the uploads still open through them. */
export async function setEditLinks(d: Drive, p: Principal, on: boolean): Promise<void> {
  if (p.kind !== "person" || (p.role !== "owner" && p.role !== "admin"))
    throw new DriveError("forbidden", "Only an owner or admin turns edit links on");
  await ensureOrg(d, p.orgId, p.personal);
  const actor = actorOf(p);
  const flip = [
    d.db.prepare("UPDATE org_usage SET edit_links = ? WHERE org_id = ?").bind(on ? 1 : 0, p.orgId),
    auditStmt(d, p.orgId, actor, "edit_links.set", p.orgId, { on: on ? 1 : 0 }),
  ];
  if (on) {
    await d.db.batch(flip);
    return;
  }
  // Off flips the setting and ends every edit link in one transaction, read and all: a link made a moment
  // earlier is ended with the rest, and one made after finds the setting off (`share` checks it in its insert).
  const links = "FROM share WHERE org_id = ? AND grantee_kind = 'link' AND role = 'editor'";
  const out = await d.db.batch([
    ...flip,
    d.db
      .prepare(
        `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
         SELECT 'aud_' || lower(hex(randomblob(12))), ?, org_id, ?, ?, 'file.unshared', target_id, json_object('share', id, 'reason', 'edit_links_off'), ? ${links}`,
      )
      .bind(d.now(), actor.type, actor.id, outboundTraceparent() ?? null, p.orgId),
    d.db.prepare(`SELECT id ${links}`).bind(p.orgId),
    d.db.prepare(`DELETE ${links}`).bind(p.orgId),
  ]);
  await abortRequestUploads(
    d,
    ((out[3]?.results ?? []) as { id: string }[]).map((s) => s.id),
  );
}

/** All an edit link's holder learns before replacing the file. */
export async function editLink(d: Drive, token: string): Promise<DriveEditLink> {
  const { share, file } = await liveEditLink(d, token);
  return {
    name: file.name,
    bytes: file.bytes,
    mediaType: file.media_type,
    expiresAt: iso(share.expires_at),
    ...(d.scanner?.maxFileBytes ? { maxFileBytes: uploadLimit(d) } : {}),
  };
}

/**
 * A new version of the link's file, uploaded by whoever holds the link. It replaces the file only: it never
 * shares, moves, renames, trashes or deletes, and it counts against the workspace's quota like any upload.
 */
export async function startEditUpload(
  d: Drive,
  token: string,
  input: { bytes: number; mediaType?: string | undefined },
): Promise<DriveUploadTicket> {
  const { share, file } = await liveEditLink(d, token);
  if (!Number.isSafeInteger(input.bytes) || input.bytes < 0) throw new DriveError("invalid", "bytes must be a whole number");
  checkSize(d, input.bytes);
  await checkContentLock(d, file.id);
  return openUpload(
    d,
    file.org_id,
    { kind: file.space_kind, ref: file.space_ref, folderId: file.folder_id },
    file.id,
    { name: file.name, bytes: input.bytes, mediaType: input.mediaType, replaceFileId: file.id },
    { type: "link", id: share.id },
    `${d.publicUrl}/r/${token}/uploads`,
    share.maker_role,
  );
}
