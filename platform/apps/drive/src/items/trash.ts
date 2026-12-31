import { DRIVE_EVENT_TYPES, driveUrn } from "@admetos/contracts";
import { fileFor, fileNode, folderFor, folderRow, levelOn } from "../access/authority.js";
import { isLimited } from "../access/policy.js";
import { KEEPER, REMOVE, VIEWER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Actor, type Principal } from "../core/identity.js";
import { auditStmt, evActor, eventStmt } from "../core/journal.js";
import type { FileRow } from "../core/rows.js";
import { lockConflict } from "./locks.js";
import { forgetStmts, forgottenKeys, preserved } from "./retention.js";
import { afterTrash, endEditLinksStmts } from "../sharing/revocation.js";
import { releaseCommittedObjects, removeCommittedSearch } from "../storage/release.js";

/** Trash a file, or a folder with everything in it. Reversible for 30 days. */
export async function trash(d: Drive, p: Principal, id: string): Promise<void> {
  const actor = actorOf(p);
  const now = d.now();
  if (id.startsWith("fld_")) {
    const { folder } = await folderFor(d, p, id, KEEPER);
    if (folder.trashed_at !== null) return;
    const sub = `WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT f.id FROM folder f JOIN t ON f.parent_id = t.id) `;
    await d.db
      .batch([
        d.db
          .prepare(
            `${sub}UPDATE folder SET trashed_at = ?, trashed_via = ? WHERE id IN (SELECT id FROM t) AND id <> ? AND trashed_at IS NULL`,
          )
          .bind(folder.id, now, folder.id, folder.id),
        d.db
          .prepare(
            `${sub}UPDATE file SET trashed_at = ?, trashed_via = ?, revision = revision + 1 WHERE folder_id IN (SELECT id FROM t) AND trashed_at IS NULL`,
          )
          .bind(folder.id, now, folder.id),
        d.db.prepare("UPDATE folder SET trashed_at = ? WHERE id = ?").bind(now, folder.id),
        auditStmt(d, folder.org_id, actor, "folder.trashed", folder.id),
        ...endEditLinksStmts(d, folder.org_id, actor, { sql: "SELECT id FROM file WHERE trashed_via = ?", args: [folder.id] }),
      ])
      .catch(lockConflict);
    await afterTrash(d, folder.org_id, actor);
    return;
  }
  const { file } = await fileFor(d, p, id, KEEPER);
  if (file.trashed_at !== null) return;
  await d.db
    .batch([
      d.db
        .prepare("UPDATE file SET trashed_at = ?, trashed_via = NULL, revision = revision + 1 WHERE id = ? AND trashed_at IS NULL")
        .bind(now, file.id),
      eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileTrashed, driveUrn("file", file.id), {
        org: file.org_id,
        fileId: file.id,
        space: file.space_kind,
        by: evActor(actor),
      }),
      auditStmt(d, file.org_id, actor, "file.trashed", file.id),
      ...endEditLinksStmts(d, file.org_id, actor, { sql: "SELECT ?", args: [file.id] }),
    ])
    .catch(lockConflict);
  await afterTrash(d, file.org_id, actor);
}

export async function restore(d: Drive, p: Principal, id: string): Promise<void> {
  const actor = actorOf(p);
  if (id.startsWith("fld_")) {
    const { folder } = await folderFor(d, p, id, REMOVE);
    if (folder.trashed_at === null) return;
    if (folder.limited_id && folder.parent_id && (await folderRow(d, folder.parent_id))?.trashed_at !== null)
      throw new DriveError("conflict", "Restore the limited parent folder first");
    await d.db.batch([
      d.db
        .prepare("UPDATE folder SET parent_id = NULL WHERE id = ? AND parent_id IN (SELECT id FROM folder WHERE trashed_at IS NOT NULL)")
        .bind(folder.id),
      d.db.prepare("UPDATE folder SET trashed_at = NULL, trashed_via = NULL WHERE id = ? OR trashed_via = ?").bind(folder.id, folder.id),
      d.db.prepare("UPDATE file SET trashed_at = NULL, trashed_via = NULL, revision = revision + 1 WHERE trashed_via = ?").bind(folder.id),
      auditStmt(d, folder.org_id, actor, "folder.restored", folder.id),
    ]);
    return;
  }
  const { file } = await fileFor(d, p, id, REMOVE);
  if (file.trashed_at === null) return;
  // A file trashed with its folder comes back to the root of its space if the folder stays in the trash.
  const parentTrashed = file.folder_id ? (await folderRow(d, file.folder_id))?.trashed_at !== null : false;
  if (parentTrashed && (await isLimited(d, id))) throw new DriveError("conflict", "Restore the limited parent folder first");
  await d.db.batch([
    d.db
      .prepare("UPDATE file SET trashed_at = NULL, trashed_via = NULL, folder_id = ?, revision = revision + 1 WHERE id = ?")
      .bind(parentTrashed ? null : file.folder_id, file.id),
    eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileRestored, driveUrn("file", file.id), {
      org: file.org_id,
      fileId: file.id,
      space: file.space_kind,
      by: evActor(actor),
    }),
    auditStmt(d, file.org_id, actor, "file.restored", file.id),
  ]);
}

