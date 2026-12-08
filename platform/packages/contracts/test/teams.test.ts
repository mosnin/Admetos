import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  ACCOUNTS_EVENT_DATA,
  ACCOUNTS_EVENT_TYPES,
  ApprovalObligation,
  CALL_APPROVAL_EVENT_TYPES,
  MAX_TEAMS_PER_MEMBER,
  MemberRoleChangedData,
  MemberTeamsChangedData,
  OrgClaim,
  PolicyPrincipal,
  TeamDeletedData,
  TeamIds,
  TeamName,
  TeamUpdatedData,
  accountsUrn,
  approvalSatisfied,
  approvalRefused,
  membershipChangeApplies,
  obligationReachable,
  sortedTeamIds,
  type ApprovalVote,
} from "../src/index.js";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const opts = { seed: Number(env.FC_SEED ?? 20261208), numRuns: Number(env.FC_RUNS ?? 300) };

const team = (n: number) => `tem_${String(n).padStart(26, "0")}`;
const T1 = team(1);
const T2 = team(2);
const HASH = `sha256:${"a".repeat(64)}`;

describe("teams in the contracts (ADR 0042)", () => {
  it("a person's claim names their teams, distinct, sorted and bounded", () => {
    expect(OrgClaim.parse({ id: "org_1", slug: "acme", name: "Acme", role: "member", membershipVersion: 4, teams: [T1, T2] }).teams).toEqual([T1, T2]);
    expect(OrgClaim.safeParse({ id: "org_1", slug: "acme", name: "Acme", role: "member", teams: [T2, T1] }).success).toBe(false);
    expect(OrgClaim.safeParse({ id: "org_1", slug: "acme", name: "Acme", role: "member", teams: [T1, T1] }).success).toBe(false);
    expect(TeamIds.safeParse(Array.from({ length: MAX_TEAMS_PER_MEMBER + 1 }, (_, i) => team(i))).success).toBe(false);
    expect(TeamIds.safeParse(["tem_UPPER"]).success).toBe(false);
    // A token from before teams parses as it always did.
    expect(OrgClaim.parse({ id: "org_1", slug: "acme", name: "Acme", role: "owner" }).teams).toBeUndefined();
    expect(sortedTeamIds([T2, T1, T2])).toEqual([T1, T2]);
  });

  it("the lifecycle events are registered with their payloads, and carry no person's name", () => {
    expect(ACCOUNTS_EVENT_DATA[ACCOUNTS_EVENT_TYPES.memberTeamsChanged]).toBe(MemberTeamsChangedData);
    expect(ACCOUNTS_EVENT_DATA[ACCOUNTS_EVENT_TYPES.teamUpdated]).toBe(TeamUpdatedData);
    expect(ACCOUNTS_EVENT_DATA[ACCOUNTS_EVENT_TYPES.teamDeleted]).toBe(TeamDeletedData);
    const changed = { org: "org_1", userId: "usr_1", role: "member", teams: [T1], by: "usr_2", membershipVersion: 5 };
    expect(MemberTeamsChangedData.parse(changed)).toEqual(changed);
    // The footing is whole: a version is required, and so is the list (empty when none).
    expect(MemberTeamsChangedData.safeParse({ ...changed, membershipVersion: undefined }).success).toBe(false);
    expect(MemberTeamsChangedData.safeParse({ ...changed, teams: undefined }).success).toBe(false);
    expect(MemberTeamsChangedData.parse({ ...changed, teams: [] }).teams).toEqual([]);
    expect(Object.keys(MemberTeamsChangedData.shape)).not.toContain("name");
    expect(MemberRoleChangedData.parse({ org: "org_1", memberId: "m", userId: "usr_1", role: "admin", previousRole: "member", by: "usr_2", membershipVersion: 6, teams: [T1] }).teams).toEqual([T1]);
    expect(accountsUrn("team", T1)).toBe(`urn:admetos:accounts:team:${T1}`);
  });

  it("a team's name is a group's label, never an address or markup", () => {
    expect(TeamName.parse("  Design  ")).toBe("Design");
    expect(TeamName.safeParse("ada@example.com").success).toBe(false);
    expect(TeamName.safeParse("<b>x</b>").success).toBe(false);
    expect(TeamName.safeParse("").success).toBe(false);
    expect(TeamName.safeParse("x".repeat(81)).success).toBe(false);
  });

  it("a product that replaces the footing under the version guard ends on the newest one, in any order and with redeliveries", () => {
    type Footing = { v: number; role: "owner" | "admin" | "member"; teams: string[] };
    const step = fc.record({ role: fc.constantFrom<Footing["role"]>("owner", "admin", "member"), teams: fc.subarray([T1, T2, team(3)]) });
    const history = fc.array(step, { minLength: 1, maxLength: 10 }).map((s) => s.map((f, i): Footing => ({ v: i + 1, role: f.role, teams: sortedTeamIds(f.teams) })));
    fc.assert(
      fc.property(
        history.chain((h) => fc.tuple(fc.constant(h), fc.shuffledSubarray([...h, ...h], { minLength: h.length * 2, maxLength: h.length * 2 }))),
        ([h, arrivals]) => {
          let mark: number | undefined;
          let held: Omit<Footing, "v"> = { role: "member", teams: [] };
          for (const f of arrivals) {
            if (!membershipChangeApplies(mark, f.v)) continue;
            held = { role: f.role, teams: f.teams };
            mark = Math.max(mark ?? 0, f.v);
          }
          expect(held).toEqual({ role: h.at(-1)!.role, teams: h.at(-1)!.teams });
        },
      ),
      opts,
    );
  });

  it("the policy principal carries a person's teams", () => {
    const p = PolicyPrincipal.parse({ kind: "person", id: "usr_1", org: { id: "org_1", slug: "acme" }, role: "member", scopes: [], delegation: [], teams: [T1] });
    expect(p.teams).toEqual([T1]);
  });
});

