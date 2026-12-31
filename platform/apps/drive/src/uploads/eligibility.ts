import { DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { fileNode, fileRow, folderNode, folderRow, levelOn, type Node } from "../access/authority.js";
import { CONTRIBUTE } from "../access/roles.js";
import { appMayFinish } from "../access/selections.js";
import type { Drive } from "../core/context.js";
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
