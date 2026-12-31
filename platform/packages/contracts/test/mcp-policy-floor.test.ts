import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  FLOOR_RULES, POLICY_REASON_CODES, POLICY_VERSION, PolicyRequest, floorRules, isTainted, mcpPolicyDecisionMatches,
  Mandate, NO_USE, mandateProblems, mcpPolicyFloor, type FloorOutcome, type PolicyDecision, type PolicyPrincipal,
} from "../src/index.js";

const clock = Date.parse("2026-12-29T10:00:00Z");
const at = new Date(clock).toISOString();
const original = PolicyRequest.parse({
  version: POLICY_VERSION, context: { traceId: "b".repeat(32), at },
  principal: { id: "usr_a", kind: "person", org: { id: "org_a", slug: "acme" }, role: "member", scopes: [], delegation: [] },
  action: { app: "bridge", tool: "save", effect: "external", irreversible: true, declared: true,
    areas: ["billing"], argumentsHash: "sha256:" + "e".repeat(64) },
});
const decision = (floor: FloorOutcome): PolicyDecision => ({
  ...floor, version: POLICY_VERSION, traceId: original.context.traceId, receipt: { id: "policy.reference", at }, maxAgeSeconds: 0,
});
const allow = decision({ decision: "allow", obligations: [], reasons: [{ code: "policy.allowed" }] });
const deny = decision({ decision: "deny", obligations: [], reasons: [{ code: "policy.denied" }] });

it("requires a fresh request binding, usable receipt and at least the locally certain policy", () => {
  const req = original;
  const remote = decision(floorRules(req));
  const admin = remote.obligations[0]!;
  const matches = (d: Partial<PolicyDecision>) => mcpPolicyDecisionMatches(req, { ...remote, ...d });
  expect(matches({})).toBe(true);
  expect(matches(deny)).toBe(true);
  expect(matches(allow)).toBe(false);
  expect(matches({ obligations: [] })).toBe(false);
  expect(matches({ obligations: [{ ...admin, count: 5 }] })).toBe(true);
  expect(matches({ obligations: [{ ...admin, role: undefined, count: 5 }] })).toBe(false);
  expect(matches({ obligations: [{ ...admin, count: 5, team: "tem_" + "a".repeat(26) }] })).toBe(false);
  expect(matches({ obligations: [admin, { ...admin, argumentsHash: "sha256:" + "f".repeat(64) }] })).toBe(false);
  expect(matches({ traceId: "a".repeat(32) })).toBe(false);
  expect(matches({ receipt: { ...remote.receipt, id: "with spaces" } })).toBe(false);
  expect(matches({ receipt: { ...remote.receipt, id: "invalid\nheader" } })).toBe(false);
  const bound = { ...req, context: { ...req.context, approval: "apr_" + "a".repeat(26) } };
  expect(mcpPolicyDecisionMatches(bound, allow)).toBe(false);
  const agent = { ...req, principal: { ...req.principal, delegation: [{ kind: "agent" as const, id: "agt_one" }] } };
  const production: PolicyRequest = { ...agent, action: { ...agent.action, environment: "production" } };
  expect(mcpPolicyDecisionMatches(production, remote)).toBe(false);
  expect(mcpPolicyDecisionMatches(production, deny)).toBe(true);
  expect(mcpPolicyDecisionMatches(production, allow)).toBe(false);
});

