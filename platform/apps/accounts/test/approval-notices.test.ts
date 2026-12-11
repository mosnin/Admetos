import { describe, expect, it } from "vitest";
import { CALL_APPROVAL_EVENT_TYPES, callApprovalUrn } from "@admetos/contracts";
import { APPROVAL_NOTICE_KIND, applyCallApproval, approvalNoticeId, settledState, type NoticeSink } from "../src/approval-notices.js";
import { addTeamMember, createTeam } from "../src/teams.js";
import { org, person, setup, type Env } from "./helpers.js";

const HANDLE = "apr_01jq8x2m4n6p8r0t2v4x6z8b0f";

/** Collab's notify and settle, as CollabService answers them: one notice per id, settled once. */
function recordingSink() {
  const notices = new Map<string, { orgId: string; recipientId: string; kind: string; data?: Record<string, string>; by?: string; state?: string }>();
  let writes = 0;
  const sink: NoticeSink = {
    async notify(orgId, input) {
      if (!notices.has(input.id)) {
        notices.set(input.id, { orgId, recipientId: input.recipientId, kind: input.kind, ...(input.data ? { data: input.data } : {}), ...(input.by ? { by: input.by } : {}) });
        writes++;
      }
      return { id: input.id };
    },
    async settle(_orgId, id, state) {
      const n = notices.get(id);
      if (!n || n.state) return false;
      n.state = state;
      return true;
    },
  };
  const to = () => [...notices.values()].map((n) => n.recipientId).sort();
  const open = () => [...notices.values()].filter((n) => !n.state).map((n) => n.recipientId).sort();
  return { sink, notices, to, open, writes: () => writes };
}

async function workspace(env: Env) {
  const acme = await org(env, "acme");
  const admin = await person(env, "admin@acme.example");
  await env.auth.api.addMember({ body: { userId: admin.id, organizationId: acme.id, role: "admin" } });
  const designer = await person(env, "designer@acme.example");
  await env.auth.api.addMember({ body: { userId: designer.id, organizationId: acme.id, role: "member" } });
  return { ...acme, admin, designer };
}

const requested = (data: Record<string, unknown> = {}) => ({
  type: CALL_APPROVAL_EVENT_TYPES.requested,
  subject: callApprovalUrn(HANDLE),
  data: { object: { title: "Deploy northwind/web" }, approvalsRequired: 1, requester: { kind: "agent", id: "agt_01atlas" }, ...data },
});

