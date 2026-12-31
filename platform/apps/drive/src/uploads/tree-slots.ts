import type { DropApproval } from "@admetos/contracts";
import { DriveError, type Drive } from "../core/context.js";

export const conflict = () => new DriveError("conflict", "Check the original folder, access and progress again");

/** D1 guard and position claim are committed with the folder or upload
 * itself. Racing starts cannot both charge the account or publish an item. */
export function treeSlotWrites(d: Drive, drop: DropApproval | undefined, kind: "folder" | "file", ref: string, name: string) {
  if (!drop?.tree) return [];
  const { id, revision, slot } = drop.tree;
  return [
    d.db
      .prepare(
        `INSERT INTO files_upload_guard(valid) SELECT EXISTS(
     SELECT 1 FROM files_tree_batch WHERE id=? AND revision=? AND expires>? AND nonce=? AND expires=?
     AND ?<${kind === "folder" ? "folders" : "files"}
     AND (?=0 OR name=?)
   )`,
      )
      .bind(id, revision, d.now(), drop.nonce, drop.expires, slot, kind === "folder" && slot === 0 ? 1 : 0, name),
    d.db.prepare("INSERT INTO files_tree_slot(batch,kind,slot,ref) VALUES (?,?,?,?)").bind(id, kind, slot, ref),
  ];
}

export function isTreeConflict(err: unknown) {
  return /upload_target_unavailable|UNIQUE constraint failed: files_tree_slot\./.test(String(err));
}

/** Only reuse the exact folder created for that slot. A rename, move or
 * deletion must not redirect later files into a same-name directory. */
export async function existingTreeFolder(d: Drive, drop: DropApproval, org: string, parent: string | null, name: string) {
  const { id, revision, slot } = drop.tree!;
  const row = await d.db
    .prepare(
      `SELECT f.id FROM files_tree_slot s
 LEFT JOIN files_tree_batch b ON b.id=s.batch AND b.org_id=? AND b.revision=? AND b.expires>? AND b.nonce=?
 LEFT JOIN folder f ON f.id=s.ref AND f.org_id=b.org_id AND f.drop_batch=b.id AND f.parent_id IS ?
 AND f.name=? AND f.trashed_at IS NULL AND f.created_by_type='user' AND f.created_by=b.user_id
 WHERE s.batch=? AND s.kind='folder' AND s.slot=?`,
    )
    .bind(org, revision, d.now(), drop.nonce, parent, name, id, slot)
    .first<{ id: string | null }>();
  if (row && !row.id) throw conflict();
  return row?.id;
}