/**
 * Delete forever, from the trash only, by a person (or the app in its own space). Agents never purge.
 * `lastCopy`: no other live file the caller can see in the workspace holds the same bytes, so these bytes are
 * gone for them. Asked only about files the caller reaches, so it says nothing about a space they cannot see.
 */
export async function purge(d: Drive, p: Principal, id: string): Promise<{ lastCopy: boolean }> {
  if (p.kind === "agent") throw new DriveError("forbidden", "Only people empty the trash");
  const { file } = await fileFor(d, p, id, KEEPER);
  if (file.trashed_at === null) throw new DriveError("conflict", "Move it to the trash first");
  const lastCopy = !(await sameBytesVisible(d, p, file));
  await purgeFile(d, file, actorOf(p), "purged");
  return { lastCopy };
}

/** Whether a live file other than `file` that `p` can see holds its bytes. At most 50 candidates are checked; past them it answers no, which warns. */
export async function sameBytesVisible(d: Drive, p: Principal, file: FileRow): Promise<boolean> {
  const { results } = await d.db
    .prepare("SELECT * FROM file WHERE org_id = ? AND sha256 = ? AND trashed_at IS NULL AND id <> ? AND scan <> 'blocked' LIMIT 50")
    .bind(file.org_id, file.sha256, file.id)
    .all<FileRow>();
  for (const f of results) if ((await levelOn(d, p, fileNode(f))) >= VIEWER) return true;
  return false;
}

export async function purgeFile(
  d: Drive,
  file: FileRow,
  actor: Actor,
  reason: "purged" | "trash_expired" | "organization_deleted",
): Promise<void> {
  // An object another file's version still reads (same bytes, stored once) stays, and that version now carries
  // its bytes. Decided in the same transaction as the delete, from the rows as they stand then.
  const out = await d.db
    .batch([
      d.db.prepare("INSERT INTO file_purge_guard(id,revision,trashed_at) VALUES (?,?,?)").bind(file.id, file.revision, file.trashed_at),
      ...(file.scan === "blocked" && file.trashed_at === null
        ? [d.db.prepare("UPDATE file SET trashed_at=? WHERE id=? AND scan='blocked'").bind(d.now(), file.id)]
        : []),
      ...forgetStmts(d, file.org_id, { col: "file_id", value: file.id }),
      d.db.prepare("DELETE FROM share WHERE target_kind = 'file' AND target_id = ?").bind(file.id),
      d.db.prepare("DELETE FROM file_version WHERE file_id = ?").bind(file.id),
      d.db.prepare("DELETE FROM file WHERE id = ?").bind(file.id),
      eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileDeleted, driveUrn("file", file.id), {
        org: file.org_id,
        fileId: file.id,
        space: file.space_kind,
        by: evActor(actor),
        reason,
      }),
      auditStmt(d, file.org_id, actor, "file.deleted", file.id, { reason, space: file.space_kind, ref: file.space_ref }),
    ])
    .catch((err) => {
      if (String(err).includes("files_preserved")) throw preserved();
      if (String(err).includes("file_changed_before_purge")) throw new DriveError("conflict", "The item changed before deletion");
      throw err;
    });
  await releaseCommittedObjects(d, forgottenKeys(out.slice(file.scan === "blocked" && file.trashed_at === null ? 2 : 1)));
  await removeCommittedSearch(d, file.org_id, [file.id]);
}