it("checks every nonempty set of service reasons in both orders against all three decisions", () => {
  const read: PolicyRequest = {
    ...original, action: { ...original.action, areas: [], effect: "read", irreversible: false },
  };
  const choices = [allow, decision(floorRules(original)), deny];
  const codes = [...POLICY_REASON_CODES];
  expect(codes).toHaveLength(13);
  let checked = 0;
  for (let mask = 1; mask < 2 ** codes.length; mask++) {
    const selected = codes.filter((_, i) => mask & (1 << i));
    const invalid = selected.some(c => c.startsWith("mandate.") || c === "policy.unavailable");
    const veto = selected.some(c => c.startsWith("principal.") || c === "policy.denied" ||
      c === "floor.agent_production_write" || c === "floor.undo_for_another");
    const hold = selected.some(c => c === "policy.requires_approval" || c === "taint.untrusted_input" ||
      c === "floor.irreversible_two_agents" || c === "floor.sensitive_human_approval");
    const reasons = selected.map(code => ({ code }));
    for (const answer of choices) {
      const valid = !invalid && (answer.decision === "deny" ||
        (!veto && (answer.decision === "require_approval" || !hold)));
      for (const sequence of [reasons, [...reasons].reverse()]) {
        if (mcpPolicyDecisionMatches(read, { ...answer, reasons: sequence }) !== valid) {
          throw Error("Contradictory policy result at set " + mask + " for " + answer.decision);
        }
        checked++;
      }
    }
  }
  expect(checked).toBe(49_146);
});

function code(result: FloorOutcome) {
  if (result.decision === "allow") return 0;
  if (result.decision === "deny") return 8;
  return result.obligations.reduce((n, o) => {
    if (o.reason === FLOOR_RULES.irreversibleTwoAgents) return n | 1;
    if (o.reason === FLOOR_RULES.sensitiveHumanApproval) return n | 2;
    if (o.reason === FLOOR_RULES.untrustedInput) return n | 4;
    throw Error(o.reason);
  }, 0);
}

const actors: PolicyPrincipal[] = [
  ...(["member", "admin", "owner"] as const).map(role => ({ ...original.principal, role })),
  { ...original.principal, delegation: [{ kind: "client", id: "client" }, { kind: "agent", id: "agt_a" }] },
  { ...original.principal, kind: "agent", role: "agent", id: "agt_operator01" },
];

const grant = Mandate.parse({
  version: 1, id: "mnd_" + "a".repeat(26), org: "org_a", app: "bridge", tools: ["save"],
  grantee: { agent: "agt_operator01", version: "test/1" }, grantedAt: at, grantedBy: "usr_fixture1",
  expiresAt: new Date(clock + 300_000).toISOString(), purpose: "Fixture", constraints: "", budget: { calls: 1 }, status: "granted",
});
const applied: PolicyDecision = { ...allow, reasons: [{ code: "mandate.applied" }] };

it("requires evidence before a mandate lifts a rule and never permits incompatible uses", () => {
  const req: PolicyRequest = { ...original, principal: actors[4]!, action: { ...original.action, areas: [] },
    context: { ...original.context, mandate: grant.id } };
  expect(mcpPolicyDecisionMatches(req, allow)).toBe(false);
  expect(mcpPolicyDecisionMatches(req, applied)).toBe(true);
  expect(mcpPolicyDecisionMatches(req, { ...applied, maxAgeSeconds: 1 })).toBe(false);
  for (const code of ["principal.inactive", "principal.unknown", "policy.requires_approval", "policy.denied", "policy.unavailable"] as const) {
    expect(mcpPolicyDecisionMatches(req, { ...applied, reasons: [...applied.reasons, { code }] })).toBe(false);
  }
  expect(mcpPolicyDecisionMatches(req, { ...deny, maxAgeSeconds: 1 })).toBe(false);
  expect(mcpPolicyDecisionMatches(req, { ...applied, reasons: [...applied.reasons, ...applied.reasons] })).toBe(false);
  expect(mcpPolicyDecisionMatches(req, { ...applied, reasons: [...applied.reasons, { code: "mandate.unusable" }] })).toBe(false);
  expect(mcpPolicyDecisionMatches(req, { ...deny, reasons: applied.reasons })).toBe(false);
  expect(mcpPolicyDecisionMatches(req, { ...decision(floorRules(req)), reasons: applied.reasons })).toBe(false);
  expect(mcpPolicyDecisionMatches(req, { ...decision(floorRules(req)), reasons: [{ code: "mandate.unusable" }] })).toBe(true);
  expect(mcpPolicyDecisionMatches({ ...req, context: original.context }, applied)).toBe(false);
  expect(mcpPolicyDecisionMatches({ ...req, principal: actors[3]! }, applied)).toBe(false);
  expect(mcpPolicyDecisionMatches({ ...req, context: { ...req.context, approval: "apr_" + "a".repeat(26) } }, applied)).toBe(false);
  for (const area of ["billing", "secrets", "auth"] as const) {
    const scoped = { ...req, action: { ...req.action, areas: [area] } };
    expect(mcpPolicyDecisionMatches(scoped, applied)).toBe(false);
    const partial = decision(floorRules(scoped, { mandate: true }));
    expect(mcpPolicyDecisionMatches(scoped, partial)).toBe(area !== "billing");
  }
});

