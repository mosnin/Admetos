import { sql } from "kysely";
import { CALL_APPROVAL_EVENT_TYPES, TeamId } from "@admetos/contracts";
import type { Sql } from "./limits.js";
import { strongestRole } from "./org.js";

/**
 * Who hears that a held call waits on them (ADR 0026, 0044; specs/collab.md "Approval notifications").
 *
 * Govern's events name no approvers, only the team when one must decide. Accounts knows the rest: the
 * workspace's owners and admins, and who is in which team. The bus hands each `call_approval.*` event here
 * (the `ApprovalNotices` entrypoint); this turns it into collab inbox items (`$approval.requested`) for
 * exactly the people who may decide, and settles them when that stops being true:
 *
 *   requested  the team's members when `approverTeam` names one, otherwise the owners and admins; never
 *              the requester. One notice per (approval, person), so a redelivered event notifies no one twice.
 *   escalated  the team could no longer reach its quorum (ADR 0044 3d): the owners and admins are asked,
 *              and everyone else's notice is withdrawn. The escalation need not name the requester, so the
 *              one the request named is kept (`approvalRequester`) and an admin who asked is still not asked.
 *   decided,   everyone's notice for it is settled with how it ended: approved, denied or expired. A run's
 *   executed   outcome follows an approval, so it reads as approved. Who asked is forgotten then.
 *
 * A team this workspace does not have names nobody: an unreadable team is never read as "anyone" (ADR 0044).
 * Nothing typed by the requester reaches the notice but the card's title Govern already published.
 */

/** What collab offers a bound Worker for a product's own notifications (`CollabService.notify`, `.settle`). */
export interface NoticeSink {
  notify(orgId: string, input: { recipientId: string; kind: string; id: string; data?: Record<string, string>; by?: string }): Promise<unknown>;
  settle(orgId: string, id: string, state: string): Promise<unknown>;
}

export const APPROVAL_NOTICE_KIND = "$approval.requested";

const HANDLE = /^urn:admetos:govern:call_approval:(apr_[0-9a-z]{26})$/;

/** The notice's id for one person: stable, so asking twice is asking once. */
export function approvalNoticeId(handle: string, userId: string): string {
  return `nt_${handle}_${userId.replace(/[^A-Za-z0-9_.-]/g, "_")}`.slice(0, 128);
}

interface Member {
  userId: string;
  manager: boolean;
}

async function membersOf(db: Sql, orgId: string): Promise<Member[]> {
  const { rows } = await sql<{ userId: string; role: string }>`select "userId", "role" from "member" where "organizationId" = ${orgId}`.execute(db);
  return rows.map((r) => {
    const role = strongestRole(r.role);
    return { userId: r.userId, manager: role === "owner" || role === "admin" };
  });
}

async function teamMembers(db: Sql, orgId: string, teamId: string): Promise<string[]> {
  const { rows } = await sql<{ userId: string }>`
    select tm."userId" as "userId" from "orgTeamMember" tm join "orgTeam" t on t."id" = tm."teamId" and t."organizationId" = tm."organizationId"
    where tm."organizationId" = ${orgId} and tm."teamId" = ${teamId}`.execute(db);
  return rows.map((r) => r.userId);
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** How a decided or executed approval ended, as the notice records it. */
export function settledState(type: string, data: unknown): "approved" | "denied" | "expired" {
  const d = record(data);
  const word = [d.status, d.decision, d.outcome].find((x) => typeof x === "string") as string | undefined;
  if (type === CALL_APPROVAL_EVENT_TYPES.executed) return "approved";
  return word === "denied" || word === "deny" ? "denied" : word === "expired" ? "expired" : "approved";
}

/** The requester the call's request named, kept until it is decided. The first one recorded stands. */
async function rememberRequester(db: Sql, orgId: string, handle: string, requesterId: string): Promise<void> {
  await sql`insert into "approvalRequester" ("organizationId", "approval", "requesterId", "createdAt") values (${orgId}, ${handle}, ${requesterId}, ${Date.now()}) on conflict do nothing`.execute(db);
}

async function requesterOf(db: Sql, orgId: string, handle: string): Promise<string | undefined> {
  const { rows } = await sql<{ requesterId: string }>`select "requesterId" from "approvalRequester" where "organizationId" = ${orgId} and "approval" = ${handle}`.execute(db);
  return rows[0]?.requesterId;
}

/** Apply one of Govern's approval events. Answers how many notices were written or settled. Idempotent. */
export async function applyCallApproval(db: Sql, sink: NoticeSink, orgId: string, event: { type: string; subject?: string | undefined; data?: unknown }): Promise<number> {
  const handle = HANDLE.exec(event.subject ?? "")?.[1];
  if (!handle) return 0;
  const members = await membersOf(db, orgId);
  if (!members.length) return 0;
  const data = record(event.data);
  const named = record(data.requester).id;
  const requester = typeof named === "string" && named.length > 0 && named.length <= 200 ? named : undefined;
  const ask = async (who: string[], by: string | undefined) => {
    const title = record(data.object).title;
    const card = { kind: "approval", ref: handle, title: typeof title === "string" ? title.slice(0, 512) : "" };
    let n = 0;
    for (const userId of new Set(who)) {
      // Whoever asked never approves their own call.
      if (userId === by) continue;
      await sink.notify(orgId, { recipientId: userId, kind: APPROVAL_NOTICE_KIND, id: approvalNoticeId(handle, userId), data: card, ...(by ? { by } : {}) });
      n++;
    }
    return n;
  };
  const settle = async (who: string[], state: string) => {
    for (const userId of who) await sink.settle(orgId, approvalNoticeId(handle, userId), state);
    return who.length;
  };
  const managers = members.filter((m) => m.manager).map((m) => m.userId);

  switch (event.type) {
    case CALL_APPROVAL_EVENT_TYPES.requested: {
      if (requester) await rememberRequester(db, orgId, handle, requester);
      if (data.approverTeam === undefined) return ask(managers, requester);
      const team = TeamId.safeParse(data.approverTeam);
      if (!team.success) return 0;
      const inOrg = new Set(members.map((m) => m.userId));
      return ask((await teamMembers(db, orgId, team.data)).filter((u) => inOrg.has(u)), requester);
    }
    case CALL_APPROVAL_EVENT_TYPES.escalated: {
      const asked = await ask(managers, requester ?? (await requesterOf(db, orgId, handle)));
      return asked + (await settle(members.filter((m) => !m.manager).map((m) => m.userId), "withdrawn"));
    }
    case CALL_APPROVAL_EVENT_TYPES.decided:
    case CALL_APPROVAL_EVENT_TYPES.executed:
      await sql`delete from "approvalRequester" where "organizationId" = ${orgId} and "approval" = ${handle}`.execute(db);
      return settle(
        members.map((m) => m.userId),
        settledState(event.type, data),
      );
    default:
      return 0;
  }
}
