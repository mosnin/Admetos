import { DRIVE_EVENT_TYPES, DriveName, driveUrn } from "@admetos/contracts";
import { fileFor, folderFor } from "../access/authority.js";
import { checkRelocation } from "../access/delivery.js";
import { placeFor } from "../access/destinations.js";
import { sameBoundary } from "../access/policy.js";
import { ARRANGE } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { auditStmt, evActor, eventStmt } from "../core/journal.js";
import { spaceOf, type FileRow, type FolderRow } from "../core/rows.js";
import { reviewedWhen, type MoveSeal } from "../move-review.js";
import { indexSaved } from "../storage/previews.js";

export async function renameFile(d: Drive, p: Principal, id: string, name: string): Promise<void> {
  const n = DriveName.safeParse(name);
  if (!n.success) throw new DriveError("invalid", "A name without slashes");
  const { file } = await fileFor(d, p, id, ARRANGE);
  await d.db.batch([
    d.db.prepare("UPDATE file SET name = ?, updated_at = ?, revision = revision + 1 WHERE id = ?").bind(n.data, d.now(), file.id),
    auditStmt(d, file.org_id, actorOf(p), "file.renamed", file.id),
  ]);
  await indexSaved(d, file.id, file.version_id);
}

export async function moveFile(d: Drive, p: Principal, id: string, folderId: string | null): Promise<void> {
  await (await prepareFileMove(d, p, id, folderId)).commit();
}

function relocationSpace(row: FileRow | FolderRow, p: Principal) {
  if (row.space_kind === "workspace") return "workspace";
  if (row.space_kind === "team") return "team:" + row.space_ref;
  if (row.space_kind === "private" && p.kind === "person" && row.space_ref === p.userId) return "private";
  return null;
}

// Reuse the transaction guard so a changed path aborts the update,
// audit and notification together. No grantee data is persisted.
function moveGuard(d: Drive, seal: MoveSeal, check: string, values: unknown[]) {
  const path = reviewedWhen(seal, d.now());
  return d.db.prepare(`INSERT INTO files_upload_guard(valid) SELECT (${path.when}) AND EXISTS (${check})`).bind(...path.args, ...values);
}

export function prepareMove(d: Drive, p: Principal, id: string, folder: string | null) {
  return id.startsWith("fld_") ? prepareFolderMove(d, p, id, folder) : prepareFileMove(d, p, id, folder);
}

async function prepareFileMove(d: Drive, p: Principal, id: string, folderId: string | null) {
  const { file } = await fileFor(d, p, id, ARRANGE);
  if (folderId) {
    const { folder } = await folderFor(d, p, folderId, ARRANGE);
    // Moving never changes a file's space: that would change who sees it behind its owner's back.
    if (folder.org_id !== file.org_id || folder.space_kind !== file.space_kind || folder.space_ref !== file.space_ref)
      throw new DriveError("invalid", "A file moves within its own space");
    if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
  }
  await checkRelocation(d, file.org_id, id, folderId);
  if (!(await sameBoundary(d, file.folder_id, folderId))) throw new DriveError("invalid", "Use a copy to cross a limited folder boundary");
  const actor = actorOf(p);
  return {
    org: file.org_id,
    space: relocationSpace(file, p),
    name: file.name,
    parent: file.folder_id,
    version: file.version_id,
    revision: file.revision,
    trashed: file.trashed_at !== null,
    commit: async (review?: MoveSeal) => {
      const guard = review
        ? [
            moveGuard(
              d,
              review,
              "SELECT 1 FROM file WHERE id=? AND org_id=? AND space_kind=? AND space_ref=? AND folder_id IS ? AND revision=? AND version_id=? AND name=? AND trashed_at IS NULL",
              [id, file.org_id, file.space_kind, file.space_ref, file.folder_id, file.revision, file.version_id, file.name],
            ),
          ]
        : [];
      await d.db.batch([
        ...guard,
        d.db
          .prepare("UPDATE file SET folder_id = ?, updated_at = ?, revision = revision + 1 WHERE id = ?")
          .bind(folderId, d.now(), file.id),
        eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileMoved, driveUrn("file", file.id), {
          org: file.org_id,
          fileId: file.id,
          space: file.space_kind,
          by: evActor(actor),
          folderId,
        }),
        auditStmt(d, file.org_id, actor, "file.moved", file.id, { folder: folderId, ...(review ? { reviewed: 1 } : {}) }),
      ]);
      return file.revision + 1;
    },
  };
}

export async function renameFolder(d: Drive, p: Principal, id: string, name: string): Promise<void> {
  const n = DriveName.safeParse(name.trim());
  if (!n.success) throw new DriveError("invalid", "Choose a valid folder name");
  const { folder } = await folderFor(d, p, id, ARRANGE);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "Restore this folder first");
  await d.db.batch([
    d.db.prepare("UPDATE folder SET name = ?, updated_at = ? WHERE id = ?").bind(n.data, d.now(), id),
    auditStmt(d, folder.org_id, actorOf(p), "folder.renamed", id),
  ]);
}

/** A move preserves the space. D1 checks cycles and total subtree depth at
 * mutation time, including concurrent moves and descendants in the trash. */
export async function moveFolder(d: Drive, p: Principal, id: string, parent: string | null): Promise<void> {
  const move = await prepareFolderMove(d, p, id, parent);
  if (move) await move.commit();
}

async function prepareFolderMove(d: Drive, p: Principal, id: string, parent: string | null) {
  const { folder } = await folderFor(d, p, id, ARRANGE);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "Restore this folder first");
  if (folder.parent_id === parent) return;
  await checkRelocation(d, folder.org_id, id, parent);
  const space = spaceOf(folder.space_kind, folder.space_ref);
  const into = await placeFor(d, p, space, parent);
  if (folder.limited_id === id || !(await sameBoundary(d, folder.parent_id, parent)))
    throw new DriveError("invalid", "Move only within the same limited folder");
  if (p.orgId !== folder.org_id || into.kind !== folder.space_kind || into.ref !== folder.space_ref || id === parent)
    throw new DriveError("invalid", "Move a folder within its own space");
  return {
    org: folder.org_id,
    space: relocationSpace(folder, p),
    name: folder.name,
    parent: folder.parent_id,
    version: null,
    revision: folder.updated_at ?? null,
    trashed: false,
    commit: async (review?: MoveSeal) => {
      const guard = review
        ? [
            moveGuard(
              d,
              review,
              "SELECT 1 FROM folder WHERE id=? AND org_id=? AND space_kind=? AND space_ref=? AND parent_id IS ? AND updated_at IS ? AND name=? AND limited_id IS ? AND trashed_at IS NULL",
              [
                id,
                folder.org_id,
                folder.space_kind,
                folder.space_ref,
                folder.parent_id,
                folder.updated_at ?? null,
                folder.name,
                folder.limited_id,
              ],
            ),
          ]
        : [];
      // Folders predate file revisions. Advance the instant even when the
      // previous move used this same clock tick.
      const at = Math.max(d.now(), (folder.updated_at ?? 0) + 1);
      try {
        await d.db.batch([
          ...guard,
          d.db.prepare("UPDATE folder SET parent_id = ?, updated_at = ? WHERE id = ?").bind(parent, at, id),
          auditStmt(d, folder.org_id, actorOf(p), "folder.moved", id, { folder: parent, ...(review ? { reviewed: 1 } : {}) }),
        ]);
      } catch (err) {
        if (String(err).includes("invalid_folder_move"))
          throw new DriveError("invalid", "This move would create a loop or exceed the folder depth limit");
        throw err;
      }
      return at;
    },
  };
}