describe("a team's approval (ADR 0044)", () => {
  const obligation = ApprovalObligation.parse({ type: "approval", reason: "policy.requires_approval", count: 2, approvers: ["person", "agent"], distinctRoles: false, excludeRequester: true, argumentsHash: HASH, team: T1 });
  const at = "2026-12-08T10:00:00.000Z";
  const person = (id: string, teams?: string[], decision: "approve" | "deny" = "approve"): ApprovalVote => ({ principal: { kind: "person", id, role: "member", ...(teams ? { teams } : {}) }, decision, at });
  const agent = (id: string): ApprovalVote => ({ principal: { kind: "agent", id, role: "reviewer", teams: [T1] }, decision: "approve", at });
  const requester = new Set(["agt_requester01"]);

  it("counts only distinct people the votes show in the team", () => {
    expect(approvalSatisfied([obligation], [person("usr_a", [T1]), person("usr_b", [T1, T2])], requester)).toBe(true);
    expect(approvalSatisfied([obligation], [person("usr_a", [T1]), person("usr_b", [T2])], requester)).toBe(false);
    expect(approvalSatisfied([obligation], [person("usr_a", [T1]), person("usr_b")], requester)).toBe(false);
    expect(approvalSatisfied([obligation], [person("usr_a", [T1]), person("usr_a", [T1])], requester)).toBe(false);
    expect(approvalSatisfied([obligation], [person("usr_a", [T1]), agent("agt_helper0001")], requester)).toBe(false);
  });

  it("never counts the requester's chain, and only a team member's refusal ends it", () => {
    const chain = new Set(["agt_requester01", "usr_owner"]);
    expect(approvalSatisfied([obligation], [person("usr_owner", [T1]), person("usr_a", [T1])], chain)).toBe(false);
    expect(approvalRefused([obligation], [person("usr_outsider", [T2], "deny")], requester)).toBe(false);
    expect(approvalRefused([obligation], [person("usr_a", [T1], "deny")], requester)).toBe(true);
  });

  it("is reachable only when enough members besides the requester exist", () => {
    expect(obligationReachable(obligation, ["usr_a", "usr_b"], requester)).toBe(true);
    expect(obligationReachable(obligation, ["usr_a", "usr_owner"], new Set(["usr_owner"]))).toBe(false);
    expect(obligationReachable(obligation, undefined, requester)).toBe(false);
    expect(obligationReachable({ ...obligation, team: undefined }, undefined, requester)).toBe(true);
  });
});

describe("escalation (ADR 0044 decision 3d)", () => {
  it("names the event Govern publishes when a team's call goes to the admins", () => {
    expect(CALL_APPROVAL_EVENT_TYPES.escalated).toBe("com.admetos.govern.call_approval.escalated");
    // An escalated obligation is an ordinary admin obligation: no team, a role.
    const escalated = ApprovalObligation.parse({ type: "approval", reason: "policy.requires_approval", count: 1, approvers: ["person"], distinctRoles: false, excludeRequester: true, role: "admin", argumentsHash: `sha256:${"a".repeat(64)}` });
    expect(escalated).not.toHaveProperty("team");
  });
});
