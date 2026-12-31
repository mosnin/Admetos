import type { HoldCase, HoldRights, HoldGrant } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { canRead, canWrite, type Person } from "./core/identity.js";
export const denied = () => new DriveError("forbidden", "A verified workspace manager with explicit case access is required");
export const missing = () => new DriveError("not_found", "Case unavailable");
export const changed = () => new DriveError("conflict", "Refresh the case and review the current files");
export const iso = (n: number) => new Date(n).toISOString();
export const hour = 3600000;
export const day = hour * 24;
export type Hold = {
  id: string;
  org_id: string;
  reference: string;
  owner: string;
  created: number;
  until_ts: number;
  revision: number;
  files: number;
  closed_at: number | null;
  requested_by: string | null;
  requested_at: number | null;
};
type Grant = { hold_id: string; user_id: string; by_id: string; can_review: number; can_export: number; can_audit: number; until_ts: number };
export async function enabled(d: Drive, p: Person) {
  if (
    p.guest ||
    p.personal ||
    p.role === "member" ||
    !p.filesSession ||
    !/^[A-Za-z0-9_-]{43}$/.test(p.filesSession) ||
    !canRead(p) ||
    !canWrite(p)
  )
    throw denied();
  if (!d.preservationOrgs?.includes(p.orgId)) return false;
  const hidden = await d.db
    .prepare(
      `SELECT 1 WHERE EXISTS(SELECT 1 FROM org_usage WHERE org_id=?1 AND deleting=1)
  OR EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?2)`,
    )
    .bind(p.orgId, p.userId)
    .first();
  if (hidden) throw denied();
  return true;
}
const rights = (g?: Grant): HoldRights => ({ review: !!g?.can_review, download: !!g?.can_export, audit: !!g?.can_audit });
export async function views(d: Drive, p: Person, rows: Hold[]): Promise<HoldCase[]> {
  if (!rows.length) return [];
  const grants = await d.db
    .prepare(
      `SELECT * FROM files_hold_grant WHERE org_id=?1 AND (?2 OR user_id=?3) AND until_ts>?4
 AND hold_id IN (SELECT value FROM json_each(?5)) ORDER BY user_id`,
    )
    .bind(p.orgId, +(p.role === "owner"), p.userId, d.now(), JSON.stringify(rows.map((o) => o.id)))
    .all<Grant>();
  return rows.map((r) => {
    const list = grants.results.filter((a) => a.hold_id === r.id);
    const can = rights(list.find((g) => g.user_id === p.userId));
    if (p.role === "owner") can.audit = true;
    const grant = (g: Grant): HoldGrant => ({ user: g.user_id, by: g.by_id, expires: iso(g.until_ts), permissions: rights(g) });
    return {
      id: r.id,
      reference: r.reference,
      owner: r.owner,
      files: r.files,
      created: iso(r.created),
      until: iso(r.until_ts),
      revision: r.revision,
      ...(r.closed_at ? { closed: iso(r.closed_at) } : {}),
      ...(r.requested_by && r.requested_at && r.requested_at + day > d.now()
        ? { request: { by: r.requested_by, expires: iso(r.requested_at + day) } }
        : {}),
      grants: list.map(grant),
      can,
    };
  });
}
export async function lookup(d: Drive, p: Person, id: string, permission?: "review" | "download" | "audit"): Promise<Hold> {
  const now = d.now();
  const h = await d.db
    .prepare(
      `SELECT h.* FROM files_hold h JOIN org_usage u ON u.org_id=h.org_id AND u.deleting=0
 WHERE h.org_id=?1 AND h.id=?2 AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?3)`,
    )
    .bind(p.orgId, id, p.userId)
    .first<Hold>();
  if (!h || ((h.closed_at !== null || h.until_ts <= now) && permission !== "audit")) throw missing();
  if (permission && !(permission === "audit" && p.role === "owner")) {
    const granted = await d.db
      .prepare(`SELECT * FROM files_hold_grant WHERE hold_id=? AND org_id=? AND user_id=? AND until_ts>?`)
      .bind(id, p.orgId, p.userId, now)
      .first<Grant>();
    if (!granted || !rights(granted)[permission]) throw missing();
  }
  return h;
}
