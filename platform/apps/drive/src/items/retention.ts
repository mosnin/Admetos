import { DRIVE_MAX_VERSIONS } from "@admetos/contracts";
import { DriveError, type Drive } from "../core/context.js";
import { fileDiagnostic, log } from "../diagnostics.js";
import { peakStmt } from "../storage/capacity.js";
import { releaseCommittedObjects } from "../storage/release.js";

export const preserved = () => new DriveError("preserved", "An active preservation hold prevents permanent deletion");

export function holdConflict(err: unknown): never {
  if (String(err).includes("files_preserved")) throw preserved();
  throw err;
}

/** Delete and account for a version only while it is still releasable.
 * The same cutoff applies to object selection, accounting and deletion. */
function releasable(at: number) {
  const now = Math.trunc(at);
  return `r.retained_at IS NULL AND COALESCE(r.undo_until,0)<=${now}
    AND f.version_id<>r.id AND f.trashed_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM files_hold_item WHERE file_id=r.file_id)
    AND NOT EXISTS(SELECT 1 FROM files_app_grant g WHERE g.file_id=r.file_id
      AND g.version_id=r.id AND g.revoked_at IS NULL AND g.expires_at>${now})`;
}

// A manual deletion after candidate selection can move an older version
// back into the rolling window. Count newer rows of the same author class
// inside the deleting transaction. A link can never evict a member version.
const outsideWindow = `EXISTS (
  SELECT 1 FROM file_version newer
  WHERE newer.file_id=r.file_id AND newer.version>r.version
    AND (newer.created_by_type='link')=(r.created_by_type='link')
  LIMIT 1 OFFSET ${DRIVE_MAX_VERSIONS - 1})`;

/** Transfer the counted flag to a surviving reference or release its bytes
 * once. Discover the keys in the very transaction that forgets their rows. */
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

type Deletion = { kind: "rolling" } | { kind: "manual"; audit: D1PreparedStatement };

export async function dropVersion(d: Drive, v: { id: string; org_id: string }, deletion: Deletion) {
  // Hold one cutoff across object discovery, quota accounting and deletion.
  const eligible = `EXISTS (SELECT 1 FROM file_version r JOIN file f ON f.id=r.file_id
    WHERE r.id=?1 AND ${releasable(d.now())}${deletion.kind === "rolling" ? " AND " + outsideWindow : ""})`;
  const out = await d.db.batch([
    ...forgetStmts(d, v.org_id, { col: "id", value: v.id, eligible }),
    d.db.prepare("DELETE FROM file_version WHERE id = ?1 AND " + eligible).bind(v.id),
    ...(deletion.kind === "manual" ? [deletion.audit] : []),
  ]);
  await releaseCommittedObjects(d, forgottenKeys(out));
  return !!out[4]?.meta.changes;
}

/** The hold-release queue already means "recheck this file's rolling
 * history". Use the same durable intent for saves, restores and unpins.
 * Files too young to have a removable version need no queue entry. */
export function requestPruning(d: Drive, fileId: string) {
  return d.db
    .prepare(
      `INSERT OR IGNORE INTO files_hold_prune(file_id)
    SELECT id FROM file WHERE id=? AND version>?`,
    )
    .bind(fileId, DRIVE_MAX_VERSIONS);
}

function candidates(link: boolean, now: number) {
  return `SELECT r.id,r.org_id FROM (
    SELECT id,file_id,org_id,retained_at,undo_until FROM file_version
    WHERE file_id=?1 AND created_by_type ${link ? "=" : "<>"} 'link'
    ORDER BY version DESC LIMIT -1 OFFSET ${DRIVE_MAX_VERSIONS}
  ) r JOIN file f ON f.id=r.file_id WHERE ${releasable(now)}`;
}

const page = 6;
export async function pruneVersions(d: Drive, fileId: string, link = false, limit = page) {
  const { results } = await d.db
    .prepare(candidates(link, d.now()) + " LIMIT ?2")
    .bind(fileId, limit)
    .all<{ id: string; org_id: string }>();
  for (const version of results) await dropVersion(d, version, { kind: "rolling" });
}

/** A concurrent save may have queued more work while a page was running.
 * Only retire the job when neither author class has an eligible version. */
async function settle(d: Drive, id: string) {
  const now = d.now();
  await d.db
    .prepare(
      `DELETE FROM files_hold_prune WHERE file_id=?1
    AND NOT EXISTS(${candidates(false, now)}) AND NOT EXISTS(${candidates(true, now)})`,
    )
    .bind(id)
    .run();
}

export async function pruneAfterCommit(d: Drive, fileId: string, link = false) {
  try {
    await pruneVersions(d, fileId, link);
    await settle(d, fileId);
  } catch (error) {
    log.warn("Files history cleanup delayed", fileDiagnostic(error));
  }
}

type Prune = (d: Drive, fileId: string, link?: boolean, limit?: number) => Promise<void>;

/** Reinsert the selected jobs at the tail before doing any work. A large
 * history or failing job cannot monopolize every subsequent sweep. */
export async function drainHistory(d: Drive, prune: Prune) {
  const { results } = await d.db
    .prepare(
      `WITH next AS MATERIALIZED (
    SELECT file_id FROM files_hold_prune ORDER BY rowid LIMIT 4
  ) INSERT OR REPLACE INTO files_hold_prune(file_id) SELECT file_id FROM next RETURNING file_id`,
    )
    .all<{ file_id: string }>();
  let failed = false;
  for (const { file_id } of results) {
    try {
      await prune(d, file_id, false, page);
      await prune(d, file_id, true, page);
      await settle(d, file_id);
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error("Files history cleanup delayed");
}
