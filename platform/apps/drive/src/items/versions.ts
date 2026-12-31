import { DRIVE_EVENT_TYPES, DRIVE_MAX_VERSIONS, driveUrn, type VersionAction } from "@admetos/contracts";
import { fileFor } from "../access/authority.js";
import { enforce, forRecipient } from "../access/delivery.js";
import { CONTRIBUTE, LIBRARIAN, REMOVE } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { auditStmt, evActor, eventStmt } from "../core/journal.js";
import { checkContentLock, lockConflict } from "./locks.js";
import { peakStmt } from "../storage/capacity.js";
import { indexSaved } from "../storage/previews.js";
import { releaseObjects } from "../storage/release.js";
import { newId } from "../util.js";

/**
 * Forget the versions matched by `mine` (one version, or one file) inside the batch that deletes them, with
 * every object key read from their rows in that same transaction, never from a read made before it, so a
 * version that moved to other bytes a moment ago is forgotten where it now points. In order: the keys they
 * read (for the clean-up after commit); the bytes of every key they count that nothing else reads, out of the
 * count; and, for a key another version still reads, the oldest of those now carries its bytes. One version
 * per key counts its bytes, so summing the counted rows counts each key once.
 */
// Check the pin and current version *inside* every statement of the D1
// transaction, including accounting. A simultaneous pin wins if committed first.
export const preserved = () => new DriveError("preserved", "An active preservation hold prevents permanent deletion");

export function holdConflict(err: unknown): never {
  if (String(err).includes("files_preserved")) throw preserved();
  throw err;
}

const releasable = (now: number) => `EXISTS (SELECT 1 FROM file_version r JOIN file f ON f.id=r.file_id
  WHERE r.id=?1 AND NOT EXISTS(SELECT 1 FROM files_hold_item WHERE file_id=r.file_id) AND r.retained_at IS NULL AND COALESCE(r.undo_until,0)<=${now} AND f.version_id<>r.id AND f.trashed_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM files_app_grant g WHERE g.file_id=r.file_id AND g.version_id=r.id AND g.revoked_at IS NULL AND g.expires_at>${now}))`;

export function forgetStmts(
  d: Drive,
  orgId: string,
  mine: { col: "id"; value: string; eligible: string } | { col: "file_id"; value: string },
): D1PreparedStatement[] {
  const c = mine.col;
  const guard = mine.col === "id" ? " AND " + mine.eligible : "";
  return [
    d.db.prepare(`SELECT DISTINCT object_key FROM file_version WHERE ${c} = ?1${guard}`).bind(mine.value),
    // Capture opening usage on a day whose first operation is a purge.
    peakStmt(d, orgId),
    d.db
      .prepare(
        `UPDATE org_usage SET used_bytes = max(0, used_bytes - (SELECT COALESCE(SUM(v.bytes), 0) FROM file_version v WHERE v.${c} = ?1 AND v.counted = 1${guard}
           AND NOT EXISTS (SELECT 1 FROM file_version o WHERE o.object_key = v.object_key AND o.${c} <> ?1))) WHERE org_id = ?2`,
      )
      .bind(mine.value, orgId),
    d.db
      .prepare(
        `UPDATE file_version SET counted = 1 WHERE id IN (SELECT (SELECT o.id FROM file_version o WHERE o.object_key = v.object_key AND o.${c} <> ?1 ORDER BY o.created_at, o.id LIMIT 1)
           FROM file_version v WHERE v.${c} = ?1 AND v.counted = 1${guard})`,
      )
      .bind(mine.value),
  ];
}

/** The keys the first statement of `forgetStmts` read, from a batch's results. */
export const forgottenKeys = (out: D1Result[]): string[] =>
  ((out[0]?.results as { object_key: string }[] | undefined) ?? []).map((r) => r.object_key);

/** Each author class gets its own rolling history. Retained versions
 * survive outside that window and still count towards physical storage. */
export async function pruneVersions(d: Drive, fileId: string, byLink = false, limit = -1): Promise<void> {
  const { results } = await d.db
    .prepare(
      `SELECT id,org_id FROM (SELECT id,org_id,retained_at,undo_until FROM file_version WHERE file_id = ? AND NOT EXISTS(SELECT 1 FROM files_hold_item WHERE file_id=file_version.file_id) AND created_by_type ${byLink ? "=" : "<>"} 'link' ORDER BY version DESC LIMIT -1 OFFSET ?) WHERE retained_at IS NULL AND COALESCE(undo_until,0)<=? LIMIT ?`,
    )
    .bind(fileId, DRIVE_MAX_VERSIONS, d.now(), limit)
    .all<{ id: string; org_id: string }>();
  for (const v of results) await dropVersion(d, v);
}

