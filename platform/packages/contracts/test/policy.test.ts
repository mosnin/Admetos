import { describe, expect, it } from "vitest";
import {
  AppManifest,
  FLOOR_RULES,
  POLICY_CACHE_CEILING_SECONDS,
  POLICY_REASON_CODES,
  PolicyDecision,
  PolicyRequest,
  ToolPolicyDeclaration,
  canonicalJson,
  floorRules,
  manifestProblems,
  strictness,
  type PolicyAction,
  type PolicyPrincipal,
} from "../src/index.js";

const HASH = `sha256:${"a".repeat(64)}`;
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";

const agent: PolicyPrincipal = { kind: "agent", id: "agt_builder01", org: { id: "org_acme0001", slug: "acme" }, role: "agent", scopes: ["context:write"], delegation: [] };
const person: PolicyPrincipal = { kind: "person", id: "usr_ada00001", org: { id: "org_acme0001", slug: "acme" }, role: "member", scopes: ["context:write"], delegation: [{ kind: "client", id: "mcp_client_1" }] };

function action(over: Partial<PolicyAction> = {}): PolicyAction {
  return { app: "operate", tool: "create_task", effect: "write", irreversible: false, areas: [], declared: true, argumentsHash: HASH, ...over };
}

describe("policy request and decision", () => {
  it("parses a request the gateway builds", () => {
    const req = { version: 1, principal: agent, action: action({ target: "urn:admetos:operate:task:t1", environment: "staging" }), context: { traceId: TRACE, at: "2026-12-07T10:00:00.000Z" } };
    expect(PolicyRequest.parse(req)).toEqual(req);
  });

  it("refuses what the contract does not name", () => {
    const base = { version: 1, principal: agent, action: action(), context: { traceId: TRACE, at: "2026-12-07T10:00:00.000Z" } };
    expect(PolicyRequest.safeParse({ ...base, action: { ...base.action, effect: "spend" } }).success).toBe(false);
    expect(PolicyRequest.safeParse({ ...base, action: { ...base.action, argumentsHash: "sha256:xyz" } }).success).toBe(false);
    expect(PolicyRequest.safeParse({ ...base, context: { ...base.context, traceId: "0".repeat(32) } }).success).toBe(false);
    expect(PolicyRequest.safeParse({ ...base, version: 2 }).success).toBe(false);
    expect(PolicyRequest.safeParse({ ...base, principal: { ...agent, role: "app" } }).success).toBe(false);
  });

  it("carries obligations with require_approval and only with it", () => {
    const decision = { version: 1, decision: "allow", reasons: [{ code: "policy.allowed" }], obligations: [], receipt: { id: "pdr_1", at: "2026-12-07T10:00:00.000Z" }, traceId: TRACE, maxAgeSeconds: 5 };
    expect(PolicyDecision.safeParse(decision).success).toBe(true);
    expect(PolicyDecision.safeParse({ ...decision, decision: "require_approval" }).success).toBe(false);
    const obligation = floorRules({ principal: agent, action: action({ effect: "destructive", irreversible: true }) }).obligations;
    expect(PolicyDecision.safeParse({ ...decision, decision: "require_approval", obligations: obligation }).success).toBe(true);
    expect(PolicyDecision.safeParse({ ...decision, obligations: obligation }).success).toBe(false);
    expect(PolicyDecision.safeParse({ ...decision, reasons: [] }).success).toBe(false);
  });

  it("never caches a deny longer than an allow, and never an approval", () => {
    expect(POLICY_CACHE_CEILING_SECONDS.deny).toBeLessThanOrEqual(POLICY_CACHE_CEILING_SECONDS.allow);
    expect(POLICY_CACHE_CEILING_SECONDS.require_approval).toBe(0);
  });

  it("names every floor rule as a reason code", () => {
    for (const code of Object.values(FLOOR_RULES)) expect(POLICY_REASON_CODES).toContain(code);
    expect(strictness("deny")).toBeGreaterThan(strictness("require_approval"));
    expect(strictness("require_approval")).toBeGreaterThan(strictness("allow"));
  });
});

