import { expect, it } from "vitest";
import {
  approvalCoverage, mcpDigest, requesterIds,
  type ApprovalObligation, type ApprovalState, type ApprovalVote, type PolicyDecision,
} from "@admetos/contracts";
import { approvalEvidence, approvalProgress, coversCurrentApproval } from "../src/approval-evidence.js";
import { withChangeApproval } from "../src/change-approval.js";
import type { HeldCall } from "../src/waitpoint.js";

const now = Date.UTC(2026, 11, 29, 12);
const iso = (offset: number) => new Date(now + offset).toISOString();
const team = "tem_" + "a".repeat(26);
const hash = "sha256:" + "1".repeat(64);
const other = "sha256:" + "2".repeat(64);
const traceId = "3".repeat(32);
const two: ApprovalObligation = {
  type: "approval", approvers: ["person"], count: 2, reason: "policy.requires_approval",
  argumentsHash: hash, distinctRoles: false, excludeRequester: true,
};
const admin: ApprovalObligation = { ...two, count: 1, role: "admin", team };
const four: ApprovalObligation = { ...two, count: 4, approvers: ["agent", "person"], distinctRoles: true };

it("keeps every remote requirement and adds only the necessary counts and vetoes inside ten slots", () => {
  const minimum = { people: 3, admins: 1 };
  const remote = (obligations: ApprovalObligation[]): PolicyDecision => ({
    version: 1, traceId, receipt: { id: "pdr_a", at: iso(-60000) }, maxAgeSeconds: 0,
    decision: "require_approval", obligations, reasons: [{ code: "policy.requires_approval" }],
  });
  const needs = (rows: ApprovalObligation[]) => withChangeApproval(remote(rows), minimum, hash);
  const restricted = Array.from({ length: 10 }, (_, i) => ({ ...admin, team: "tem_" + String(i).repeat(26) }));
  const nine = restricted.slice(0, 9);
  // The team rules guarantee an administrator. A new people minimum
  // grants all people a veto, including admins outside every team.
  const result = needs(nine);
  expect(result?.obligations).toEqual([...nine, { ...two, count: 3 }]);
  expect(result?.receipt).toEqual(remote(nine).receipt);
  expect(nine).toHaveLength(9);
  expect(needs(restricted)).toBeUndefined();
  const full = [...nine, { ...two, count: 5 }];
  expect(needs(full)?.obligations).toEqual(full);
  // A team-only rule cannot supply a veto to people outside the team.
  expect(needs([{ ...admin, count: 5 }])?.obligations).toEqual([{ ...admin, count: 5 }, { ...two, count: 3 }]);
  expect(needs([four])?.obligations).toEqual([four, { ...two, count: 3 }, { ...two, count: 1, role: "admin" }]);
  expect(needs(Array(9).fill(four))).toBeUndefined();
  expect(needs([{ ...two, argumentsHash: other }])).toBeUndefined();
});

const held: HeldCall = {
  handle: "apr_" + "s".repeat(26), orgId: "acme",
  principal: { sub: "usr_a", id: "usr_a", kind: "person" },
  status: "held", app: "notes", tool: "update", arguments: "{}", argumentsHash: hash, traceId,
  createdAt: iso(-60000), expiresAt: iso(60000), receipt: { id: "pdr_a", at: iso(-60000) },
  obligations: [two, admin, four],
  request: {
    version: 1, principal: { id: "usr_a", kind: "person", role: "owner", org: { id: "acme", slug: "acme" },
      scopes: ["context:write"], delegation: [{ kind: "person", id: "usr_b" }, { kind: "agent", id: "agt_a" }] },
    action: { app: "notes", tool: "update", effect: "write", declared: true, irreversible: false, areas: [], argumentsHash: hash },
    context: { at: iso(-60000), traceId },
  },
};
const vote = (id: string, role: string, inTeam = false, offset = -10000, decision: ApprovalVote["decision"] = "approve"): ApprovalVote =>
  ({ principal: { id, kind: id.startsWith("agt_") ? "agent" : "person", role, ...(inTeam && { teams: [team] }) }, at: iso(offset), decision });
const ballots = [
  vote("usr_a", "owner", true), vote("usr_b", "admin", true), vote("agt_a", "ops"),
  vote("usr_c", "admin", true), vote("usr_d", "member", true),
  vote("agt_b", "ops"), vote("agt_c", "ops"), vote("agt_d", "reviewer"),
  vote("usr_e", "owner", true), vote("usr_c", "member", true, -4000),
  vote("usr_c", "admin", true, -20000, "deny"), vote("usr_b", "admin", true, -20000, "deny"),
  vote("usr_d", "member"), vote("usr_f", "member"), vote("agt_e", "ops", false, -8000, "deny"),
  vote("usr_f", "admin", true, -6000),
];
const state = (votes: ApprovalVote[] = [ballots[3]!, ballots[4]!, ballots[5]!, ballots[7]!]): ApprovalState =>
  ({ handle: held.handle, orgId: held.orgId, argumentsHash: hash, expiresAt: held.expiresAt,
    obligations: held.obligations, votes, status: "approved", decidedAt: iso(-1000) });

