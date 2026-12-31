import { DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { fileNode, fileRow, folderNode, folderRow, levelOn, type Node } from "../access/authority.js";
import { CONTRIBUTE, NONE, permits } from "../access/roles.js";
import { appMayFinish } from "../access/selections.js";
import { DriveError, type Drive } from "../core/context.js";
import type { Principal } from "../core/identity.js";
import { currentActor } from "../current.js";
import { stillInvited } from "../guest.js";
import { uploadStands } from "../sharing/link-policy.js";
import { sniff } from "../sniff.js";
import { unhex } from "../util.js";
import type { UploadRow } from "./record.js";

/** Resolve the current destination and actor before taking the claim and
 * again after inspection. The original upload ticket cannot preserve access.
 * Requests, app selections and guest invitations use their own live grant. */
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
  const p = await uploader(d, u);
  if (!p) return false;
  return permits(await destinationLevel(d, p, u), CONTRIBUTE);
}

async function uploader(d: Drive, u: UploadRow): Promise<Principal | null> {
  if (u.by_type === "link" || u.guest_invite || u.app_grant) return null;
  let p: Principal;
  if (u.by_type === "user") {
    if (await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(u.org_id, u.by_id).first()) return null;
    p = { kind: "person", orgId: u.org_id, userId: u.by_id, role: u.by_role ?? "member", personal: false, scopes: [DRIVE_WRITE_SCOPE] };
  } else if (u.by_type === "agent") p = { kind: "agent", orgId: u.org_id, agentId: u.by_id, scopes: [DRIVE_WRITE_SCOPE] };
  else p = { kind: "app", orgId: u.org_id, appId: u.by_id, personal: false };
  return currentActor(d, p);
}

async function destinationLevel(d: Drive, p: Principal, u: UploadRow) {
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
  return node ? levelOn(d, p, node) : NONE;
}

/** A completed ticket proves a past write. Resolve today's authority on
 * the actual file before returning even the IDs from the receipt. The
 * original folder can remain shared after the file leaves it. */
export async function completedReceipt(d: Drive, u: UploadRow) {
  const missing = () => new DriveError("not_found", "File unavailable");
  if (u.status !== "completed" || u.by_type === "link" || u.expires_at <= d.now()) throw missing();
  const scoped = !!(u.guest_invite || u.app_grant);
  const actor = scoped ? null : await uploader(d, u);
  if (scoped) {
    if (!(await mayFinish(d, u))) throw missing();
  } else if (!actor) throw missing();
  const file = await fileRow(d, u.file_id);
  if (
    !file ||
    file.org_id !== u.org_id ||
    file.trashed_at !== null ||
    file.space_kind !== u.space_kind ||
    file.space_ref !== u.space_ref ||
    file.folder_id !== u.folder_id ||
    (scoped && file.version_id !== u.version_id)
  )
    throw missing();
  if (actor && !permits(await levelOn(d, actor, fileNode(file)), CONTRIBUTE)) throw missing();
  if (u.expires_at <= d.now()) throw missing();
  // A member may confirm the submitted ID after another save. Keep the
  // newer metadata out of both callers, including status-only lookups.
  return file.version_id === u.version_id ? { state: "current" as const, file } : { state: "superseded" as const };
}
