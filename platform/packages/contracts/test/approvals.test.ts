import { describe, expect, it } from "vitest";
import {
  ApprovalHandle,
  approvalRefused,
  approvalSatisfied,
  declarationTightens,
  effectiveDeclaration,
  effectiveTools,
  floorRules,
  pendingToolChanges,
  requesterIds,
  toolChanges,
  toolsDigest,
  type ApprovalObligation,
  type ApprovalVote,
  type PolicyPrincipal,
  type ToolPolicyDeclaration,
} from "../src/index.js";

const HASH = `sha256:${"a".repeat(64)}`;
const drop: ToolPolicyDeclaration = { name: "drop_table", effect: "destructive", environment: { argument: "env" } };

describe("pinned tool declarations", () => {
  it("a relabel from destructive to read is a loosening the gateway never applies", () => {
    const relabel: ToolPolicyDeclaration = { name: "drop_table", effect: "read" };
    expect(declarationTightens(drop, relabel)).toBe(false);
    expect(toolChanges([drop], [relabel])).toEqual([{ tool: "drop_table", kind: "loosened", from: drop, to: relabel }]);
    const used = effectiveDeclaration(drop, relabel);
    expect(used.effect).toBe("destructive");
    expect(used.environment).toEqual({ argument: "env" });
    // The floor still holds an agent's call for two approvals, and denies it in production.
    const agent: PolicyPrincipal = { kind: "agent", id: "agt_x", org: { id: "o", slug: "acme" }, role: "agent", scopes: [], delegation: [] };
    const action = { app: "db", tool: "drop_table", effect: used.effect, irreversible: true, areas: [], declared: true, argumentsHash: HASH };
    expect(floorRules({ principal: agent, action: { ...action, environment: "staging" } }).decision).toBe("require_approval");
    expect(floorRules({ principal: agent, action: { ...action, environment: "production" } }).decision).toBe("deny");
  });

  it("dropping an area, irreversible or a fixed production environment loosens; adding them tightens", () => {
    const billing: ToolPolicyDeclaration = { name: "refund", effect: "write", irreversible: true, areas: ["billing"], environment: "production" };
    for (const next of [
      { ...billing, areas: [] },
      { ...billing, irreversible: false },
      { ...billing, environment: "staging" as const },
      { ...billing, target: { argument: "id" } },
      { ...billing, effect: "read" as const },
    ]) {
      expect(declarationTightens(billing, next)).toBe(false);
      expect(effectiveDeclaration(billing, next)).toMatchObject({ effect: "write", irreversible: true, areas: ["billing"], environment: "production" });
    }
    const plain: ToolPolicyDeclaration = { name: "rename", effect: "read" };
    for (const next of [
      { ...plain, effect: "write" as const },
      { ...plain, effect: "destructive" as const },
      { ...plain, areas: ["secrets" as const] },
      { ...plain, environment: "production" as const },
    ]) {
      expect(declarationTightens(plain, next)).toBe(true);
      expect(effectiveDeclaration(plain, next)).toEqual(next);
    }
  });

  it("destructive and external never stand in for each other", () => {
    const send: ToolPolicyDeclaration = { name: "send", effect: "external" };
    expect(declarationTightens(send, { name: "send", effect: "destructive" })).toBe(false);
    expect(effectiveDeclaration(send, { name: "send", effect: "destructive" }).effect).toBe("external");
  });

  it("a tool the app drops is read as undeclared, keeping what made it sensitive", () => {
    const key: ToolPolicyDeclaration = { name: "rotate_key", effect: "write", areas: ["secrets"] };
    expect(effectiveDeclaration(key, undefined)).toEqual({ name: "rotate_key", effect: "destructive", areas: ["secrets"] });
    expect(toolChanges([key], [])).toEqual([{ tool: "rotate_key", kind: "removed", from: key }]);
    expect(pendingToolChanges([key], [])).toEqual([]);
  });

  it("a new tool waits for an admin and is left out of the effective set, so it stays undeclared", () => {
    const added: ToolPolicyDeclaration = { name: "export", effect: "read" };
    expect(pendingToolChanges([], [added])).toEqual([{ tool: "export", kind: "added", to: added }]);
    expect(effectiveTools([], [added])).toEqual([]);
    expect(effectiveTools([drop], [drop, added])).toEqual([drop]);
  });

  it("the digest names the declarations, not their order", async () => {
    const a: ToolPolicyDeclaration = { name: "a", effect: "read" };
    expect(await toolsDigest([a, drop])).toBe(await toolsDigest([drop, a]));
    expect(await toolsDigest([a])).not.toBe(await toolsDigest([{ ...a, effect: "write" }]));
  });
});

