import type { RecoveryCommand, VersionReview } from "@admetos/contracts";
import { visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { canRead, type Person } from "./core/identity.js";
import { currentGrant } from "./page-access.js";

type Request = Extract<RecoveryCommand, { op: "reviewVersions" }>;
type Candidate = {
  file_id: string;
  id: string;
  current_id: string;
  version: number;
  bytes: number;
  created_at: number;
  retained_at: number | null;
  undo_until: number | null;
  exclusive: number;
};
const pageSize = 40;

/** The storage total covers the entire workspace. This review covers only
 * readable history. Exclude inaccessible libraries before sorting and
 * paging. Recheck each file at response time and never return another
 * reference to a shared object, its key or its location. */
export async function reviewVersions(d: Drive, p: Person, request: Request): Promise<VersionReview> {
  if (p.guest || p.consent || !canRead(p)) throw new DriveError("forbidden", "Sign in to review storage");
  const now = d.now();
  const filter =
    request.filter === "all"
      ? ""
      : request.filter === "kept"
        ? "AND (v.retained_at IS NOT NULL OR v.undo_until>?3)"
        : "AND v.retained_at IS NULL AND (v.undo_until IS NULL OR v.undo_until<=?3)";
  const after = request.before ? "AND (v.bytes,v.id)<(?6,?7)" : "";
  const page = await d.db
    .prepare(
      `WITH RECURSIVE
    direct(id) AS (SELECT s.target_id FROM share s WHERE ${currentGrant}),
    inherited(id) AS (
      SELECT id FROM direct
      UNION SELECT h.id FROM folder h JOIN inherited i ON h.parent_id=i.id WHERE h.org_id=?1
    )
    SELECT v.file_id,v.id,v.version,v.created_at,v.bytes,v.retained_at,v.undo_until,f.version_id AS current_id,
      CASE WHEN NOT EXISTS(SELECT 1 FROM file_version r WHERE r.object_key=v.object_key AND r.id<>v.id) THEN v.bytes ELSE 0 END AS exclusive
    FROM file_version v CROSS JOIN file f
    WHERE v.org_id=?1 AND v.scan='clean' AND f.id=v.file_id AND f.org_id=?1 AND f.version_id<>v.id
      AND f.trashed_at IS NULL AND f.scan='clean'
      AND (?5='' OR instr(lower(f.name),lower(?5))>0)
      AND (f.space_kind='workspace'
        OR (f.space_kind='private' AND (f.space_ref=?2 OR (?4 AND f.space_ref IN (SELECT user_id FROM departed WHERE org_id=?1))))
        OR (f.space_kind='app' AND ?4)
        OR (f.space_kind='team' AND f.space_ref IN (SELECT team_id FROM team WHERE org_id=?1)
          AND (?4 OR f.space_ref IN (SELECT team_id FROM team_member WHERE org_id=?1 AND user_id=?2)))
        OR f.id IN (SELECT id FROM direct) OR f.folder_id IN (SELECT id FROM inherited))
      AND (?4 OR f.space_kind<>'team' OR f.space_ref NOT IN (SELECT team_id FROM team WHERE org_id=?1 AND deleted_at IS NOT NULL))
      ${filter} ${after}
    ORDER BY v.bytes DESC,v.id DESC LIMIT ${pageSize + 1}`,
    )
    .bind(
      p.orgId,
      p.userId,
      now,
      p.role === "member" ? 0 : 1,
      request.name ?? "",
      ...(request.before ? [request.before.bytes, request.before.version] : []),
    )
    .all<Candidate>();
  const rows = page.results.slice(0, pageSize);
  const allowed = await visiblePage(d, p, [...new Set(rows.map((r) => r.file_id))]);
  const items: VersionReview["items"] = [];
  for (const row of rows) {
    const item = allowed.get(row.file_id);
    if (!item?.file || item.file.versionId !== row.current_id) continue;
    items.push({
      id: item.file.id,
      name: item.file.name,
      version: row.id,
      number: row.version,
      current: item.file.version,
      at: new Date(row.created_at).toISOString(),
      bytes: row.bytes,
      ...(item.writable ? { exclusive: row.exclusive } : {}),
      kept: row.retained_at !== null,
      ...(row.undo_until && row.undo_until > now ? { undo: new Date(row.undo_until).toISOString() } : {}),
      readOnly: !item.writable,
    });
  }
  const last = items.at(-1);
  return { items, ...(last && page.results.length > pageSize ? { before: { bytes: last.bytes, version: last.version } } : {}) };
}