describe("the floor", () => {
  it("1: an agent never writes to production", () => {
    for (const effect of ["write", "destructive", "external"] as const) {
      const out = floorRules({ principal: agent, action: action({ effect, environment: "production", irreversible: effect !== "write" }) });
      expect(out.decision).toBe("deny");
      expect(out.reasons.map((r) => r.code)).toEqual([FLOOR_RULES.agentProductionWrite]);
    }
    expect(floorRules({ principal: agent, action: action({ effect: "read", environment: "production" }) }).decision).toBe("allow");
    expect(floorRules({ principal: agent, action: action({ environment: "staging" }) }).decision).toBe("allow");
  });

  it("1: an agent anywhere in the chain counts as an agent", () => {
    const relayed = { ...person, delegation: [{ kind: "person" as const, id: "usr_ada00001" }, { kind: "agent" as const, id: "agt_builder01" }] };
    expect(floorRules({ principal: relayed, action: action({ environment: "production" }) }).decision).toBe("deny");
    expect(floorRules({ principal: person, action: action({ environment: "production" }) }).decision).toBe("allow");
  });

  it("2: an irreversible action by an agent needs two other principals", () => {
    const out = floorRules({ principal: agent, action: action({ effect: "external", irreversible: true }) });
    expect(out.decision).toBe("require_approval");
    expect(out.obligations).toEqual([
      { type: "approval", reason: FLOOR_RULES.irreversibleTwoAgents, count: 2, approvers: ["agent", "person"], distinctRoles: true, excludeRequester: true, argumentsHash: HASH },
    ]);
    // A write the manifest marks irreversible counts too; a person acting alone does not.
    expect(floorRules({ principal: agent, action: action({ irreversible: true }) }).decision).toBe("require_approval");
    expect(floorRules({ principal: person, action: action({ effect: "destructive", irreversible: true }) }).decision).toBe("allow");
  });

  it("3: a change to auth, billing or secrets needs a person who is an admin, whoever asks", () => {
    for (const principal of [agent, person]) {
      const out = floorRules({ principal, action: action({ areas: ["secrets"] }) });
      expect(out.decision).toBe("require_approval");
      expect(out.obligations.at(-1)).toMatchObject({ reason: FLOOR_RULES.sensitiveHumanApproval, count: 1, approvers: ["person"], role: "admin", excludeRequester: true });
    }
    expect(floorRules({ principal: person, action: action({ effect: "read", areas: ["billing"] }) }).decision).toBe("allow");
  });

  it("lists every approval it asks for, and deny beats them all", () => {
    const both = floorRules({ principal: agent, action: action({ effect: "destructive", irreversible: true, areas: ["auth"] }) });
    expect(both.reasons.map((r) => r.code)).toEqual([FLOOR_RULES.irreversibleTwoAgents, FLOOR_RULES.sensitiveHumanApproval]);
    expect(both.obligations).toHaveLength(2);
    const prod = floorRules({ principal: agent, action: action({ effect: "destructive", irreversible: true, areas: ["auth"], environment: "production" }) });
    expect(prod).toEqual({ decision: "deny", reasons: [{ code: FLOOR_RULES.agentProductionWrite }], obligations: [] });
  });
});

describe("canonical arguments", () => {
  it("hashes the same arguments the same in any key order", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
    expect(canonicalJson({ a: undefined, b: "x" })).toBe('{"b":"x"}');
    expect(canonicalJson("é")).toBe('"é"');
  });
});

describe("tool declarations in the manifest", () => {
  const manifest = {
    manifestVersion: 1,
    id: "forge",
    name: "Forge",
    description: "Builds and ships.",
    homepage: "https://forge.example.com",
    publisher: { name: "Forge", url: "https://forge.example.com" },
    auth: { redirectUris: ["https://forge.example.com/cb"], scopes: ["openid", "context:write"] },
    mcp: {
      url: "https://forge.example.com/mcp",
      tools: [
        { name: "list_runs", effect: "read" },
        { name: "deploy", effect: "destructive", environment: { argument: "env" }, target: { argument: "service" } },
        { name: "rotate_key", effect: "write", areas: ["secrets"], irreversible: true },
      ],
    },
  };

  it("parses declared tools, and defaults to none", () => {
    const m = AppManifest.parse(manifest);
    expect(m.mcp?.tools.map((t) => t.name)).toEqual(["list_runs", "deploy", "rotate_key"]);
    expect(AppManifest.parse({ ...manifest, mcp: { url: manifest.mcp.url } }).mcp?.tools).toEqual([]);
    expect(manifestProblems(m)).toEqual([]);
  });

  it("refuses a tool declared twice or an effect outside the vocabulary", () => {
    const twice = AppManifest.parse({ ...manifest, mcp: { ...manifest.mcp, tools: [...manifest.mcp.tools, { name: "deploy", effect: "read" }] } });
    expect(manifestProblems(twice)).toContain("mcp.tools: each tool once");
    expect(ToolPolicyDeclaration.safeParse({ name: "pay", effect: "spend" }).success).toBe(false);
    expect(ToolPolicyDeclaration.safeParse({ name: "x", effect: "write", areas: ["payroll"] }).success).toBe(false);
  });
});
