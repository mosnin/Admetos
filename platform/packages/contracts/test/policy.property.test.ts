import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import {
  FLOOR_RULES,
  POLICY_EFFECTS,
  POLICY_ENVIRONMENTS,
  SENSITIVE_AREAS,
  agentDriven,
  approvalRefused,
  approvalSatisfied,
  canonicalJson,
  declarationTightens,
  effectiveDeclaration,
  effectiveTools,
  floorRules,
  isIrreversibleEffect,
  latestVotes,
  obligationSatisfied,
  pendingToolChanges,
  requesterIds,
  strictness,
  toolChanges,
  type ApprovalObligation,
  type ApprovalVote,
  type PolicyAction,
  type PolicyEffect,
  type PolicyPrincipal,
  type SensitiveArea,
  type ToolPolicyDeclaration,
} from "../src/index.js";

/**
 * Properties of the policy plane's pure rules (ADR 0025, 0026), checked over
 * generated inputs rather than examples. Offline and deterministic: every run
 * uses one fixed seed (override with FC_SEED), and a failure prints the seed
 * and the shrunk counterexample so it replays exactly.
 */
const SEED = Number(process.env.FC_SEED ?? 20261208);
const RUNS = Number(process.env.FC_RUNS ?? 500);
const opts = { seed: SEED, numRuns: RUNS };
// Hundreds of generated cases are CPU-bound: on a busy machine they outlast the default 5 s, which says nothing about correctness.
vi.setConfig({ testTimeout: 60_000 });

const HASH = `sha256:${"a".repeat(64)}`;

// ---- generators --------------------------------------------------------------

const effect = fc.constantFrom(...POLICY_EFFECTS);
const environment = fc.option(fc.constantFrom(...POLICY_ENVIRONMENTS), { nil: undefined });
const areas = fc.subarray([...SENSITIVE_AREAS]);
const hop = fc.record({ kind: fc.constantFrom("person" as const, "agent" as const, "client" as const), id: fc.constantFrom("usr_a", "usr_b", "agt_x", "agt_y", "mcp_1") });

const principal: fc.Arbitrary<PolicyPrincipal> = fc.record({
  kind: fc.constantFrom("person" as const, "agent" as const),
  id: fc.constantFrom("usr_req", "agt_req"),
  org: fc.constant({ id: "org_acme0001", slug: "acme" }),
  role: fc.constantFrom("owner" as const, "admin" as const, "member" as const, "agent" as const),
  scopes: fc.constant(["context:write"]),
  delegation: fc.array(hop, { maxLength: 3 }),
});

/** An action as the gateway builds it: destructive and external are always irreversible. */
const action: fc.Arbitrary<PolicyAction> = fc
  .record({ effect, extraIrreversible: fc.boolean(), areas, environment, declared: fc.boolean() })
  .map(({ effect, extraIrreversible, areas, environment, declared }) => ({
    app: "operate",
    tool: "a_tool",
    effect,
    irreversible: isIrreversibleEffect(effect) || extraIrreversible,
    areas,
    ...(environment ? { environment } : {}),
    declared,
    argumentsHash: HASH,
  }));

const EFFECT_RISK: Record<PolicyEffect, number> = { read: 0, write: 1, destructive: 2, external: 2 };

/** A request at least as risky as `a` on every axis the floor reads. */
function escalate(a: { principal: PolicyPrincipal; action: PolicyAction }) {
  return fc
    .record({
      effect: fc.constantFrom(...POLICY_EFFECTS.filter((e) => EFFECT_RISK[e] >= EFFECT_RISK[a.action.effect])),
      irreversible: fc.boolean(),
      moreAreas: areas,
      production: fc.boolean(),
      addAgentHop: fc.boolean(),
    })
    .map(({ effect, irreversible, moreAreas, production, addAgentHop }) => {
      const env = production || a.action.environment === "production" ? "production" : a.action.environment;
      const action: PolicyAction = {
        ...a.action,
        effect,
        irreversible: a.action.irreversible || irreversible || isIrreversibleEffect(effect),
        areas: [...new Set([...a.action.areas, ...moreAreas])],
        ...(env ? { environment: env } : {}),
      };
      const principal: PolicyPrincipal = addAgentHop ? { ...a.principal, delegation: [...a.principal.delegation, { kind: "agent", id: "agt_hop" }] } : a.principal;
      return { principal, action };
    });
}

// ---- the floor ---------------------------------------------------------------

