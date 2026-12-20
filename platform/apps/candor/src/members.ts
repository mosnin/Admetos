import { membershipChangeApplies } from "@admetos/contracts";
import type { MemberRole, Principal } from "./auth.js";
import { iso } from "./ids.js";

/**
 * Candor's cache of who is in a workspace, and the rules that let a verified
 * token in. Accounts is the authority (ADR 0002); this cache only ever
 * narrows what a token says, never widens it:
 *
 * - a token signed by a retired key is refused (`retired_kids`);
 * - a token for a workspace that was deleted, or that removed Candor, is refused (`ended_orgs`); after a
 *   removal, the first token issued past the grace is a reinstall, which clears the removal;
 * - a revoked agent is refused (`revoked_agents`);
 * - an erased person is refused and never written again (ADR 0020 decisions 10 and 11);
 * - a removed person's token older than the removal is refused, and a token
 *   older than the newest membership change applied takes the cached role,
 *   not its own (`membershipChangeApplies`).
 */

/**
 * After Candor's installation is removed, tokens issued up to this long after
 * the removal are still refused: Accounts mints none for a removed app, so a
 * token inside this window is one from before the removal or a clock that
 * disagrees. A workspace that installs Candor again is let in after it.
 */
export const REINSTALL_GRACE_MS = 5 * 60_000;

/** A member's browser session lasts at most this long (the OIDC session's own end comes by back-channel logout). */
export const MEMBER_SESSION_MS = 12 * 3600_000;

interface MemberRow {
  role: MemberRole | null;
  membership_version: number | null;
  removed_at: string | null;
  erased_at: string | null;
}

export type Admission = { ok: true; principal: Principal } | { ok: false; reason: string };

/** Whether a verified token may act now, and with what role. Writes the member cache for a person who may. */
export async function admit(db: D1Database, p: Principal, now: number): Promise<Admission> {
  const [retired, ended, revoked, member] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT 1 AS hit FROM retired_kids WHERE kid = ?").bind(p.kid ?? ""),
    db.prepare("SELECT reason, ended_at FROM ended_orgs WHERE org_id = ?").bind(p.org),
    db.prepare("SELECT 1 AS hit FROM revoked_agents WHERE org_id = ? AND agent_id = ?").bind(p.org, p.kind === "agent" ? p.id : ""),
    db.prepare("SELECT role, membership_version, removed_at, erased_at FROM members WHERE org_id = ? AND account_sub = ?").bind(p.org, p.kind === "person" ? p.id : ""),
  ]);
  if (retired!.results.length) return { ok: false, reason: "signed by a retired key" };
  const end = ended!.results[0] as { reason: string; ended_at: string } | undefined;
  if (end) {
    if (end.reason === "organization_deleted") return { ok: false, reason: "the workspace was deleted" };
    if (p.issuedAt * 1000 <= Date.parse(end.ended_at) + REINSTALL_GRACE_MS) return { ok: false, reason: "Candor was removed from the workspace" };
    await reinstalled(db, p.org, end.ended_at);
  }
  if (p.kind === "agent" && revoked!.results.length) return { ok: false, reason: "the agent was revoked" };
  if (p.kind !== "person") return { ok: true, principal: p };

  const row = member!.results[0] as MemberRow | undefined;
  if (row?.erased_at) return { ok: false, reason: "the person was erased" };
  const mark = row?.membership_version ?? undefined;
  if (row?.removed_at) {
    // Back in only on a footing newer than the removal.
    const newer = p.membershipVersion !== undefined ? mark === undefined || p.membershipVersion > mark : mark === undefined && p.issuedAt * 1000 > Date.parse(row.removed_at);
    if (!newer) return { ok: false, reason: "the person was removed from the workspace" };
  } else if (row && !membershipChangeApplies(mark, p.membershipVersion)) {
    // The token predates a change Candor already applied: the cached role stands.
    return { ok: true, principal: { ...p, role: row.role } };
  }
  // Written only when the footing differs, so reading with an unchanged token changes nothing.
  await db
    .prepare(
      `INSERT INTO members (org_id, account_sub, role, membership_version, teams_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (org_id, account_sub) DO UPDATE SET role = excluded.role, membership_version = coalesce(excluded.membership_version, members.membership_version),
         teams_json = excluded.teams_json, removed_at = NULL, updated_at = excluded.updated_at
       WHERE members.erased_at IS NULL
         AND (members.role IS NOT excluded.role OR members.teams_json IS NOT excluded.teams_json OR members.removed_at IS NOT NULL
           OR members.membership_version IS NOT coalesce(excluded.membership_version, members.membership_version))`,
    )
    .bind(p.org, p.id, p.role, p.membershipVersion ?? null, JSON.stringify([...(p.teams ?? [])].sort()), iso(now))
    .run();
  return { ok: true, principal: p };
}

