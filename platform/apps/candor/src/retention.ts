import { iso } from "./ids.js";

/**
 * What the cron prunes every minute (specs/candor.md, "Retention"): member
 * sessions, guest codes and guest sessions at expiry, and the bus's dedupe
 * rows 7 days after receipt. The disclosure log, NDA acceptances and record
 * versions are append-only and never pruned here; the rule for the log's
 * 365-day floor lands with the portal in M4.
 */
export const RECEIVED_RETENTION_MS = 7 * 24 * 3600 * 1000;

export async function pruneExpired(db: D1Database, now: number): Promise<number> {
  const at = iso(now);
  const out = await db.batch([
    db.prepare("DELETE FROM member_sessions WHERE expires_at <= ?").bind(at),
    db.prepare("DELETE FROM otp_codes WHERE expires_at <= ?").bind(at),
    db.prepare("DELETE FROM viewer_sessions WHERE expires_at <= ?").bind(at),
    db.prepare("DELETE FROM received_events WHERE received_at < ?").bind(iso(now - RECEIVED_RETENTION_MS)),
  ]);
  return out.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
}
