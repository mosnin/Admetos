import { z } from "zod";
import { Slug } from "./ids.js";
import { ObjectUrn } from "./objects.js";
import { MemberRole, AGENT_ROLE } from "./tokens.js";

/**
 * The policy plane (ADR 0025): one decision point that every tool call
 * through the MCP gateway asks before it is forwarded. The gateway builds a
 * `PolicyRequest` from the verified token and the app's installed manifest,
 * never from what the caller says about its own call, and the decision point
 * (Govern) answers a `PolicyDecision`. Spec: specs/mcp-gateway.md, "Policy".
 */

export const POLICY_VERSION = 1;

/**
 * What a tool does, coarsely. Declared by the app in its manifest
 * (`mcp.tools`), approved with the installation, read by the gateway.
 *
 * - read: changes nothing.
 * - write: changes records the app holds and can change back (create, edit).
 * - destructive: cannot be undone inside the app (delete, merge, publish, deploy, revoke).
 * - external: leaves the org (sends a message, posts publicly, pays, calls out).
 */
export const POLICY_EFFECTS = ["read", "write", "destructive", "external"] as const;
export const PolicyEffect = z.enum(POLICY_EFFECTS);
export type PolicyEffect = z.infer<typeof PolicyEffect>;

/** A deployed runtime a tool acts on (infrastructure, a database, a release target). App data is not an environment. */
export const POLICY_ENVIRONMENTS = ["production", "staging", "development"] as const;
export const PolicyEnvironment = z.enum(POLICY_ENVIRONMENTS);
export type PolicyEnvironment = z.infer<typeof PolicyEnvironment>;

/** What a tool touches that a person must approve a change to (floor rule 3). */
export const SENSITIVE_AREAS = ["auth", "billing", "secrets"] as const;
export const SensitiveArea = z.enum(SENSITIVE_AREAS);
export type SensitiveArea = z.infer<typeof SensitiveArea>;

export const POLICY_DECISIONS = ["allow", "deny", "require_approval"] as const;
export const PolicyDecisionKind = z.enum(POLICY_DECISIONS);
export type PolicyDecisionKind = z.infer<typeof PolicyDecisionKind>;

/** The floor: three rules compiled into every org's policy set. No org policy can loosen them. */
export const FLOOR_RULES = {
  /** Agents never write to production. */
  agentProductionWrite: "floor.agent_production_write",
  /** An irreversible action an agent asks for needs two other principals' sign-off. */
  irreversibleTwoAgents: "floor.irreversible_two_agents",
  /** A change to auth, billing or secrets needs a person's approval. */
  sensitiveHumanApproval: "floor.sensitive_human_approval",
} as const;

/**
 * Why a decision came out as it did. A closed set: a caller can branch on it,
 * and a log line can carry it without free text.
 */
export const POLICY_REASON_CODES = [
  FLOOR_RULES.agentProductionWrite,
  FLOOR_RULES.irreversibleTwoAgents,
  FLOOR_RULES.sensitiveHumanApproval,
  /** The agent is paused, revoked or retired at the decision point (the kill switch, checked first). */
  "principal.inactive",
  /** The decision point does not know this agent in this org. */
  "principal.unknown",
  /** An org policy denied it. */
  "policy.denied",
  /** An org policy asks for approval. */
  "policy.requires_approval",
  /** Nothing restricts it. */
  "policy.allowed",
  /** The gateway could not get an answer in time, or got one it cannot read. Never sent by the decision point. */
  "policy.unavailable",
] as const;
export const PolicyReasonCode = z.enum(POLICY_REASON_CODES);
export type PolicyReasonCode = z.infer<typeof PolicyReasonCode>;

/** `sha256:` and 64 lowercase hex digits. */
export const Sha256Ref = z.string().regex(/^sha256:[0-9a-f]{64}$/);
/** A W3C trace id: 32 lowercase hex digits, not all zero. */
export const TraceId = z.string().regex(/^(?!0{32})[0-9a-f]{32}$/);

/** One hop of who is acting for whom, outermost (the accountable principal) first. */
export const DelegationHop = z.object({
  kind: z.enum(["person", "agent", "client"]),
  id: z.string().min(1).max(200),
});
export type DelegationHop = z.infer<typeof DelegationHop>;