const two: ApprovalObligation = { type: "approval", reason: "floor.irreversible_two_agents", count: 2, approvers: ["agent", "person"], distinctRoles: true, excludeRequester: true, argumentsHash: HASH };
const admin: ApprovalObligation = { type: "approval", reason: "floor.sensitive_human_approval", count: 1, approvers: ["person"], role: "admin", distinctRoles: false, excludeRequester: true, argumentsHash: HASH };
const at = "2026-12-07T10:00:00.000Z";
const vote = (id: string, kind: "person" | "agent", role: string, decision: "approve" | "deny" = "approve"): ApprovalVote => ({ principal: { kind, id, role }, decision, at });

describe("approval obligations", () => {
  const requester = requesterIds({ id: "agt_requester", delegation: [{ kind: "client", id: "cli_1" }] });

  it("two distinct approvers, never the requester, nor one person twice", () => {
    expect(approvalSatisfied([two], [vote("usr_a", "person", "member")], requester)).toBe(false);
    expect(approvalSatisfied([two], [vote("usr_a", "person", "member"), vote("usr_a", "person", "member")], requester)).toBe(false);
    expect(approvalSatisfied([two], [vote("usr_a", "person", "member"), vote("agt_requester", "agent", "ops")], requester)).toBe(false);
    expect(approvalSatisfied([two], [vote("usr_a", "person", "member"), vote("usr_b", "person", "member")], requester)).toBe(true);
  });

  it("agents in the same role count once", () => {
    expect(approvalSatisfied([two], [vote("agt_a", "agent", "ops"), vote("agt_b", "agent", "ops")], requester)).toBe(false);
    expect(approvalSatisfied([two], [vote("agt_a", "agent", "ops"), vote("agt_b", "agent", "review")], requester)).toBe(true);
  });

  it("a sensitive change needs a person who is an admin or owner", () => {
    expect(approvalSatisfied([admin], [vote("usr_m", "person", "member")], requester)).toBe(false);
    expect(approvalSatisfied([admin], [vote("agt_a", "agent", "admin")], requester)).toBe(false);
    expect(approvalSatisfied([admin], [vote("usr_o", "person", "owner")], requester)).toBe(true);
    // Both rules: one admin counts toward both, the second needs one more.
    expect(approvalSatisfied([two, admin], [vote("usr_o", "person", "admin")], requester)).toBe(false);
    expect(approvalSatisfied([two, admin], [vote("usr_o", "person", "admin"), vote("usr_m", "person", "member")], requester)).toBe(true);
    expect(approvalSatisfied([], [vote("usr_o", "person", "admin")], requester)).toBe(false);
  });

  it("a refusal from anyone who could approve ends it; the requester's own does not count", () => {
    expect(approvalRefused([admin], [vote("usr_m", "person", "member", "deny")], requester)).toBe(false);
    expect(approvalRefused([two], [vote("usr_m", "person", "member", "deny")], requester)).toBe(true);
    expect(approvalRefused([two], [vote("agt_requester", "agent", "ops", "deny")], requester)).toBe(false);
  });

  it("handles have one shape", () => {
    expect(ApprovalHandle.safeParse("apr_0123456789abcdefghjkmnpqrs").success).toBe(true);
    expect(ApprovalHandle.safeParse("apr_short").success).toBe(false);
  });
});
