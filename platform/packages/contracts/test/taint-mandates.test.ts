import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  FLOOR_RULES,
  MANDATE_EVENT_TYPES,
  MANDATE_LIMITS,
  MandateEventData,
  Mandate,
  MandateGrant,
  NO_USE,
  POLICY_EFFECTS,
  POLICY_REASON_CODES,
  PolicyRequest,
  SENSITIVE_AREAS,
  TAINT_DEFAULT_WINDOW_SECONDS,
  floorRules,
  isTainted,
  mandateProblems,
  mandateUrn,
  strictness,
  toolOutput,
  type PolicyAction,
  type PolicyPrincipal,
} from "../src/index.js";

const HASH = `sha256:${"a".repeat(64)}`;
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const AT = "2026-12-08T10:00:00.000Z";
const agent: PolicyPrincipal = { kind: "agent", id: "agt_builder01", org: { id: "org_acme0001", slug: "acme" }, role: "agent", scopes: ["context:write"], delegation: [] };
const person: PolicyPrincipal = { kind: "person", id: "usr_ada00001", org: { id: "org_acme0001", slug: "acme" }, role: "member", scopes: ["context:write"], delegation: [{ kind: "client", id: "mcp_client_1" }] };
const action = (over: Partial<PolicyAction> = {}): PolicyAction => ({ app: "scalar", tool: "send_email", effect: "external", irreversible: true, areas: [], declared: true, argumentsHash: HASH, ...over });
const label = (since: string) => ({ since, app: "inbox", tool: "read_email" });

const mandate: Mandate = Mandate.parse({
  version: 1,
  id: `mnd_${"a".repeat(26)}`,
  org: "org_acme0001",
  grantee: { agent: "agt_builder01", version: "openai/gpt-5" },
  app: "scalar",
  tools: ["send_email"],
  constraints: "",
  budget: { calls: 2, recipients: 10 },
  purpose: "Weekly follow-ups to the trial cohort",
  grantedAt: "2026-12-01T00:00:00.000Z",
  expiresAt: "2026-12-31T00:00:00.000Z",
  grantedBy: "usr_ada00001",
  status: "granted",
});
const req = (over: Partial<PolicyAction> = {}, principal = agent) => ({ principal, action: action({ cardinality: { recipients: 3 }, ...over }), context: { traceId: TRACE, at: AT } });

describe("taint label (ADR 0040)", () => {
  it("rides in the request context, and only in the contract's shape", () => {
    const base = { version: 1, principal: agent, action: action(), context: { traceId: TRACE, at: AT, taint: label(AT), mandate: mandate.id } };
    expect(PolicyRequest.parse(base)).toEqual(base);
    expect(PolicyRequest.safeParse({ ...base, context: { ...base.context, taint: { since: AT } } }).success).toBe(false);
    expect(PolicyRequest.safeParse({ ...base, context: { ...base.context, mandate: "mnd_short" } }).success).toBe(false);
    expect(POLICY_REASON_CODES).toContain(FLOOR_RULES.untrustedInput);
  });

  it("lasts the window from its last untrusted output, and a future label counts", () => {
    expect(isTainted({ at: AT })).toBe(false);
    expect(isTainted({ at: AT, taint: label("2026-12-08T09:45:00.001Z") })).toBe(true);
    expect(isTainted({ at: AT, taint: label("2026-12-08T09:45:00.000Z") })).toBe(false);
    expect(isTainted({ at: AT, taint: label("2026-12-08T09:00:00.000Z") }, 3600)).toBe(false);
    expect(isTainted({ at: AT, taint: label("2026-12-08T09:00:00.001Z") }, 3600)).toBe(true);
    expect(isTainted({ at: AT, taint: label("2026-12-08T10:05:00.000Z") })).toBe(true);
    // Clamped: a window under the minimum is the minimum.
    expect(isTainted({ at: AT, taint: label("2026-12-08T09:59:30.000Z") }, 0)).toBe(true);
    expect(TAINT_DEFAULT_WINDOW_SECONDS).toBe(900);
  });

  it("holds an agent's external, destructive, auth and secrets calls for a person", () => {
    for (const over of [{}, { effect: "destructive" as const }, { effect: "read" as const, irreversible: false, areas: ["secrets" as const] }, { effect: "write" as const, irreversible: false, areas: ["auth" as const] }]) {
      const out = floorRules(req(over), { tainted: true });
      expect(out.decision).toBe("require_approval");
      const o = out.obligations.find((x) => x.reason === FLOOR_RULES.untrustedInput)!;
      expect(o).toMatchObject({ count: 1, approvers: ["person"], excludeRequester: true });
    }
    expect(floorRules(req({ effect: "write", irreversible: false }), { tainted: true }).decision).toBe("allow");
    expect(floorRules(req({ effect: "read", irreversible: false }), { tainted: true }).decision).toBe("allow");
    expect(floorRules(req({}, person), { tainted: true }).obligations.some((o) => o.reason === FLOOR_RULES.untrustedInput)).toBe(false);
    expect(floorRules(req(), {}).obligations.some((o) => o.reason === FLOOR_RULES.untrustedInput)).toBe(false);
  });

  it("is lifted by a covering mandate, except for credentials", () => {
    const covered = floorRules(req(), { tainted: true, mandate: true });
    expect(covered.decision).toBe("allow");
    const secrets = floorRules(req({ effect: "write", irreversible: false, areas: ["secrets"] }), { tainted: true, mandate: true });
    expect(secrets.reasons.map((r) => r.code).sort()).toEqual([FLOOR_RULES.sensitiveHumanApproval, FLOOR_RULES.untrustedInput].sort());
    expect(floorRules(req({ environment: "production" }), { mandate: true }).decision).toBe("deny");
  });

  it("only ever adds strictness: no situation makes the floor looser than without a mandate", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...POLICY_EFFECTS),
        fc.boolean(),
        fc.subarray([...SENSITIVE_AREAS]),
        fc.constantFrom(agent, person),
        (effect, irreversible, areas, principal) => {
          const r = req({ effect, irreversible: irreversible || effect === "external" || effect === "destructive", areas }, principal);
          const plain = floorRules(r);
          const tainted = floorRules(r, { tainted: true });
          expect(strictness(tainted.decision)).toBeGreaterThanOrEqual(strictness(plain.decision));
          for (const o of plain.obligations) expect(tainted.obligations).toContainEqual(o);
          // A mandate only ever removes the two-principal and taint obligations.
          const both = floorRules(r, { tainted: true, mandate: true });
          for (const o of tainted.obligations) if (o.reason !== FLOOR_RULES.irreversibleTwoAgents && o.reason !== FLOOR_RULES.untrustedInput) expect(both.obligations).toContainEqual(o);
        },
      ),
      { seed: 20261208, numRuns: 300 },
    );
  });

  it("treats a tool that does not say trusted as untrusted", () => {
    expect(toolOutput(undefined)).toBe("untrusted");
    expect(toolOutput({ name: "x", effect: "read" })).toBe("untrusted");
    expect(toolOutput({ name: "x", effect: "read", output: "trusted" })).toBe("trusted");
  });
});