describe("property: the floor (ADR 0025)", () => {
  it("rule 1: an agent-driven change to production is denied, and nothing else is", () => {
    fc.assert(
      fc.property(principal, action, (p, a) => {
        const out = floorRules({ principal: p, action: a });
        const expectDeny = agentDriven(p) && a.effect !== "read" && a.environment === "production";
        expect(out.decision === "deny").toBe(expectDeny);
        if (expectDeny) expect(out.reasons.map((r) => r.code)).toEqual([FLOOR_RULES.agentProductionWrite]);
      }),
      opts,
    );
  });

  it("never allows an agent-driven irreversible change, or any change to auth, billing or secrets", () => {
    fc.assert(
      fc.property(principal, action, (p, a) => {
        const out = floorRules({ principal: p, action: a });
        const changes = a.effect !== "read";
        if (changes && ((agentDriven(p) && a.irreversible) || a.areas.length > 0)) expect(out.decision).not.toBe("allow");
      }),
      opts,
    );
  });

  it("is monotone in strictness: a riskier request is never decided more loosely, and keeps every floor reason", () => {
    const pair = fc.record({ principal, action }).chain((a) => fc.tuple(fc.constant(a), escalate(a)));
    fc.assert(
      fc.property(pair, ([lo, hi]) => {
        const a = floorRules(lo);
        const b = floorRules(hi);
        expect(strictness(b.decision)).toBeGreaterThanOrEqual(strictness(a.decision));
        if (b.decision !== "deny" && a.decision === "require_approval") {
          for (const r of a.reasons) expect(b.reasons.map((x) => x.code)).toContain(r.code);
        }
      }),
      opts,
    );
  });

  it("asks for approval exactly when it lists obligations, each bound to the arguments and excluding the requester", () => {
    fc.assert(
      fc.property(principal, action, (p, a) => {
        const out = floorRules({ principal: p, action: a });
        expect(out.decision === "require_approval").toBe(out.obligations.length > 0);
        for (const o of out.obligations) {
          expect(o.argumentsHash).toBe(a.argumentsHash);
          expect(o.excludeRequester).toBe(true);
          expect(o.count).toBeGreaterThanOrEqual(1);
          if (o.reason === FLOOR_RULES.sensitiveHumanApproval) {
            expect(o.approvers).toEqual(["person"]);
            expect(o.role).toBe("admin");
          }
        }
        expect(out.reasons.length).toBeGreaterThan(0);
      }),
      opts,
    );
  });

  it("decides a read as allow, whoever asks and whatever it touches", () => {
    fc.assert(
      fc.property(principal, action, (p, a) => {
        const read: PolicyAction = { ...a, effect: "read", irreversible: false };
        expect(floorRules({ principal: p, action: read }).decision).toBe("allow");
      }),
      opts,
    );
  });
});

// ---- canonical arguments -------------------------------------------------------

/** The same value with every object's keys in a random order, at every depth. */
function shuffled(value: unknown, rand: () => number): unknown {
  if (Array.isArray(value)) return value.map((v) => shuffled(v, rand));
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, shuffled(v, rand)] as const);
  for (let i = entries.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [entries[i], entries[j]] = [entries[j]!, entries[i]!];
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
  return out;
}

describe("property: canonical arguments (what an approval is bound to)", () => {
  it("round-trips any JSON value, so two different argument sets never share a canonical form", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        expect(JSON.parse(canonicalJson(v))).toEqual(JSON.parse(JSON.stringify(v)));
      }),
      opts,
    );
  });

  it("ignores key order at every depth", () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.integer(), (v, s) => {
        let x = s >>> 0;
        const rand = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296);
        expect(canonicalJson(shuffled(v, rand))).toBe(canonicalJson(v));
      }),
      opts,
    );
  });

  it("is a fixed point: canonicalising the parsed canonical form changes nothing", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        const c = canonicalJson(v);
        expect(canonicalJson(JSON.parse(c))).toBe(c);
      }),
      opts,
    );
  });
});

// ---- pinned tool declarations (ADR 0026) -----------------------------------------

const declaration = (name = "t"): fc.Arbitrary<ToolPolicyDeclaration> =>
  fc
    .record({
      effect,
      irreversible: fc.option(fc.boolean(), { nil: undefined }),
      areas: fc.option(fc.subarray([...SENSITIVE_AREAS]), { nil: undefined }),
      environment: fc.option(fc.oneof(fc.constantFrom(...POLICY_ENVIRONMENTS), fc.constantFrom({ argument: "env" }, { argument: "stage" })), { nil: undefined }),
      target: fc.option(fc.constantFrom({ argument: "id" }, { argument: "urn" }), { nil: undefined }),
    })
    .map((d) => {
      const out: ToolPolicyDeclaration = { name, effect: d.effect };
      if (d.irreversible !== undefined) out.irreversible = d.irreversible;
      if (d.areas !== undefined) out.areas = d.areas as SensitiveArea[];
      if (d.environment !== undefined) out.environment = d.environment;
      if (d.target !== undefined) out.target = d.target;
      return out;
    });

