import { DRIVE_DEFAULT_QUOTA, DRIVE_FREE_BYTES, DRIVE_MICROS_PER_GIB_MONTH, type DriveUsage } from "@admetos/contracts";
import { budgetAlerts } from "../budgets.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { auditStmt } from "../core/journal.js";
import { ensureOrg, uploadLimit, utcDay } from "./capacity.js";

export async function usage(d: Drive, p: Principal): Promise<DriveUsage> {
  await ensureOrg(d, p.orgId, p.kind !== "agent" && p.personal);
  const alerts = p.kind === "person" && !p.guest && p.role !== "member" ? `(${budgetAlerts})` : "0";
  const team = p.kind === "person" && !p.guest && !p.personal;
  const capacity = !team
    ? "0"
    : p.role === "member"
      ? `(SELECT count(*) FROM files_capacity_request WHERE org_id=?1 AND user_id=?3 AND seen=0
      AND state IN ('approved','declined','changed') AND expires>?4-2592000000)`
      : `(SELECT count(*) FROM files_capacity_request WHERE org_id=?1 AND user_id<>?3 AND state='pending' AND expires>?4)`;
  const u = (await d.db
    .prepare(
      `SELECT used_bytes, reserved_bytes, quota_bytes, writes_held, edit_links,
     (SELECT peak_bytes FROM storage_day WHERE org_id=?1 AND day=?2) peak_today,
     ${alerts} alerts, ${capacity} requests FROM org_usage WHERE org_id=?1`,
    )
    .bind(p.orgId, utcDay(d.now()), ...(team ? [p.userId, d.now()] : []))
    .first<{
      requests: number;
      alerts: number;
      peak_today: number | null;
      used_bytes: number;
      reserved_bytes: number;
      quota_bytes: number;
      writes_held: number;
      edit_links: number;
    }>())!;
  // How many edit links turning them off would end: every one still in the table, as `setEditLinks` deletes them.
  const n = await d.db
    .prepare("SELECT count(*) AS n FROM share WHERE org_id = ? AND grantee_kind = 'link' AND role = 'editor' AND expires_at > ?")
    .bind(p.orgId, d.now())
    .first<{ n: number }>();
  const scope = d.storageLocation;
  return {
    ...(scope ? { storageLocation: { ...scope, current: scope.validThrough >= new Date(d.now()).toISOString().slice(0, 10) } } : {}),
    ...(u.alerts ? { budgetAlerts: u.alerts } : {}),
    ...(u.requests ? { storageRequests: u.requests } : {}),
    ...(d.renderer ? { renderer: true } : {}),
    ...(d.ocr ? { ocr: true } : {}),
    bytes: u.used_bytes,
    ...(u.peak_today !== null || u.used_bytes ? { peakToday: Math.max(u.peak_today ?? 0, u.used_bytes) } : {}),
    reservedBytes: u.reserved_bytes,
    quota: u.quota_bytes,
    freeBytes: DRIVE_FREE_BYTES,
    maxFileBytes: uploadLimit(d),
    writesHeld: u.writes_held === 1,
    microsPerGiBMonth: DRIVE_MICROS_PER_GIB_MONTH,
    editLinks: u.edit_links === 1,
    editLinkCount: n?.n ?? 0,
  };
}

/** Count shared objects once, in the live category that will retain them longest.
 * Only managers may see this workspace-wide aggregate. No object id, file name,
 * private owner or individual file size leaves the store. */
export async function storageBreakdown(d: Drive, p: Principal) {
  if (p.kind !== "person" || (p.role !== "owner" && p.role !== "admin"))
    throw new DriveError("forbidden", "Only an owner or admin can review storage");
  const totals = await d.db
    .prepare(
      `
    WITH objects AS (
      SELECT v.object_key, MAX(v.bytes) AS bytes,
        MAX(CASE WHEN f.trashed_at IS NOT NULL THEN 0 WHEN f.version_id = v.id THEN 2 ELSE 1 END) AS category
      FROM file f JOIN file_version v ON v.file_id = f.id
      WHERE f.org_id = ?
      GROUP BY v.object_key
    )
    SELECT COALESCE(SUM(bytes) FILTER (WHERE category = 2), 0) AS current,
           COALESCE(SUM(bytes) FILTER (WHERE category = 1), 0) AS history,
           COALESCE(SUM(bytes) FILTER (WHERE category = 0), 0) AS trash
    FROM objects
  `,
    )
    .bind(p.orgId)
    .first<{ current: number; history: number; trash: number }>();
  if (!totals) throw new DriveError("unavailable", "Could not read storage");
  return { ...totals, maxQuota: p.personal ? DRIVE_DEFAULT_QUOTA.personal : DRIVE_DEFAULT_QUOTA.team };
}

/** An owner lowers (or, within the default, raises) the quota. Never below what is stored. */
export async function setQuota(d: Drive, p: Principal, bytes: number, expected?: number): Promise<void> {
  if (p.kind !== "person" || (p.role !== "owner" && p.role !== "admin"))
    throw new DriveError("forbidden", "Only an owner or admin sets the quota");
  const ceiling = p.personal ? DRIVE_DEFAULT_QUOTA.personal : DRIVE_DEFAULT_QUOTA.team;
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > ceiling) throw new DriveError("invalid", "Out of range");
  await ensureOrg(d, p.orgId, p.personal);
  if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 0))
    throw new DriveError("invalid", "Check the existing limit");
  const [r] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE org_usage SET quota_bytes=?1 WHERE org_id=?2 AND used_bytes+reserved_bytes<=?1 AND deleting=0
       AND (?3 IS NULL OR quota_bytes=?3) AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?2 AND user_id=?4)`,
      )
      .bind(bytes, p.orgId, expected ?? null, p.userId),
    auditStmt(d, p.orgId, actorOf(p), "quota.set", p.orgId, { bytes }, { when: "changes()=1", args: [] }),
  ]);
  if (!r?.meta.changes) throw new DriveError("conflict", "The current limit or usage changed. Review storage again.");
}
