import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  FLOOR_RULES, POLICY_VERSION, PolicyRequest, floorRules, isTainted, mcpPolicyDecisionMatches,
  mcpPolicyFloor, type FloorOutcome, type PolicyDecision, type PolicyPrincipal,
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
  { ...original.principal, kind: "agent", role: "agent", id: "agt_a" },
];

it.skipIf(process.env.MCP_POLICY_FLOOR !== "1")("matches the intersection of every possible decision service situation", () => {
  const results: number[] = [];
  let exact = 0, remote = 0;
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
            for (const ownsAgent of source ? [false, true] : [false]) for (const mandate of claim ? [false, true] : [false]) {
              for (const window of [60, 900, 86_400]) {
                const result = floorRules(req, { mandate, ownsAgent, tainted: isTainted(req.context, window) });
                if (!mcpPolicyDecisionMatches(req, decision(result))) throw Error("Refused a possible decision");
                possible.add(code(result));
                remote++;
              }
            }
            let intersection = 7;
            for (const n of possible) if (n !== 8) intersection &= n;
            const expected = possible.size === 1 && possible.has(8) ? 8 : intersection;
            if (code(local) !== expected || !possible.has(expected)) throw Error("Incorrect common rule");
            if (mcpPolicyDecisionMatches(req, allow) !== (expected === 0)) throw Error("Incorrect admission");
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
    requests: results.length, remote, exact, counts, digest: createHash("sha256").update(Uint8Array.from(results)).digest("hex"),
  }));
}, 60_000);