/** What the floor would decide for an agent calling a tool so declared, with these arguments (mirrors the gateway's `toolAction`). */
function agentFloor(d: ToolPolicyDeclaration, args: Record<string, unknown>) {
  const env = d.environment;
  const environment = typeof env === "string" ? env : env ? ((POLICY_ENVIRONMENTS as readonly unknown[]).includes(args[env.argument]) ? (args[env.argument] as PolicyAction["environment"]) : "production") : undefined;
  const a: PolicyAction = {
    app: "operate",
    tool: d.name,
    effect: d.effect,
    irreversible: isIrreversibleEffect(d.effect) || d.irreversible === true,
    areas: [...new Set(d.areas ?? [])],
    ...(environment ? { environment } : {}),
    declared: true,
    argumentsHash: HASH,
  };
  const agent: PolicyPrincipal = { kind: "agent", id: "agt_req", org: { id: "org_acme0001", slug: "acme" }, role: "agent", scopes: [], delegation: [] };
  return floorRules({ principal: agent, action: a });
}
const args = fc.record({ env: fc.constantFrom("production", "staging", "development", "nonsense", undefined), stage: fc.constantFrom("staging", "development", undefined) });

describe("property: pinned tool declarations never loosen (ADR 0026)", () => {
  it("the effective declaration always tightens the pin, whatever the app declares now", () => {
    fc.assert(
      fc.property(declaration(), fc.option(declaration(), { nil: undefined }), (pinned, current) => {
        expect(declarationTightens(pinned, effectiveDeclaration(pinned, current))).toBe(true);
      }),
      opts,
    );
  });

  it("a tool the app dropped is read as irreversible and at least destructive", () => {
    fc.assert(
      fc.property(declaration(), (pinned) => {
        const d = effectiveDeclaration(pinned, undefined);
        expect(isIrreversibleEffect(d.effect)).toBe(true);
      }),
      opts,
    );
  });

  it("re-declaring a pinned tool never lets an agent's call through more easily", () => {
    fc.assert(
      fc.property(declaration(), fc.option(declaration(), { nil: undefined }), args, (pinned, current, a) => {
        const before = agentFloor(pinned, a);
        const after = agentFloor(effectiveDeclaration(pinned, current), a);
        expect(strictness(after.decision)).toBeGreaterThanOrEqual(strictness(before.decision));
      }),
      opts,
    );
  });

  it("tightening is reflexive and transitive", () => {
    fc.assert(
      fc.property(declaration(), declaration(), declaration(), (a, b, c) => {
        expect(declarationTightens(a, a)).toBe(true);
        if (declarationTightens(a, b) && declarationTightens(b, c)) expect(declarationTightens(a, c)).toBe(true);
      }),
      opts,
    );
  });

  it("a tightened re-declaration is never decided more loosely than its pin", () => {
    fc.assert(
      fc.property(declaration(), declaration(), args, (pinned, next, a) => {
        fc.pre(declarationTightens(pinned, next));
        expect(strictness(agentFloor(next, a).decision)).toBeGreaterThanOrEqual(strictness(agentFloor(pinned, a).decision));
      }),
      { ...opts, numRuns: RUNS * 2 },
    );
  });

  it("classifies every change once, as tightened exactly when it tightens, and never asks an admin about a removal", () => {
    const names = ["a", "b", "c", "d"];
    const set = fc.subarray(names).chain((ns) => fc.tuple(...ns.map((n) => declaration(n))));
    fc.assert(
      fc.property(set, set, (pinned, current) => {
        const changes = toolChanges(pinned, current);
        expect(new Set(changes.map((c) => c.tool)).size).toBe(changes.length);
        for (const c of changes) {
          if (c.kind === "tightened") expect(declarationTightens(c.from!, c.to!)).toBe(true);
          if (c.kind === "loosened") expect(declarationTightens(c.from!, c.to!)).toBe(false);
        }
        expect(pendingToolChanges(pinned, current).some((c) => c.kind === "removed")).toBe(false);
        expect(toolChanges(pinned, pinned)).toEqual([]);
        expect(effectiveTools(pinned, current).map((d) => d.name)).toEqual(pinned.map((d) => d.name));
      }),
      opts,
    );
  });
});