export const PolicyPrincipal = z.object({
  kind: z.enum(["person", "agent"]),
  /** The person's user id, or the agent's `agt_…` id. */
  id: z.string().min(1).max(200),
  org: z.object({ id: z.string().min(1).max(200), slug: Slug }),
  /** The token's org role: owner, admin or member for a person, `agent` for an agent. */
  role: z.enum([...MemberRole.options, AGENT_ROLE]),
  scopes: z.array(z.string().min(1).max(100)).max(100),
  /** The chain the token records: for a person through an MCP client, the client; for a delegated token, each `act` hop. */
  delegation: z.array(DelegationHop).max(10),
});
export type PolicyPrincipal = z.infer<typeof PolicyPrincipal>;

export const PolicyAction = z.object({
  /** The app's manifest id. */
  app: Slug,
  /** The tool's name inside the app (not the federated `<app>_<tool>`). */
  tool: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
  /** The record the call acts on, when the manifest names the argument that holds it. */
  target: ObjectUrn.optional(),
  effect: PolicyEffect,
  /** True for destructive and external effects, and for any tool the manifest marks irreversible. */
  irreversible: z.boolean(),
  areas: z.array(SensitiveArea).max(SENSITIVE_AREAS.length),
  environment: PolicyEnvironment.optional(),
  /** False when the manifest says nothing about the tool, so the gateway assumed the worst (see `UNDECLARED_TOOL`). */
  declared: z.boolean(),
  /** SHA-256 of the canonical JSON of the arguments: what an approval is bound to. */
  argumentsHash: Sha256Ref,
});
export type PolicyAction = z.infer<typeof PolicyAction>;

export const PolicyContext = z.object({
  traceId: TraceId,
  /** When the gateway asked, ISO 8601. */
  at: z.string().datetime(),
});
export type PolicyContext = z.infer<typeof PolicyContext>;

export const PolicyRequest = z.object({
  version: z.literal(POLICY_VERSION),
  principal: PolicyPrincipal,
  action: PolicyAction,
  context: PolicyContext,
});
export type PolicyRequest = z.infer<typeof PolicyRequest>;

export const PolicyReason = z.object({
  code: PolicyReasonCode,
  /** The org policy that decided it, when one did. */
  policy: z.string().max(200).optional(),
  message: z.string().max(500).optional(),
});
export type PolicyReason = z.infer<typeof PolicyReason>;

/**
 * What must happen before the action may run. An approval is bound to the
 * arguments hash; the requester never approves its own request.
 */
export const ApprovalObligation = z.object({
  type: z.literal("approval"),
  /** The rule that asked for it. */
  reason: PolicyReasonCode,
  /** How many distinct principals must approve. */
  count: z.number().int().min(1).max(5),
  /** Who may approve. A person may always stand in for an agent; an agent never for a person. */
  approvers: z.array(z.enum(["person", "agent"])).min(1),
  /** A person approver must hold this role (owner counts as admin). */
  role: z.literal("admin").optional(),
  /** Agent approvers must hold different roles from each other. */
  distinctRoles: z.boolean(),
  excludeRequester: z.literal(true),
  argumentsHash: Sha256Ref,
});
export type ApprovalObligation = z.infer<typeof ApprovalObligation>;

export const PolicyObligation = z.discriminatedUnion("type", [ApprovalObligation]);
export type PolicyObligation = z.infer<typeof PolicyObligation>;

/** The ceilings a gateway holds a decision for, whatever the decision point says. Deny is never held longer than allow. */
export const POLICY_CACHE_CEILING_SECONDS = { allow: 10, deny: 5, require_approval: 0 } as const;

export const PolicyDecision = z
  .object({
    version: z.literal(POLICY_VERSION),
    decision: PolicyDecisionKind,
    reasons: z.array(PolicyReason).min(1).max(20),
    obligations: z.array(PolicyObligation).max(10),
    /** The decision's audit record at the decision point. */
    receipt: z.object({ id: z.string().min(1).max(100), at: z.string().datetime() }),
    traceId: TraceId,
    /** How long the gateway may reuse this answer for the identical request. Clamped by `POLICY_CACHE_CEILING_SECONDS`. */
    maxAgeSeconds: z.number().int().min(0).max(60),
  })
  .refine((d) => (d.decision === "require_approval") === d.obligations.length > 0, "obligations come with require_approval, and only with it");
export type PolicyDecision = z.infer<typeof PolicyDecision>;

/** What the gateway assumes about a tool its app's manifest does not declare: the worst, short of production. */
export const UNDECLARED_TOOL = { effect: "destructive", irreversible: true, areas: [] } as const satisfies {
  effect: PolicyEffect;
  irreversible: boolean;
  areas: readonly SensitiveArea[];
};

/** Effects that cannot be taken back. */
export function isIrreversibleEffect(effect: PolicyEffect): boolean {
  return effect === "destructive" || effect === "external";
}