describe("approval notices (ADR 0026, 0044)", () => {
  it("asks the owners and admins when no team is named, once however often the event arrives, and never the requester", async () => {
    const env = await setup();
    const w = await workspace(env);
    const r = recordingSink();
    const db = env.auth.security.db;
    await applyCallApproval(db, r.sink, w.id, requested());
    await applyCallApproval(db, r.sink, w.id, requested());
    expect(r.to()).toEqual([w.owner.id, w.admin.id].sort());
    expect(r.writes()).toBe(2);
    const n = r.notices.get(approvalNoticeId(HANDLE, w.owner.id))!;
    expect(n).toMatchObject({ orgId: w.id, kind: APPROVAL_NOTICE_KIND, by: "agt_01atlas", data: { kind: "approval", ref: HANDLE, title: "Deploy northwind/web" } });

    // A person who asked is not asked to approve their own call.
    const mine = recordingSink();
    await applyCallApproval(db, mine.sink, w.id, requested({ requester: { kind: "person", id: w.admin.id } }));
    expect(mine.to()).toEqual([w.owner.id]);
  });

  it("asks only the team's people when a team must decide, and nobody for a team this workspace does not have", async () => {
    const env = await setup();
    const w = await workspace(env);
    const db = env.auth.security.db;
    const o = { id: w.id, slug: w.slug, name: "ACME", personal: false };
    const made = await createTeam(env.auth.security, o, "Design", w.owner.id);
    if (!("id" in made)) throw new Error(made.refusal);
    await addTeamMember(env.auth.security, o, made.id, w.designer.id, w.owner.id);
    await addTeamMember(env.auth.security, o, made.id, w.member.id, w.owner.id);

    const r = recordingSink();
    await applyCallApproval(db, r.sink, w.id, requested({ approverTeam: made.id }));
    expect(r.to()).toEqual([w.designer.id, w.member.id].sort());

    const unknown = recordingSink();
    await applyCallApproval(db, unknown.sink, w.id, requested({ approverTeam: "tem_00000000000000000000000000" }));
    await applyCallApproval(db, unknown.sink, w.id, requested({ approverTeam: "not a team" }));
    expect(unknown.to()).toEqual([]);

    // Another workspace's team names nobody here.
    const other = await org(env, "other");
    const theirs = await createTeam(env.auth.security, { id: other.id, slug: "other", name: "OTHER", personal: false }, "Design", other.owner.id);
    if (!("id" in theirs)) throw new Error(theirs.refusal);
    await addTeamMember(env.auth.security, { id: other.id, slug: "other", name: "OTHER", personal: false }, theirs.id, other.member.id, other.owner.id);
    const cross = recordingSink();
    await applyCallApproval(db, cross.sink, w.id, requested({ approverTeam: theirs.id }));
    expect(cross.to()).toEqual([]);

    // The team can no longer reach its quorum: the admins are asked, the team's notices are withdrawn.
    await applyCallApproval(db, r.sink, w.id, { type: CALL_APPROVAL_EVENT_TYPES.escalated, subject: callApprovalUrn(HANDLE), data: { team: made.id, reason: "team_unreachable" } });
    expect(r.open()).toEqual([w.owner.id, w.admin.id].sort());
    expect(r.notices.get(approvalNoticeId(HANDLE, w.designer.id))!.state).toBe("withdrawn");
  });

  it("never asks the requester after an escalation that does not name them, and forgets them once decided", async () => {
    const env = await setup();
    const w = await workspace(env);
    const db = env.auth.security.db;
    const o = { id: w.id, slug: w.slug, name: "ACME", personal: false };
    const made = await createTeam(env.auth.security, o, "Design", w.owner.id);
    if (!("id" in made)) throw new Error(made.refusal);
    await addTeamMember(env.auth.security, o, made.id, w.designer.id, w.owner.id);

    // An admin asks; the design team decides.
    const r = recordingSink();
    await applyCallApproval(db, r.sink, w.id, requested({ approverTeam: made.id, requester: { kind: "person", id: w.admin.id } }));
    expect(r.to()).toEqual([w.designer.id]);
    // The escalation names no requester: the owner is asked, the admin who asked is not.
    const escalated = { type: CALL_APPROVAL_EVENT_TYPES.escalated, subject: callApprovalUrn(HANDLE), data: { team: made.id, reason: "team_unreachable" } };
    await applyCallApproval(db, r.sink, w.id, escalated);
    expect(r.open()).toEqual([w.owner.id]);
    expect(r.notices.get(approvalNoticeId(HANDLE, w.owner.id))!.by).toBe(w.admin.id);
    const kept = () => env.sqlite.prepare(`select "requesterId" from "approvalRequester"`).all();
    expect(kept()).toEqual([{ requesterId: w.admin.id }]);
    // Decided: who asked is forgotten.
    await applyCallApproval(db, r.sink, w.id, { type: CALL_APPROVAL_EVENT_TYPES.decided, subject: callApprovalUrn(HANDLE), data: { status: "approved" } });
    expect(kept()).toEqual([]);
  });

  it("settles everyone's notice when the call is decided, and a later event changes nothing", async () => {
    const env = await setup();
    const w = await workspace(env);
    const db = env.auth.security.db;
    const r = recordingSink();
    await applyCallApproval(db, r.sink, w.id, requested());
    await applyCallApproval(db, r.sink, w.id, { type: CALL_APPROVAL_EVENT_TYPES.decided, subject: callApprovalUrn(HANDLE), data: { status: "denied" } });
    expect(r.open()).toEqual([]);
    expect([...r.notices.values()].map((n) => n.state)).toEqual(["denied", "denied"]);
    await applyCallApproval(db, r.sink, w.id, { type: CALL_APPROVAL_EVENT_TYPES.executed, subject: callApprovalUrn(HANDLE), data: { outcome: "executed" } });
    expect([...r.notices.values()].map((n) => n.state)).toEqual(["denied", "denied"]);
  });

  it("reads how a call ended, and ignores what is not a held call", async () => {
    expect(settledState(CALL_APPROVAL_EVENT_TYPES.decided, { status: "approved" })).toBe("approved");
    expect(settledState(CALL_APPROVAL_EVENT_TYPES.decided, { status: "expired" })).toBe("expired");
    expect(settledState(CALL_APPROVAL_EVENT_TYPES.decided, { decision: "deny" })).toBe("denied");
    expect(settledState(CALL_APPROVAL_EVENT_TYPES.executed, { outcome: "failed" })).toBe("approved");
    const env = await setup();
    const w = await workspace(env);
    const r = recordingSink();
    expect(await applyCallApproval(env.auth.security.db, r.sink, w.id, { ...requested(), subject: "urn:admetos:operate:task:tk_1" })).toBe(0);
    expect(await applyCallApproval(env.auth.security.db, r.sink, "org_nobody", requested())).toBe(0);
    expect(r.to()).toEqual([]);
  });
});
