import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import {
  POLICY_CACHE_CEILING_SECONDS,
  POLICY_EFFECTS,
  POLICY_ENVIRONMENTS,
  POLICY_VERSION,
  PolicyDecision,
  SENSITIVE_AREAS,
  UNDECLARED_TOOL,
  canonicalJson,
  floorRules,
  strictness,
  type PolicyDecisionKind,
  type PolicyPrincipal,
  type PolicyReason,
  type PolicyRequest,
  type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { decisionCache, memoryPolicy, toolAction } from "../src/policy.js";

/**
 * Properties of how the gateway builds a policy request and combines the
 * floor with an org's rules (ADR 0025). Offline and deterministic: one fixed
 * seed (override with FC_SEED); a failure prints the seed and the shrunk
 * counterexample.
 */
const SEED = Number(process.env.FC_SEED ?? 20261208);
const RUNS = Number(process.env.FC_RUNS ?? 200);
const opts = { seed: SEED, numRuns: RUNS };
// Hundreds of generated cases are CPU-bound: on a busy machine they outlast the default 5 s, which says nothing about correctness.
vi.setConfig({ testTimeout: 60_000 });
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";

const principal: fc.Arbitrary<PolicyPrincipal> = fc.record({
  kind: fc.constantFrom("person" as const, "agent" as const),
  id: fc.constantFrom("usr_ada00001", "agt_builder01"),
  org: fc.constant({ id: "org_acme0001", slug: "acme" }),
  role: fc.constantFrom("owner" as const, "admin" as const, "member" as const, "agent" as const),
  scopes: fc.constant(["context:write"]),
  delegation: fc.array(fc.record({ kind: fc.constantFrom("person" as const, "agent" as const, "client" as const), id: fc.constantFrom("usr_b", "agt_c", "mcp_1") }), { maxLength: 2 }),
});

const declaration: fc.Arbitrary<ToolPolicyDeclaration | undefined> = fc.option(
  fc
    .record({
      effect: fc.constantFrom(...POLICY_EFFECTS),
      irreversible: fc.option(fc.boolean(), { nil: undefined }),
      areas: fc.subarray([...SENSITIVE_AREAS]),
      environment: fc.option(fc.oneof(fc.constantFrom(...POLICY_ENVIRONMENTS), fc.constant({ argument: "env" })), { nil: undefined }),
    })
    .map((d) => ({
      name: "a_tool",
      effect: d.effect,
      ...(d.irreversible !== undefined ? { irreversible: d.irreversible } : {}),
      ...(d.areas.length ? { areas: d.areas } : {}),
      ...(d.environment !== undefined ? { environment: d.environment } : {}),
    })),
  { nil: undefined },
);
const args = fc.record({ env: fc.constantFrom("production", "staging", "development", "prod", 7, undefined), n: fc.integer() });

async function request(p: PolicyPrincipal, d: ToolPolicyDeclaration | undefined, a: Record<string, unknown>): Promise<PolicyRequest> {
  return { version: POLICY_VERSION, principal: p, action: await toolAction("operate", "a_tool", d, a), context: { traceId: TRACE, at: "2026-12-08T00:00:00.000Z" } };
}

/** An org rule: any decision at all, or no opinion. */
const rule = fc.option(
  fc.record({
    decision: fc.constantFrom<PolicyDecisionKind>("allow", "deny", "require_approval"),
    reasons: fc.constant<PolicyReason[]>([{ code: "policy.denied", policy: "org.rule" }]),
  }),
  { nil: undefined },
);

describe("property: org policy never loosens the floor", () => {
  it("whatever an org rule answers, the decision is at least as strict as the floor, keeps a floor denial and every floor obligation", async () => {
    await fc.assert(
      fc.asyncProperty(principal, declaration, args, rule, async (p, d, a, r) => {
        const req = await request(p, d, a);
        const floor = floorRules(req);
        const out = await memoryPolicy({ rule: () => r }).decide(req, new AbortController().signal);
        expect(PolicyDecision.safeParse(out).success).toBe(true);
        expect(strictness(out.decision)).toBeGreaterThanOrEqual(strictness(floor.decision));
        if (floor.decision === "deny") expect(out.reasons.map((x) => x.code)).toEqual(floor.reasons.map((x) => x.code));
        if (floor.decision === "require_approval" && out.decision === "require_approval") {
          for (const o of floor.obligations) expect(out.obligations).toContainEqual(o);
        }
        expect(out.maxAgeSeconds).toBeLessThanOrEqual(POLICY_CACHE_CEILING_SECONDS[out.decision]);
      }),
      opts,
    );
  });
});

describe("property: what the gateway sends is built from the manifest, worst case first", () => {
  it("an undeclared tool is destructive and irreversible, and never decided more loosely than a declared tool with no areas or fixed environment", async () => {
    await fc.assert(
      fc.asyncProperty(principal, declaration, args, async (p, d, a) => {
        const undeclared = await request(p, undefined, a);
        expect(undeclared.action).toMatchObject({ effect: UNDECLARED_TOOL.effect, irreversible: true, declared: false, areas: [] });
        if (d && !d.areas && d.environment === undefined) {
          const declared = await request(p, d, a);
          expect(strictness(floorRules(undeclared).decision)).toBeGreaterThanOrEqual(strictness(floorRules(declared).decision));
        }
      }),
      opts,
    );
  });

  it("an environment read from an argument that is missing or unknown is production", async () => {
    await fc.assert(
      fc.asyncProperty(args, async (a) => {
        const act = await toolAction("operate", "a_tool", { name: "a_tool", effect: "write", environment: { argument: "env" } }, a);
        expect(act.environment).toBe((POLICY_ENVIRONMENTS as readonly unknown[]).includes(a.env) ? a.env : "production");
      }),
      opts,
    );
  });

  it("sends the declared facts and cardinality read from the arguments, and nothing else of them", async () => {
    const send: ToolPolicyDeclaration = {
      name: "send_email",
      effect: "external",
      cardinality: { recipients: { argument: "to", max: 50 } },
      facts: [{ name: "recipientDomain", argument: "to", type: "domain" }],
    };
    const act = await toolAction("scalar", "send_email", send, { to: ["ada@example.com", "bob@example.com"], body: "private words" });
    expect(act.facts).toEqual([{ name: "recipientDomain", type: "domain", value: "example.com" }]);
    expect(act.cardinality).toEqual({ records: 1, recipients: 2 });
    expect(JSON.stringify(act)).not.toContain("private words");
    const bare = await toolAction("scalar", "send_email", undefined, { to: "ada@example.com" });
    expect(bare.facts).toBeUndefined();
    expect(bare.cardinality).toBeUndefined();
  });

  it("the arguments hash ignores key order and nothing else", async () => {
    await fc.assert(
      fc.asyncProperty(fc.dictionary(fc.string({ maxLength: 6 }), fc.jsonValue(), { maxKeys: 6 }), fc.dictionary(fc.string({ maxLength: 6 }), fc.jsonValue(), { maxKeys: 6 }), async (x, y) => {
        const reversed = Object.fromEntries(Object.entries(x).reverse());
        const hx = (await toolAction("operate", "t", undefined, x)).argumentsHash;
        expect((await toolAction("operate", "t", undefined, reversed)).argumentsHash).toBe(hx);
        if (canonicalJson(x) !== canonicalJson(y)) {
          expect((await toolAction("operate", "t", undefined, y)).argumentsHash).not.toBe(hx);
        }
      }),
      opts,
    );
  });
});

describe("property: the decision cache", () => {
  it("never stores a mandate decision even if a service asks for reuse", async () => {
    const cache = decisionCache({ now: () => 1 });
    const req = await request({
      kind: "agent", id: "agt_bounded01", org: { id: "org_acme0001", slug: "acme" }, role: "agent",
      scopes: ["context:write"], delegation: [],
    }, { name: "a_tool", effect: "external" }, {});
    const claimed = { ...req, context: { ...req.context, mandate: "mnd_" + "a".repeat(26) } };
    const point = memoryPolicy({ mandate: () => true });
    const answer = await point.decide(claimed, new AbortController().signal);
    expect(answer.decision).toBe("allow");
    expect(answer.maxAgeSeconds).toBe(0);
    cache.set(claimed, { ...answer, maxAgeSeconds: 10 });
    expect(cache.get(claimed)).toBeUndefined();
    expect(cache.get(req)).toBeUndefined();
  });

  it("never serves an approval, never serves past the ceiling, and never holds a deny longer than an allow", async () => {
    await fc.assert(
      fc.asyncProperty(principal, declaration, args, rule, fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 70_000 }), async (p, d, a, r, maxAge, later) => {
        const req = await request(p, d, a);
        const decided = await memoryPolicy({ rule: () => r }).decide(req, new AbortController().signal);
        const answer = { ...decided, maxAgeSeconds: maxAge };
        let now = 1_000_000;
        const cache = decisionCache({ now: () => now });
        cache.set(req, answer);
        now += later;
        const hit = cache.get(req);
        const ceiling = Math.min(maxAge, POLICY_CACHE_CEILING_SECONDS[answer.decision]) * 1000;
        if (answer.decision === "require_approval") expect(hit).toBeUndefined();
        if (later >= ceiling) expect(hit).toBeUndefined();
        if (hit) expect(later).toBeLessThan(answer.decision === "deny" ? POLICY_CACHE_CEILING_SECONDS.deny * 1000 : POLICY_CACHE_CEILING_SECONDS.allow * 1000);
      }),
      opts,
    );
  });
});