describe("mandates (ADR 0031, slice 1 in ADR 0040)", () => {
  it("parses a granted mandate and refuses one past 30 days or with no budget", () => {
    expect(mandateUrn(mandate.id)).toBe(`urn:admetos:govern:mandate:${mandate.id}`);
    expect(Mandate.safeParse({ ...mandate, expiresAt: "2027-01-01T00:00:01.000Z" }).success).toBe(false);
    expect(Mandate.safeParse({ ...mandate, budget: {} }).success).toBe(false);
    expect(Mandate.safeParse({ ...mandate, status: "revoked" }).success).toBe(false);
    expect(MandateGrant.safeParse({ grantee: { agent: "agt_builder01" }, app: "scalar", tools: ["send_email"], budget: { credits: 5 }, purpose: "x", expiresAt: AT }).success).toBe(false);
  });

  it("covers a call inside the envelope and names every limit outside it", () => {
    const ok = { agentVersion: "openai/gpt-5", used: NO_USE };
    expect(mandateProblems(mandate, req(), ok)).toEqual([]);
    expect(mandateProblems({ ...mandate, status: "revoked", revokedAt: AT }, req(), ok)).toEqual(["revoked"]);
    expect(mandateProblems(mandate, { ...req(), context: { traceId: TRACE, at: "2026-12-31T00:00:00.000Z" } }, ok)).toEqual(["expired"]);
    expect(mandateProblems(mandate, req({}, { ...agent, id: "agt_other0001" }), ok)).toEqual(["grantee"]);
    expect(mandateProblems(mandate, req(), { ...ok, agentVersion: "openai/gpt-6" })).toEqual(["version_changed"]);
    expect(mandateProblems(mandate, req({ tool: "delete_contact" }), ok)).toEqual(["tool"]);
    expect(mandateProblems(mandate, req({ app: "operate" }), ok)).toEqual(["app"]);
    expect(mandateProblems(mandate, req({ areas: ["secrets"] }), ok)).toEqual(["credential_area"]);
    expect(mandateProblems(mandate, req({ areas: ["billing"] }), ok)).toEqual(["billing"]);
    expect(mandateProblems(mandate, req({ environment: "production" }), ok)).toEqual(["production"]);
    expect(mandateProblems(mandate, req(), { ...ok, used: { ...NO_USE, calls: 2 } })).toEqual(["budget.calls"]);
    expect(mandateProblems(mandate, req(), { ...ok, used: { ...NO_USE, recipients: 8 } })).toEqual(["budget.recipients"]);
    expect(mandateProblems(mandate, req({ cardinality: undefined }), ok)).toEqual(["cardinality_unknown"]);
    for (const l of ["revoked", "expired", "budget.calls"]) expect(MANDATE_LIMITS).toContain(l);
  });
});

describe("mandate events (ADR 0031 decision 8)", () => {
  const data = {
    mandateId: `mnd_${"c".repeat(26)}`,
    agentId: "agt_builder01",
    app: "scalar",
    tools: ["send_email"],
    budget: { calls: 50 },
    used: { calls: 50, records: 0, recipients: 0, credits: 0 },
    expiresAt: "2026-12-15T10:00:00.000Z",
  };
  it("names three types under govern, about the mandate's URN", () => {
    expect(Object.values(MANDATE_EVENT_TYPES)).toEqual(["com.admetos.govern.mandate.granted", "com.admetos.govern.mandate.revoked", "com.admetos.govern.mandate.exhausted"]);
    expect(mandateUrn(data.mandateId as never)).toBe(`urn:admetos:govern:mandate:${data.mandateId}`);
  });
  it("carries ids and numbers, and refuses constraints, purpose or the granter", () => {
    expect(MandateEventData.safeParse({ ...data, limits: ["calls"] }).success).toBe(true);
    expect(MandateEventData.safeParse({ ...data, reason: "version_changed" }).success).toBe(true);
    for (const leak of [{ constraints: "x" }, { purpose: "Acme renewals" }, { grantedBy: "usr_1" }]) {
      expect(MandateEventData.safeParse({ ...data, ...leak }).success).toBe(false);
    }
  });
});
