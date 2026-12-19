import { iso } from "./ids.js";
import { pruneLog } from "./log.js";

/**
 * What the cron prunes every minute (specs/candor.md, "Retention"; SOC 2 C1):
 * - member sessions, guest codes and guest sessions at expiry, and guest
 *   sessions an hour after they ended;
 * - the bus's dedupe rows 7 days after receipt, and per-minute read counts
 *   after two days;
 * - per workspace, disclosure log entries, NDA acceptances and disclosure
 *   records older than its retention (365 days at least, `retention_days`
 *   when longer). The tables' own triggers refuse to delete anything newer,
 *   whatever this code asks.
 * Watermarked copies go when their grant ends (`sweepGrants`), not here.
 */
export const RECEIVED_RETENTION_MS = 7 * 24 * 3600 * 1000;
export const ENDED_SESSION_MS = 3600 * 1000;
export const HITS_RETENTION_MS = 2 * 24 * 3600 * 1000;
export const MIN_RETENTION_DAYS = 365;

export async function pruneExpired(db: D1Database, now: number): Promise<number> {
  const at = iso(now);
  const out = await db.batch([
    db.prepare("DELETE FROM member_sessions WHERE expires_at <= ?").bind(at),
    db.prepare("DELETE FROM otp_codes WHERE expires_at <= ?").bind(at),
    db.prepare("DELETE FROM viewer_sessions WHERE expires_at <= ? OR (ended_at IS NOT NULL AND ended_at <= ?)").bind(at, iso(now - ENDED_SESSION_MS)),
    db.prepare("DELETE FROM received_events WHERE received_at < ?").bind(iso(now - RECEIVED_RETENTION_MS)),
    db.prepare("DELETE FROM grant_hits WHERE minute < ?").bind(iso(now - HITS_RETENTION_MS).slice(0, 16)),
  ]);
  return out.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
}

/** Records past each workspace's retention: log entries (never the head), NDA acceptances, disclosure records. */
export async function pruneRetained(db: D1Database, now: number, limit = 100): Promise<{ log: number; ndas: number; disclosures: number }> {
  const oldest = iso(now - MIN_RETENTION_DAYS * 86_400_000);
  const { results } = await db
    .prepare(
      `SELECT o.org_id, coalesce(s.retention_days, ?) AS days FROM (
         SELECT org_id FROM disclosure_log WHERE at < ? UNION SELECT org_id FROM nda_acceptances WHERE at < ? UNION SELECT org_id FROM disclosures WHERE last_at < ?
       ) o LEFT JOIN org_settings s ON s.org_id = o.org_id LIMIT ?`,
    )
    .bind(MIN_RETENTION_DAYS, oldest, oldest, oldest, limit)
    .all<{ org_id: string; days: number }>();
  const out = { log: 0, ndas: 0, disclosures: 0 };
  for (const o of results) {
    const days = Math.max(MIN_RETENTION_DAYS, o.days);
    const cutoff = iso(now - days * 86_400_000);
    out.log += await pruneLog(db, o.org_id, days, now);
    out.ndas += (await db.prepare("DELETE FROM nda_acceptances WHERE org_id = ? AND at < ?").bind(o.org_id, cutoff).run()).meta.changes ?? 0;
    out.disclosures += (await db.prepare("DELETE FROM disclosures WHERE org_id = ? AND last_at < ? AND reported_at IS NOT NULL").bind(o.org_id, cutoff).run()).meta.changes ?? 0;
  }
  return out;
}