it.skipIf(process.env.MCP_POLICY_FLOOR !== "1")("matches the intersection of every possible decision service situation", () => {
  const results: number[] = [];
  let exact = 0, remote = 0, withoutProof = 0, applications = 0;
  const counts = Array<number>(9).fill(0);
  for (const principal of actors) {
    const compensations = [undefined, { id: principal.id, kind: principal.kind }, { id: "usr_b", kind: "person" },
      { id: "agt_b", kind: "agent" }, { id: principal.id, kind: principal.kind === "agent" ? "person" : "agent" }] as const;
    for (const [effect, irreversible] of [
      ["read", false], ["write", false], ["write", true], ["external", true], ["destructive", true],
    ] as const) for (const environment of [undefined, "development", "staging", "production"] as const) {
      for (let bits = 0; bits < 8; bits++) for (const source of compensations) {
        const areas = (["auth", "billing", "secrets"] as const).filter((_, j) => bits & (1 << j));
        for (const claim of [false, true]) for (const age of [null, -1, 0, 59_999, 60_000, 86_399_999, 86_400_000]) {
          for (const resume of [false, true]) {
            const req: PolicyRequest = {
              version: POLICY_VERSION, principal,
              action: { ...original.action, effect, irreversible, environment, areas },
              context: {
                ...original.context,
                ...(claim && { mandate: "mnd_" + "a".repeat(26) }),
                ...(source && { compensates: { call: "jrn_" + "a".repeat(26), principal: source } }),
                ...(resume && { approval: "apr_" + "a".repeat(26) }),
                ...(age !== null && { taint: { app: "docs", tool: "search", since: new Date(clock - age).toISOString() } }),
              },
            };
            const local = mcpPolicyFloor(req);
            const possible = new Set<number>();
            const eligible = claim && !resume &&
              !mandateProblems(grant, req, { used: NO_USE, agentVersion: grant.grantee.version }).length;
            let bare = false;
            for (const ownsAgent of source ? [false, true] : [false]) for (const mandate of eligible ? [false, true] : [false]) {
              for (const window of [60, 900, 86_400]) {
                const result = floorRules(req, { mandate, ownsAgent, tainted: isTainted(req.context, window) });
                if (mandate && result.decision !== "allow") continue;
                if (!mcpPolicyDecisionMatches(req, mandate ? applied : decision(result))) throw Error("Refused a possible decision");
                if (!mandate && result.decision === "allow") bare = true;
                if (mandate) applications++;
                possible.add(code(result));
                remote++;
              }
            }
            let intersection = 7;
            for (const n of possible) if (n !== 8) intersection &= n;
            const expected = possible.size === 1 && possible.has(8) ? 8 : intersection;
            if (code(local) !== expected || !possible.has(expected)) throw Error("Incorrect common rule");
            if (mcpPolicyDecisionMatches(req, allow) !== bare) throw Error("Incorrect admission");
            if (bare) withoutProof++;
            if (possible.size === 1) exact++;
            counts[expected] = counts[expected]! + 1;
            results.push(expected);
          }
        }
      }
    }
  }
  expect(results).toHaveLength(112000);
  console.log("MCP_POLICY_FLOOR " + JSON.stringify({
    requests: results.length, remote, applications, withoutProof, exact, counts,
    digest: createHash("sha256").update(Uint8Array.from(results)).digest("hex"),
  }));
}, 60_000);