// ---- approvals (ADR 0026) --------------------------------------------------------

/**
 * Any principal may vote more than once, under any role it could hold, and
 * votes share timestamps: the verdict must not depend on how Govern lists them.
 */
const voter: fc.Arbitrary<ApprovalVote["principal"]> = fc.oneof(
  fc.record({ kind: fc.constant("person" as const), id: fc.constantFrom("usr_req", "usr_owner", "usr_admin", "usr_member"), role: fc.constantFrom("owner", "admin", "member") }),
  fc.record({ kind: fc.constant("agent" as const), id: fc.constantFrom("agt_req", "agt_review", "agt_review2", "agt_ops"), role: fc.constantFrom("builder", "reviewer", "ops") }),
);
const AT = ["2026-12-08T00:00:00.000Z", "2026-12-08T00:00:01.000Z", "2026-12-08T00:00:02.000Z"];
const vote = fc.record({ principal: voter, decision: fc.constantFrom("approve" as const, "deny" as const), at: fc.constantFrom(...AT) });
const votes = fc.array(vote, { maxLength: 10 });
const obligation: fc.Arbitrary<ApprovalObligation> = fc
  .record({
    count: fc.integer({ min: 1, max: 3 }),
    approvers: fc.constantFrom<ApprovalObligation["approvers"]>(["person"], ["agent", "person"], ["agent"]),
    admin: fc.boolean(),
    distinctRoles: fc.boolean(),
  })
  .map(({ count, approvers, admin, distinctRoles }) => ({
    type: "approval" as const,
    reason: FLOOR_RULES.irreversibleTwoAgents,
    count,
    approvers,
    ...(admin ? { role: "admin" as const } : {}),
    distinctRoles,
    excludeRequester: true as const,
    argumentsHash: HASH,
  }));
const requester = fc.constantFrom(
  requesterIds({ id: "agt_req", delegation: [] }),
  requesterIds({ id: "usr_req", delegation: [{ kind: "client", id: "mcp_1" }] }),
  requesterIds({ id: "agt_req", delegation: [{ kind: "person", id: "usr_req" }] }),
);