it("matches the entire approval and credits only distinct eligible latest voters", () => {
  const ok = state();
  expect(approvalEvidence(held, ok, now)).toEqual(ok);
  const shuffled = { ...ok, obligations: [{ ...four, approvers: [...four.approvers].reverse() }, admin, two] };
  expect(approvalEvidence(held, shuffled, now)).toEqual(shuffled);
  const repeated = state([...ok.votes, ...ok.votes, ballots[0]!, ballots[1]!, ballots[2]!, ballots[6]!]);
  expect(approvalEvidence(held, repeated, now)).toEqual(repeated);
  expect(approvalProgress(repeated, held)).toMatchObject({ given: 5, needed: [{ credited: 2 }, { credited: 1 }, { credited: 4 }] });
  for (const extra of [ballots[9]!, ballots[10]!, ballots[12]!, ballots[14]!]) {
    for (const seq of [[extra, ...ok.votes], [...ok.votes, extra]]) expect(approvalEvidence(held, state(seq), now)).toBeUndefined();
  }
  expect(approvalEvidence(held, state([...ok.votes, ballots[11]!]), now)?.status).toBe("approved");
  expect(approvalEvidence(held, state([]), now)).toBeUndefined();
  expect(approvalEvidence(held, { ...state([]), status: "pending", decidedAt: undefined }, now)?.status).toBe("pending");
  for (const patch of [{ id: "other" }, { obligations: [two, four] }, { obligations: [two, two, admin, four] },
    { handle: "apr_" + "b".repeat(26) }, { orgId: "elsewhere" }, { status: "pending" }, { argumentsHash: other },
    { expiresAt: iso(60001) }, { decidedAt: iso(5001) }, { decidedAt: iso(-65001) },
    ...[["team", undefined], ["role", undefined], ["extra", "v"], ["reason", "policy.allowed"], ["argumentsHash", other]]
      .map(([key, value]) => ({ obligations: [two, { ...admin, [key!]: value }, four] }))]) {
    expect(approvalEvidence(held, { ...ok, ...patch }, now)).toBeUndefined();
  }
  for (const offset of [-65001, 5001, 60000]) {
    expect(approvalEvidence(held, state([...ok.votes, vote("usr_g", "member", true, offset)]), now)).toBeUndefined();
  }
  expect(approvalEvidence(held, ok, Date.parse(held.expiresAt))).toBeUndefined();
  expect(approvalEvidence(held, ok, Date.parse(held.expiresAt) - 1)).toEqual(ok);
  expect(approvalEvidence({ ...held, tool: "other" }, ok, now)).toBeUndefined();
});

it("rechecks fresh obligations against both requester chains including eligible refusals", () => {
  const { principal } = held.request;
  const votes = [...state().votes, ballots[0]!, ballots[2]!];
  expect(coversCurrentApproval(held, held.obligations, votes, principal)).toBe(true);
  expect(coversCurrentApproval(held, held.obligations, votes, {
    ...principal, delegation: [{ kind: "person", id: "usr_c" }],
  })).toBe(false);
  expect(coversCurrentApproval(held, [two, four], votes.filter(v => v.principal.id !== "agt_b"), { ...principal, delegation: [] })).toBe(false);
  expect(coversCurrentApproval(held, [], votes, principal)).toBe(false);
  expect(coversCurrentApproval(held, [{ ...admin, argumentsHash: other }], votes, principal)).toBe(false);
  expect(coversCurrentApproval(held, [admin], [...votes, ballots[10]!], principal)).toBe(false);
  expect(coversCurrentApproval(held, [admin], [...votes, ballots[14]!], principal)).toBe(true);
});

if (process.env.MCP_VOTE_AUDIT === "1") it("checks every subset of sixteen ballots in both presentation orders", async () => {
  const excluded = requesterIds(held.request.principal);
  let history = "";
  const tally: Record<string, number> = {};
  for (let bits = 0; bits < 65536; bits++) {
    const selected = ballots.filter((_, i) => bits & (1 << i));
    const a = approvalEvidence(held, state(selected), now);
    const b = approvalEvidence(held, state([...selected].reverse()), now);
    const conflict = !!(bits & (1 << 4)) && !!(bits & (1 << 12));
    const coverage = approvalCoverage(held.obligations, selected, excluded);
    if (!!a !== !!b || conflict !== coverage.ambiguous || !!a !== coverage.satisfied) throw Error("Unexpected decision at " + bits);
    const result = conflict ? "C" : coverage.refused ? "D" : a ? "A" : "-";
    tally[result] = (tally[result] ?? 0) + 1;
    history += result;
  }
  console.log("MCP_VOTES " + JSON.stringify({ cases: history.length, tally, digest: await mcpDigest(history) }));
}, 120000);