/** A request is agent driven when an agent asks, or an agent sits anywhere in the chain it acts through. */
export function agentDriven(principal: Pick<PolicyPrincipal, "kind" | "delegation">): boolean {
  return principal.kind === "agent" || principal.delegation.some((h) => h.kind === "agent");
}

export interface FloorOutcome {
  decision: PolicyDecisionKind;
  reasons: PolicyReason[];
  obligations: ApprovalObligation[];
}

/**
 * The floor, as plain code: the reference the decision point's engine is
 * tested against, and what the gateway's in-memory adapter runs in tests.
 * Deny beats approval; every approval the floor asks for is listed.
 */
export function floorRules(req: Pick<PolicyRequest, "principal" | "action">): FloorOutcome {
  const { principal, action } = req;
  const agent = agentDriven(principal);
  const changes = action.effect !== "read";
  if (agent && changes && action.environment === "production") {
    return { decision: "deny", reasons: [{ code: FLOOR_RULES.agentProductionWrite }], obligations: [] };
  }
  const reasons: PolicyReason[] = [];
  const obligations: ApprovalObligation[] = [];
  if (agent && changes && action.irreversible) {
    reasons.push({ code: FLOOR_RULES.irreversibleTwoAgents });
    obligations.push({
      type: "approval",
      reason: FLOOR_RULES.irreversibleTwoAgents,
      count: 2,
      approvers: ["agent", "person"],
      distinctRoles: true,
      excludeRequester: true,
      argumentsHash: action.argumentsHash,
    });
  }
  if (changes && action.areas.length > 0) {
    reasons.push({ code: FLOOR_RULES.sensitiveHumanApproval });
    obligations.push({
      type: "approval",
      reason: FLOOR_RULES.sensitiveHumanApproval,
      count: 1,
      approvers: ["person"],
      role: "admin",
      distinctRoles: false,
      excludeRequester: true,
      argumentsHash: action.argumentsHash,
    });
  }
  if (obligations.length) return { decision: "require_approval", reasons, obligations };
  return { decision: "allow", reasons: [{ code: "policy.allowed" }], obligations: [] };
}

/** How strict a decision is: deny > require_approval > allow. */
export function strictness(d: PolicyDecisionKind): number {
  return d === "deny" ? 2 : d === "require_approval" ? 1 : 0;
}

/**
 * Canonical JSON for hashing arguments: object keys sorted at every depth, no
 * whitespace, arrays in order. Two calls with the same arguments in any key
 * order hash the same; anything else does not.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const s = JSON.stringify(value);
    // undefined, functions and symbols have no JSON form; they hash as null, as JSON.stringify drops them in arrays.
    return s === undefined ? "null" : s;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && typeof v !== "function" && typeof v !== "symbol")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * The policy facts an app declares for one of its MCP tools, in its manifest
 * (`mcp.tools`). Reviewed when an admin installs the app; the gateway reads
 * them from the installed manifest through Accounts' catalog, never from the
 * caller or from the app's runtime `tools/list`.
 */
export const ToolPolicyDeclaration = z.object({
  name: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
  effect: PolicyEffect,
  /** Mark a write that cannot be taken back (a merge to a protected branch, say). Destructive and external are always irreversible. */
  irreversible: z.boolean().optional(),
  areas: z.array(SensitiveArea).max(SENSITIVE_AREAS.length).optional(),
  /**
   * The environment the tool acts on: fixed, or read from one of its
   * arguments. An argument that is missing or holds another value counts as
   * production.
   */
  environment: z.union([PolicyEnvironment, z.object({ argument: z.string().min(1).max(64) })]).optional(),
  /** The argument holding the URN of the record the tool acts on. */
  target: z.object({ argument: z.string().min(1).max(64) }).optional(),
});
export type ToolPolicyDeclaration = z.infer<typeof ToolPolicyDeclaration>;

/** The pending result the gateway answers when a call needs approval. Nothing ran. */
export const PENDING_APPROVAL_META = "com.admetos/pending";
export const PendingApproval = z.object({
  status: z.literal("pending_approval"),
  tool: z.string(),
  reasons: z.array(PolicyReason).min(1),
  obligations: z.array(PolicyObligation).min(1),
  argumentsHash: Sha256Ref,
  receipt: z.object({ id: z.string(), at: z.string() }),
  traceId: TraceId,
  /** Where to follow it. Absent until the approval waitpoint exists; then the call is resumed from there. */
  approval: z.object({ id: z.string(), url: z.string().url(), expiresAt: z.string().datetime() }).optional(),
});
export type PendingApproval = z.infer<typeof PendingApproval>;