async function dropVersion(d: Drive, v: { id: string; org_id: string }, audit?: D1PreparedStatement) {
  // Hold one cutoff across object discovery, quota accounting and deletion.
  const eligible = releasable(Math.trunc(d.now()));
  const out = await d.db.batch([
    ...forgetStmts(d, v.org_id, { col: "id", value: v.id, eligible }),
    d.db.prepare("DELETE FROM file_version WHERE id = ?1 AND " + eligible).bind(v.id),
    ...(audit ? [audit] : []),
  ]);
  await releaseObjects(d, forgottenKeys(out));
  return !!out[4]?.meta.changes;
}

export async function versionAction(d: Drive, p: Principal, id: string, version: string, action: VersionAction, app?: string) {
  if (p.kind !== "person") throw new DriveError("forbidden", "Only people manage history");
  const { file, level } = await fileFor(d, p, id, CONTRIBUTE);
  if (file.org_id !== p.orgId || file.trashed_at !== null || file.scan !== "clean") throw new DriveError("not_found", "No such file");
  if (app && (!/^[a-z][a-z0-9-]{1,39}$/.test(app) || action !== "keep")) throw new DriveError("invalid", "Invalid recipient");
  if (app) await enforce(d, forRecipient(p), file.org_id, id, ["apps"]);
  const record = await d.db
    .prepare("SELECT retained_at,retained_by,created_by_type FROM file_version WHERE org_id=? AND file_id=? AND id=? AND scan='clean'")
    .bind(file.org_id, id, version)
    .first<{ retained_at: number | null; retained_by: string | null; created_by_type: string }>();
  if (!record) throw new DriveError("not_found", "This version is no longer available");
  const manager = level >= LIBRARIAN || (file.created_by_type === "user" && file.created_by === p.userId);
  const audit = auditStmt(
    d,
    file.org_id,
    actorOf(p),
    "version." + action,
    id,
    { version, app: app ?? null },
    { when: "changes()=1", args: [] },
  );
  if (action === "delete") {
    if (!manager || level < REMOVE)
      throw new DriveError("forbidden", "Only the file creator or manager with removal rights may remove history");
    if (await d.db.prepare("SELECT 1 FROM files_hold_item WHERE file_id=?").bind(id).first()) throw preserved();
    if (file.version_id === version || record.retained_at !== null || !(await dropVersion(d, { id: version, org_id: file.org_id }, audit)))
      throw new DriveError("conflict", "Current and retained versions cannot be deleted");
    return;
  }
  if (action !== "release" && action !== "keep") throw new DriveError("invalid", "Unknown version action");
  if (action === "release" && !manager && record.retained_by !== p.userId)
    throw new DriveError("forbidden", "Only the person who retained it or a manager can release it");
  if (
    action === "release" &&
    (await d.db
      .prepare("SELECT 1 FROM files_app_grant WHERE file_id=? AND version_id=? AND revoked_at IS NULL AND expires_at>?")
      .bind(id, version, d.now())
      .first())
  )
    throw new DriveError("conflict", "End app access to this version before releasing it");
  const keep = action === "keep";
  const [changed] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE file_version SET retained_at=${keep ? "COALESCE(retained_at,?)" : "?"},retained_by=${keep ? "COALESCE(retained_by,?)" : "?"},retained_for=${keep ? "COALESCE(retained_for,?)" : "?"}
      ,retain_until=NULL ${keep ? "" : ",retain_reason=NULL"}
      WHERE id=? AND file_id=? AND scan='clean' AND EXISTS(SELECT 1 FROM file WHERE id=? AND trashed_at IS NULL AND scan='clean'${app ? " AND version_id=?" : ""})
      ${
        keep
          ? ""
          : `AND retained_at IS NOT NULL AND retained_by=?
       AND NOT EXISTS(SELECT 1 FROM files_app_grant g WHERE g.file_id=file_version.file_id AND g.version_id=file_version.id AND g.revoked_at IS NULL AND g.expires_at>?)
       AND NOT EXISTS(SELECT 1 FROM files_record WHERE version_id=file_version.id AND kind='signature' AND state='completed')
       AND NOT EXISTS(SELECT 1 FROM files_approval a
       WHERE a.version_id=file_version.id AND (a.state='approved' OR (a.state='pending' AND a.due_at>?)))`
      }`,
      )
      .bind(
        keep ? d.now() : null,
        keep ? p.userId : null,
        app ?? null,
        version,
        id,
        id,
        ...(app ? [version] : []),
        ...(keep ? [] : [record.retained_by, d.now(), d.now()]),
      ),
    audit,
  ]);
  if (!changed?.meta.changes) throw new DriveError("conflict", "The version changed");
  if (!keep) await pruneVersions(d, id, record.created_by_type === "link");
}

/** Make an earlier version current again, as a new version pointing at the same bytes: nothing is copied, nothing lost. */
export async function restoreVersion(
  d: Drive,
  p: Principal,
  id: string,
  versionId: string,
  recovery?: { plan: string; expected: string; revision: number; until: number },
): Promise<{ version: number; previousVersion: string }> {
  const { file } = await fileFor(d, p, id, CONTRIBUTE);
  if (
    recovery &&
    (file.version_id !== recovery.expected || file.revision !== recovery.revision || file.trashed_at !== null || file.scan !== "clean")
  )
    throw new DriveError("conflict", "This file changed since the preview");
  await checkContentLock(d, file.id);
  const v = await d.db
    .prepare("SELECT * FROM file_version WHERE file_id = ? AND id = ?")
    .bind(file.id, versionId)
    .first<{ object_key: string; bytes: number; sha256: string; media_type: string; scan: "clean" | "pending" | "blocked" }>();
  if (!v || v.scan === "blocked") throw new DriveError("not_found", "No such version");
  const actor = actorOf(p);
  const newVersion = newId("ver");
  const now = d.now();
  // The new version copies its object from the old version's row inside the transaction: if that version was
  // pruned a moment ago, nothing is written and nothing ever reads an object that may be gone.
  await d.db
    .batch([
      d.db
        .prepare(
          `INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at)
         SELECT ?, f.id, f.org_id, f.version + 1, v.object_key, v.bytes, 0, v.sha256, v.media_type, v.scan, ?, ?, ?
          FROM file f JOIN file_version v ON v.id = ? AND v.file_id = f.id WHERE f.id = ? AND f.version_id=? AND f.revision=?
          ${
            recovery
              ? `AND v.scan='clean' AND f.trashed_at IS NULL AND EXISTS(SELECT 1 FROM files_rewind WHERE id=? AND expires_at>? AND started_at IS NOT NULL AND applied_at IS NULL)
            AND NOT EXISTS(SELECT 1 FROM files_rewind_item WHERE plan_id=? AND file_id=f.id)
            AND NOT EXISTS(SELECT 1 FROM files_approval WHERE file_id=f.id AND state='pending' AND due_at>?)`
              : ""
          }`,
        )
        .bind(
          newVersion,
          actor.type,
          actor.id,
          now,
          versionId,
          file.id,
          file.version_id,
          file.revision,
          ...(recovery ? [recovery.plan, now, recovery.plan, now] : []),
        ),
      d.db
        .prepare(
          "UPDATE file SET version = version + 1, version_id = ?, media_type = ?, bytes = ?, sha256 = ?, scan = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM file_version WHERE id = ?)",
        )
        .bind(newVersion, v.media_type, v.bytes, v.sha256, v.scan, now, file.id, newVersion),
      eventStmt(
        d,
        file.org_id,
        DRIVE_EVENT_TYPES.fileVersioned,
        driveUrn("file", file.id),
        { org: file.org_id, fileId: file.id, space: file.space_kind, by: evActor(actor), versionId: newVersion, version: file.version + 1 },
        newVersion,
      ),
      auditStmt(d, file.org_id, actor, "file.version_restored", file.id, { from: versionId, version: newVersion }, newVersion),
      ...(recovery
        ? [
            d.db
              .prepare(
                "UPDATE file_version SET undo_until=max(COALESCE(undo_until,0),?) WHERE id=? AND EXISTS(SELECT 1 FROM file_version WHERE id=?)",
              )
              .bind(recovery.until, file.version_id, newVersion),
            d.db
              .prepare("UPDATE file_version SET change_note=?,note_by=?,note_revision=1 WHERE id=?")
              .bind("Recovered an earlier version", actor.id, newVersion),
            d.db
              .prepare(
                `INSERT INTO files_rewind_item(plan_id,file_id,prior_id,new_id,revision)
       SELECT ?,id,?,version_id,revision FROM file WHERE id=? AND version_id=?`,
              )
              .bind(recovery.plan, file.version_id, file.id, newVersion),
          ]
        : []),
    ])
    .catch(lockConflict);
  if (!(await d.db.prepare("SELECT 1 AS x FROM file_version WHERE id = ?").bind(newVersion).first()))
    throw new DriveError("not_found", "No such version");
  if (v.scan === "clean") await indexSaved(d, file.id, newVersion);
  await pruneVersions(d, file.id);
  return { version: file.version + 1, previousVersion: file.version_id };
}