/**
 * The first token Accounts minted after a removal's grace is a new installation: the removal no longer applies to
 * anything. Its end is cleared, so the portal serves the workspace's slug again, and the old installation's
 * subscription rows go, so the cron subscribes the workspace afresh (the bus dropped them with the installation).
 * The trust page stays withdrawn until an owner or admin publishes it again. Only the end that was read is cleared:
 * a deletion, or a newer removal, recorded meanwhile stands.
 */
async function reinstalled(db: D1Database, org: string, endedAt: string): Promise<void> {
  const guard = "EXISTS (SELECT 1 FROM ended_orgs WHERE org_id = ? AND reason = 'installation_removed' AND ended_at = ?)";
  await db.batch([
    db.prepare(`DELETE FROM subscriptions WHERE org_id = ? AND ${guard}`).bind(org, org, endedAt),
    db.prepare("DELETE FROM ended_orgs WHERE org_id = ? AND reason = 'installation_removed' AND ended_at = ?").bind(org, endedAt),
  ]);
}

/** What sign-in knows about a person, from the ID token (M4's `/auth/callback` calls `signIn` with it). */
export interface SignIn {
  org: string;
  sub: string;
  role: MemberRole;
  name: string | null;
  membershipVersion?: number | undefined;
  teams?: string[] | undefined;
  /** The OIDC session id, for back-channel logout. */
  sid: string | null;
  /** SHA-256 of the session cookie's value; the value itself is never stored. */
  sessionHash: string;
}

/** Record a sign-in: the member's footing and display name, and their session. Refused for an erased person or an ended workspace. */
export async function signIn(db: D1Database, s: SignIn, now: number): Promise<boolean> {
  const blocked = await db
    .prepare("SELECT (SELECT 1 FROM ended_orgs WHERE org_id = ?1) AS ended, (SELECT 1 FROM members WHERE org_id = ?1 AND account_sub = ?2 AND erased_at IS NOT NULL) AS erased")
    .bind(s.org, s.sub)
    .first<{ ended: number | null; erased: number | null }>();
  if (blocked?.ended || blocked?.erased) return false;
  await db.batch([
    db
      .prepare(
        `INSERT INTO members (org_id, account_sub, role, membership_version, teams_json, display_name, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (org_id, account_sub) DO UPDATE SET role = excluded.role, membership_version = coalesce(excluded.membership_version, members.membership_version),
           teams_json = excluded.teams_json, display_name = excluded.display_name, removed_at = NULL, updated_at = excluded.updated_at
         WHERE members.erased_at IS NULL`,
      )
      .bind(s.org, s.sub, s.role, s.membershipVersion ?? null, JSON.stringify([...(s.teams ?? [])].sort()), s.name, iso(now)),
    db
      .prepare("INSERT INTO member_sessions (org_id, id_hash, account_sub, sid, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(s.org, s.sessionHash, s.sub, s.sid, iso(now + MEMBER_SESSION_MS), iso(now)),
  ]);
  return true;
}

/** Whether the person has a session that would let their next request in. */
export async function liveSession(db: D1Database, org: string, sub: string, now: number): Promise<boolean> {
  const r = await db
    .prepare(
      `SELECT 1 AS hit FROM member_sessions s JOIN members m ON m.org_id = s.org_id AND m.account_sub = s.account_sub
       WHERE s.org_id = ? AND s.account_sub = ? AND s.expires_at > ? AND m.removed_at IS NULL AND m.erased_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM ended_orgs e WHERE e.org_id = s.org_id) LIMIT 1`,
    )
    .bind(org, sub, iso(now))
    .first();
  return r !== null;
}

/** The role Candor holds for a person now: null when removed, erased or unknown. */
export async function memberRole(db: D1Database, org: string, sub: string): Promise<MemberRole | null> {
  const r = await db.prepare("SELECT role FROM members WHERE org_id = ? AND account_sub = ? AND removed_at IS NULL AND erased_at IS NULL").bind(org, sub).first<{ role: MemberRole | null }>();
  return r?.role ?? null;
}

export async function memberTeams(db: D1Database, org: string, sub: string): Promise<string[] | null> {
  const r = await db.prepare("SELECT teams_json FROM members WHERE org_id = ? AND account_sub = ? AND removed_at IS NULL AND erased_at IS NULL").bind(org, sub).first<{ teams_json: string }>();
  return r ? (JSON.parse(r.teams_json) as string[]) : null;
}

/** OIDC back-channel logout: end the sessions the logout token names, by `sid`, else every session of `sub`. */
export async function endSessions(db: D1Database, claims: { sid?: string | undefined; sub?: string | undefined }): Promise<number> {
  const r = claims.sid
    ? await db.prepare("DELETE FROM member_sessions WHERE sid = ?").bind(claims.sid).run()
    : await db.prepare("DELETE FROM member_sessions WHERE account_sub = ?").bind(claims.sub ?? "").run();
  return r.meta.changes ?? 0;
}
