import { ACCOUNTS_EVENT_DATA, ACCOUNTS_EVENT_TYPES, membershipChangeApplies, type EventEnvelope } from "@admetos/contracts";
import { CANDOR_APP, iso } from "./ids.js";

/**
 * The Accounts lifecycle events Candor subscribes to (specs/candor.md,
 * "Events"), turned into the statements that end or narrow access. Pure over
 * D1: `lifecycleStatements` returns what to run, and the webhook route runs
 * it in one batch with the delivery's dedupe row, so an event is applied
 * exactly once or not at all.
 *
 * Every payload names its workspace in `data.org`; one that differs from the
 * envelope's org is ignored, whichever is Candor's (conformance
 * `lifecycle.cross-org-ignored`). Role and team changes apply only when
 * `membershipChangeApplies` lets them, and never create a member Candor did
 * not hold. Removal and erasure keep the member row, so the newest version
 * applied outlives the membership. Erasure clears the one name Candor holds;
 * the person's work (versions, changesets, decisions keyed on their id) stays.
 */
export const LIFECYCLE_TYPES = [
  ACCOUNTS_EVENT_TYPES.organizationDeleted,
  ACCOUNTS_EVENT_TYPES.installationRemoved,
  ACCOUNTS_EVENT_TYPES.memberRemoved,
  ACCOUNTS_EVENT_TYPES.memberRoleChanged,
  ACCOUNTS_EVENT_TYPES.memberTeamsChanged,
  ACCOUNTS_EVENT_TYPES.personErased,
  ACCOUNTS_EVENT_TYPES.signingKeyRetired,
  ACCOUNTS_EVENT_TYPES.agentRevoked,
] as const;

export type LifecycleType = (typeof LIFECYCLE_TYPES)[number];

export function isLifecycleType(type: string): type is LifecycleType {
  return (LIFECYCLE_TYPES as readonly string[]).includes(type);
}

export interface LifecyclePlan {
  statements: D1PreparedStatement[];
  /** A signing key to forget in this isolate as well. */
  retiredKid?: string;
  /** Why nothing was done, for the log. */
  ignored?: string;
}

interface MemberMark {
  membership_version: number | null;
  removed_at: string | null;
  erased_at: string | null;
}