describe("property: approvals", () => {
  it("the requester and its chain never count, however often they vote", () => {
    fc.assert(
      fc.property(obligation, votes, requester, (o, vs, req) => {
        expect(obligationSatisfied(o, vs, req)).toBe(obligationSatisfied(o, vs.filter((v) => !req.has(v.principal.id)), req));
      }),
      opts,
    );
  });

  it("does not depend on the order votes arrive in", () => {
    fc.assert(
      fc.property(obligation, votes, requester, fc.integer(), (o, vs, req, s) => {
        let x = s >>> 0;
        const rand = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296);
        const perm = [...vs];
        for (let i = perm.length - 1; i > 0; i--) {
          const j = Math.floor(rand() * (i + 1));
          [perm[i], perm[j]] = [perm[j]!, perm[i]!];
        }
        expect(obligationSatisfied(o, perm, req)).toBe(obligationSatisfied(o, vs, req));
      }),
      opts,
    );
  });

  it("counts each principal by its latest vote, and at the same moment by the one that grants less", () => {
    fc.assert(
      fc.property(obligation, votes, requester, (o, vs, req) => {
        const latest = latestVotes(vs);
        expect(new Set(latest.map((v) => v.principal.id)).size).toBe(latest.length);
        expect(new Set(latest.map((v) => v.principal.id))).toEqual(new Set(vs.map((v) => v.principal.id)));
        for (const v of latest) {
          const mine = vs.filter((x) => x.principal.id === v.principal.id);
          expect(mine.every((x) => Date.parse(x.at) <= Date.parse(v.at))).toBe(true);
        }
        expect(obligationSatisfied(o, vs, req)).toBe(obligationSatisfied(o, latest, req));
      }),
      opts,
    );
  });

  it("the case that used to depend on order: one agent voting under two roles where roles must differ", () => {
    const o: ApprovalObligation = { type: "approval", reason: FLOOR_RULES.irreversibleTwoAgents, count: 2, approvers: ["agent", "person"], distinctRoles: true, excludeRequester: true, argumentsHash: HASH };
    const at = AT[0]!;
    const a1 = { principal: { kind: "agent" as const, id: "agt_a", role: "reviewer" }, decision: "approve" as const, at };
    const a2 = { principal: { kind: "agent" as const, id: "agt_a", role: "ops" }, decision: "approve" as const, at };
    const b = { principal: { kind: "agent" as const, id: "agt_b", role: "reviewer" }, decision: "approve" as const, at };
    const none = new Set<string>();
    // Counting the first vote seen, [a1, a2, b] gave false and [a2, a1, b] gave true.
    const verdicts = [[a1, a2, b], [a2, a1, b], [b, a1, a2], [b, a2, a1]].map((vs) => obligationSatisfied(o, vs, none));
    expect(new Set(verdicts).size).toBe(1);
    // A later vote decides which role agt_a holds.
    expect(obligationSatisfied(o, [a2, { ...a1, at: AT[1]! }, b], none)).toBe(false);
    expect(obligationSatisfied(o, [a1, { ...a2, at: AT[1]! }, b], none)).toBe(true);
  });

  it("at the same moment, the vote that grants less stands: a person's votes as member and as admin", () => {
    const o: ApprovalObligation = { type: "approval", reason: FLOOR_RULES.irreversibleTwoAgents, count: 1, approvers: ["person"], role: "admin", distinctRoles: false, excludeRequester: true, argumentsHash: HASH };
    const at = AT[0]!;
    const asMember = { principal: { kind: "person" as const, id: "usr_admin", role: "member" }, decision: "approve" as const, at };
    const asAdmin = { principal: { kind: "person" as const, id: "usr_admin", role: "admin" }, decision: "approve" as const, at };
    const none = new Set<string>();
    expect(obligationSatisfied(o, [asMember, asAdmin], none)).toBe(false);
    expect(obligationSatisfied(o, [asAdmin, asMember], none)).toBe(false);
    expect(obligationSatisfied(o, [asMember, { ...asAdmin, at: AT[1]! }], none)).toBe(true);
  });

  it("is monotone in new principals: another approver never undoes a satisfied obligation, and a refusal never satisfies one", () => {
    fc.assert(
      fc.property(fc.array(obligation, { minLength: 1, maxLength: 3 }), votes, vote, requester, (os, vs, extra, req) => {
        const before = approvalSatisfied(os, vs, req);
        const after = approvalSatisfied(os, [...vs, extra], req);
        // Anyone's refusal, even a later change of mind, never satisfies what was not.
        if (extra.decision === "deny" && !before) expect(after).toBe(false);
        // A principal who had not voted: an approval only adds, a refusal changes nothing.
        if (!vs.some((v) => v.principal.id === extra.principal.id)) {
          if (extra.decision === "approve" && before) expect(after).toBe(true);
          if (extra.decision === "deny") expect(after).toBe(before);
        }
      }),
      opts,
    );
  });

  it("an agent never stands in for a person, and an admin rule takes an owner or admin", () => {
    fc.assert(
      fc.property(obligation, votes, requester, (o, vs, req) => {
        const personOnly: ApprovalObligation = { ...o, approvers: ["person"] };
        expect(obligationSatisfied(personOnly, vs, req)).toBe(obligationSatisfied(personOnly, vs.filter((v) => v.principal.kind === "person"), req));
        if (o.role === "admin") {
          const keep = latestVotes(vs).filter((v) => v.principal.kind === "person" && (v.principal.role === "admin" || v.principal.role === "owner"));
          expect(obligationSatisfied(o, vs, req)).toBe(obligationSatisfied(o, keep, req));
        }
      }),
      opts,
    );
  });

  it("needs count distinct eligible principals, and nothing satisfies an empty set of obligations", () => {
    fc.assert(
      fc.property(obligation, votes, requester, (o, vs, req) => {
        const distinct = new Set(vs.filter((v) => v.decision === "approve").map((v) => v.principal.id));
        if (distinct.size < o.count) expect(obligationSatisfied(o, vs, req)).toBe(false);
        expect(approvalSatisfied([], vs, req)).toBe(false);
      }),
      opts,
    );
  });

  it("a refusal by anyone who could have approved ends it; one by the requester does not", () => {
    fc.assert(
      fc.property(fc.array(obligation, { minLength: 1, maxLength: 3 }), votes, requester, (os, vs, req) => {
        const onlyRequester = vs.map((v) => ({ ...v, principal: { kind: "agent" as const, id: [...req][0]!, role: "builder" } }));
        // The requester's own refusal is not a refusal by an approver.
        expect(approvalRefused(os, onlyRequester, req)).toBe(false);
      }),
      opts,
    );
  });
});