export async function lifecycleStatements(db: D1Database, e: EventEnvelope, now: number): Promise<LifecyclePlan> {
  if (!isLifecycleType(e.type)) return { statements: [], ignored: "not a lifecycle event" };
  if (e.source !== "adm://accounts") return { statements: [], ignored: "not from Accounts" };
  const parsed = ACCOUNTS_EVENT_DATA[e.type].safeParse(e.data);
  if (!parsed.success) return { statements: [], ignored: "malformed payload" };
  const at = iso(now);

  if (e.type === ACCOUNTS_EVENT_TYPES.signingKeyRetired) {
    const { kid } = parsed.data as { kid: string };
    return { statements: [db.prepare("INSERT OR IGNORE INTO retired_kids (org_id, kid, retired_at) VALUES (?, ?, ?)").bind(e.orgid, kid, at)], retiredKid: kid };
  }

  const data = parsed.data as { org: string } & Record<string, unknown>;
  if (data.org !== e.orgid) return { statements: [], ignored: "data.org is not the envelope's org" };
  const org = e.orgid;

  switch (e.type) {
    case ACCOUNTS_EVENT_TYPES.organizationDeleted:
      return { statements: endOrg(db, org, "organization_deleted", at) };
    case ACCOUNTS_EVENT_TYPES.installationRemoved:
      // Another app's removal, an id that merely starts with Candor's included, is about that app.
      if (data.appId !== CANDOR_APP) return { statements: [], ignored: "another app's installation" };
      return { statements: endOrg(db, org, "installation_removed", at) };
    case ACCOUNTS_EVENT_TYPES.agentRevoked:
      return { statements: [db.prepare("INSERT OR IGNORE INTO revoked_agents (org_id, agent_id, revoked_at) VALUES (?, ?, ?)").bind(org, data.agentId as string, at)] };
  }

  const userId = data.userId as string;
  const version = data.membershipVersion as number | undefined;
  const row = await db.prepare("SELECT membership_version, removed_at, erased_at FROM members WHERE org_id = ? AND account_sub = ?").bind(org, userId).first<MemberMark>();
  const mark = row?.membership_version ?? undefined;
  const endSessions = db.prepare("DELETE FROM member_sessions WHERE org_id = ? AND account_sub = ?").bind(org, userId);
  // The checks above read the row before the statements run, and another event's statements can commit in between,
  // so each update repeats `membershipChangeApplies` in SQL: ?3 is this event's membership version.
  const applies = "((?3 IS NULL AND membership_version IS NULL) OR (?3 IS NOT NULL AND (membership_version IS NULL OR ?3 >= membership_version)))";

  switch (e.type) {
    case ACCOUNTS_EVENT_TYPES.memberRemoved: {
      if (!row) return { statements: [], ignored: "a person Candor does not hold" };
      if (!membershipChangeApplies(mark, version)) return { statements: [], ignored: "older than the footing applied" };
      return {
        statements: [
          db
            .prepare(`UPDATE members SET role = NULL, teams_json = '[]', removed_at = coalesce(removed_at, ?4), membership_version = coalesce(?3, membership_version), updated_at = ?4
              WHERE org_id = ?1 AND account_sub = ?2 AND erased_at IS NULL AND ${applies}`)
            .bind(org, userId, version ?? null, at),
          // Sessions end only when the removal stands.
          db
            .prepare("DELETE FROM member_sessions WHERE org_id = ?1 AND account_sub = ?2 AND EXISTS (SELECT 1 FROM members m WHERE m.org_id = ?1 AND m.account_sub = ?2 AND m.removed_at IS NOT NULL)")
            .bind(org, userId),
        ],
      };
    }
    case ACCOUNTS_EVENT_TYPES.memberRoleChanged:
    case ACCOUNTS_EVENT_TYPES.memberTeamsChanged: {
      if (!row || row.removed_at || row.erased_at) return { statements: [], ignored: "a person Candor does not hold" };
      if (!membershipChangeApplies(mark, version)) return { statements: [], ignored: "older than the footing applied" };
      const teams = data.teams as string[] | undefined;
      return {
        statements: [
          db
            .prepare(`UPDATE members SET role = ?4, teams_json = coalesce(?5, teams_json), membership_version = coalesce(?3, membership_version), updated_at = ?6
              WHERE org_id = ?1 AND account_sub = ?2 AND removed_at IS NULL AND erased_at IS NULL AND ${applies}`)
            .bind(org, userId, version ?? null, data.role as string, teams ? JSON.stringify([...teams].sort()) : null, at),
        ],
      };
    }
    case ACCOUNTS_EVENT_TYPES.personErased:
      // A tombstone even for a person Candor never held, so a late token or sign-in cannot write them.
      return {
        statements: [
          db
            .prepare(
              `INSERT INTO members (org_id, account_sub, role, membership_version, teams_json, display_name, removed_at, erased_at, updated_at) VALUES (?, ?, NULL, ?, '[]', NULL, ?, ?, ?)
               ON CONFLICT (org_id, account_sub) DO UPDATE SET role = NULL, teams_json = '[]', display_name = NULL, removed_at = coalesce(members.removed_at, excluded.removed_at),
                 erased_at = coalesce(members.erased_at, excluded.erased_at), membership_version = coalesce(excluded.membership_version, members.membership_version), updated_at = excluded.updated_at`,
            )
            .bind(org, userId, version ?? null, at, at, at),
          endSessions,
        ],
      };
  }
  return { statements: [], ignored: "unhandled" };
}

function endOrg(db: D1Database, org: string, reason: "organization_deleted" | "installation_removed", at: string): D1PreparedStatement[] {
  return [
    // A deletion outranks a removal: the workspace is never coming back.
    db
      .prepare(
        `INSERT INTO ended_orgs (org_id, reason, ended_at) VALUES (?, ?, ?)
         ON CONFLICT (org_id) DO UPDATE SET reason = CASE WHEN ended_orgs.reason = 'organization_deleted' THEN ended_orgs.reason ELSE excluded.reason END, ended_at = excluded.ended_at`,
      )
      .bind(org, reason, at),
    db.prepare("DELETE FROM member_sessions WHERE org_id = ?").bind(org),
    // Guests' sessions end with the workspace too; the portal also refuses an ended workspace.
    db.prepare("UPDATE viewer_sessions SET ended_at = ? WHERE org_id = ? AND ended_at IS NULL").bind(at, org),
    // The page comes down and its daily charge stops. After a reinstall an owner or admin publishes it again.
    db.prepare("UPDATE trust_pages SET state = 'withdrawn' WHERE org_id = ? AND state = 'published'").bind(org),
  ];
}
