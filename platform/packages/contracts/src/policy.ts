import { z } from "zod";
import { canonicalRecord } from "./canonical-record.js";
import { TeamId, TeamIds } from "./teams.js";
import { Scope } from "./scopes.js";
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
  /**
   * After an agent read untrusted output, an external, destructive, auth or
   * secrets call needs a person's approval unless a mandate covers it (ADR 0040).
   */
  untrustedInput: "taint.untrusted_input",
  /**
   * Taking back a call someone else made (ADR 0032, amended 2026-12-08): only
   * a person who is an org owner or admin, or who owns the agent, and only an
   * agent's call. Anyone else is refused.
   */
  undoForAnother: "floor.undo_for_another",
} as const;

/**
 * Why a decision came out as it did. A closed set: a caller can branch on it,
 * and a log line can carry it without free text.
 */
export const POLICY_REASON_CODES = [
  FLOOR_RULES.agentProductionWrite,
  FLOOR_RULES.irreversibleTwoAgents,
  FLOOR_RULES.sensitiveHumanApproval,
  FLOOR_RULES.untrustedInput,
  FLOOR_RULES.undoForAnother,
  /** A mandate covered the call and its budget was used (ADR 0040); the message names the mandate. */
  "mandate.applied",
  /** The request named a mandate that does not cover this call; the message names the limit that failed (ADR 0031 decision 7). */
  "mandate.unusable",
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
  /** A person's teams in the org, from their token's `org.teams` (ADR 0042). Absent: none, or an agent. A policy reads `principal in Team::"<id>"` from it. */
  teams: TeamIds.optional(),
});
export type PolicyPrincipal = z.infer<typeof PolicyPrincipal>;

/** Most facts one tool may declare. */
export const MAX_TOOL_FACTS = 8;
/** Most records or recipients one call may be declared to touch. */
export const MAX_DECLARED_CARDINALITY = 100_000;
/** A declared fact's name, as a policy reads it: `action.facts.<name>`. */
export const FactName = z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/);
/** The longest a fact's value may be, in bytes (ADR 0031 decision 2). */
export const MAX_FACT_BYTES = 256;
const FactCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** An app's opaque identifier as a fact: a template, a segment, a record id. */
export const FACT_ID_PATTERN = /^[A-Za-z0-9._~:-]{1,128}$/;
/** A lowercase domain name as a fact, without a trailing dot. */
export const FACT_DOMAIN_PATTERN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
/** An `enum` fact's value (the values a declaration lists match it too). */
export const FACT_ENUM_PATTERN = /^[A-Za-z0-9._~-]{1,64}$/;

/**
 * One declared fact as the gateway read it off a call (ADR 0031 decision 2):
 * its declared name and type, and one value of that type. The type travels
 * with the value because the decision point holds no declarations. Never
 * free text, and at most `MAX_FACT_BYTES`.
 */
export const CallFact = z.discriminatedUnion("type", [
  z.object({ name: FactName, type: z.literal("urn"), value: ObjectUrn }),
  z.object({ name: FactName, type: z.literal("id"), value: z.string().regex(FACT_ID_PATTERN) }),
  z.object({ name: FactName, type: z.literal("domain"), value: z.string().regex(FACT_DOMAIN_PATTERN) }),
  z.object({ name: FactName, type: z.literal("count"), value: FactCount }),
  z.object({ name: FactName, type: z.literal("amount"), value: FactCount }),
  z.object({ name: FactName, type: z.literal("enum"), value: z.string().regex(FACT_ENUM_PATTERN) }),
]);
export type CallFact = z.infer<typeof CallFact>;
/** The declared facts of one call, each named once. */
export const CallFacts = z
  .array(CallFact)
  .max(MAX_TOOL_FACTS)
  .refine((fs) => new Set(fs.map((f) => f.name)).size === fs.length, "each fact once");
export type CallFacts = z.infer<typeof CallFacts>;
/**
 * How many records one call changes and how many recipients it reaches, read
 * from the tool's declared cardinality (ADR 0031 decision 5). A count the
 * gateway could not read is left out, and a reader that needs it fails
 * closed.
 */
export const CallCardinality = z.object({
  records: z.number().int().min(0).max(MAX_DECLARED_CARDINALITY).optional(),
  recipients: z.number().int().min(0).max(MAX_DECLARED_CARDINALITY).optional(),
});
export type CallCardinality = z.infer<typeof CallCardinality>;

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
  /**
   * The tool's declared facts, read from this call's arguments (ADR 0031
   * decision 2). For the decision point and the org's own receipts and audit
   * only: never onto an event, never to another app. Absent or partial when
   * the tool declares none or an argument does not hold one; a policy that
   * needs a missing fact fails closed.
   */
  facts: CallFacts.optional(),
  /** How many records and recipients this call touches, from the tool's declared cardinality. Never on a read. */
  cardinality: CallCardinality.optional(),
});
export type PolicyAction = z.infer<typeof PolicyAction>;

/** A mandate's id (ADR 0031 decision 1): `mnd_` and 26 lowercase base-36 characters. */
export const MandateId = z.string().regex(/^mnd_[0-9a-z]{26}$/);
export type MandateId = z.infer<typeof MandateId>;
/** Where an agent names its mandate on a `tools/call`: `params._meta["com.admetos/mandate"]` (ADR 0040). */
export const MANDATE_META = "com.admetos/mandate";

/** How long a taint label lasts when the org has not set its own window (ADR 0040). */
export const TAINT_DEFAULT_WINDOW_SECONDS = 900;
/** The shortest and longest window an org may set. The gateway keeps a label for the longest. */
export const TAINT_MIN_WINDOW_SECONDS = 60;
export const TAINT_MAX_WINDOW_SECONDS = 86_400;

/**
 * The taint label (ADR 0040): the last time the gateway returned output from a
 * tool whose declaration does not say `output: "trusted"` to this principal
 * chain, and which tool it was. Set by the gateway alone; nothing the caller
 * or the model sends can set or clear it.
 */
export const TaintLabel = z.object({
  since: z.string().datetime(),
  app: Slug,
  tool: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
});
export type TaintLabel = z.infer<typeof TaintLabel>;

/**
 * Where a caller says it already holds untrusted input the gateway never saw
 * (ADR 0071): `params._meta[UNTRUSTED_INPUT_META]`, a `TaintLabel`. The
 * gateway records it as if it had returned that input itself. It can only add
 * a label, never clear or shorten one, so it is safe to accept from anyone;
 * the agent layer sends it on every call of a turn that read a person's reply.
 */
export const UNTRUSTED_INPUT_META = "com.admetos/untrusted-input";

/**
 * Where the gateway tells a caller that a tool's answer is untrusted output
 * (ADR 0040, ADR 0077): `result._meta[UNTRUSTED_OUTPUT_META]`, the taint label
 * it recorded for the chain when it returned the answer. Set by the gateway
 * alone on every answer from a tool not declared `output: "trusted"`; a value
 * an app put there is removed first. A caller that keeps what it read (a
 * resident's memory, a proposed skill) carries the label forward with it.
 */
export const UNTRUSTED_OUTPUT_META = "com.admetos/untrusted-output";

export const PolicyContext = z.object({
  traceId: TraceId,
  /** When the gateway asked, ISO 8601. */
  at: z.string().datetime(),
  /**
   * The held call this request re-checks before it runs (ADR 0026), so the
   * decision point's receipt names the approval. It changes nothing about the
   * decision: an approved call runs only if the fresh decision allows it, or
   * asks for approvals the recorded votes already satisfy.
   */
  approval: z
    .string()
    .regex(/^apr_[0-9a-z]{26}$/)
    .optional(),
  /**
   * The mandate the agent named for this call (ADR 0031 decision 5, ADR 0040).
   * Only a claim: the decision point checks the grantee, scope, expiry and
   * budget, and a mandate that does not cover the call changes nothing.
   */
  mandate: MandateId.optional(),
  /** The principal chain's taint label, when it has one (ADR 0040). */
  taint: TaintLabel.optional(),
  /**
   * This call takes back a journaled call (ADR 0032): the journal entry and
   * the principal that made it. Set by the gateway on every inverse
   * `admetos_undo` runs. When that principal is not this request's, the
   * floor's `undoForAnother` decides who may.
   */
  compensates: z
    .object({
      call: z.string().regex(/^jrn_[0-9a-z]{26}$/),
      principal: z.object({ kind: z.enum(["person", "agent"]), id: z.string().min(1).max(200) }),
    })
    .optional(),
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
  /**
   * Only people in this team may approve (ADR 0044): `count` distinct members
   * of it, the requester and its chain excluded. An agent never counts toward
   * a team's approval. Absent: anyone `approvers` and `role` allow.
   */
  team: TeamId.optional(),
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

/**
 * Whether the context's taint label is inside the window: from the label's
 * `since` to `since + windowSeconds`, measured at the request's `at`. A label
 * dated after the request (clock skew) counts as tainted.
 */
export function isTainted(context: Pick<PolicyContext, "at" | "taint">, windowSeconds: number = TAINT_DEFAULT_WINDOW_SECONDS): boolean {
  if (!context.taint) return false;
  const window = Math.min(Math.max(windowSeconds, TAINT_MIN_WINDOW_SECONDS), TAINT_MAX_WINDOW_SECONDS);
  const age = Date.parse(context.at) - Date.parse(context.taint.since);
  return !(age >= window * 1000);
}

/** What the floor is told about a request beyond its principal and action: decided by the decision point, never by the caller. */
export interface FloorSituation {
  /** The principal chain read untrusted output inside the org's window (`isTainted`). */
  tainted?: boolean;
  /** A mandate covers this call and its budget was consumed (ADR 0031 decisions 5 and 6). */
  mandate?: boolean;
  /** The principal owns the agent whose call this takes back (`context.compensates`), as the agent authority records it. */
  ownsAgent?: boolean;
}

/** Areas no mandate ever covers (ADR 0031 decision 6), and that the taint rule holds whatever the effect. */
export const CREDENTIAL_AREAS = ["auth", "secrets"] as const satisfies readonly SensitiveArea[];

/** Whether the taint rule reaches this action: an external or destructive effect, or the auth or secrets area. */
export function taintReaches(action: Pick<PolicyAction, "effect" | "areas">): boolean {
  return action.effect === "external" || action.effect === "destructive" || action.areas.some((a) => (CREDENTIAL_AREAS as readonly string[]).includes(a));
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
export function floorRules(req: Pick<PolicyRequest, "principal" | "action"> & { context?: { compensates?: PolicyContext["compensates"] } & Record<string, unknown> }, situation: FloorSituation = {}): FloorOutcome {
  const { principal, action } = req;
  // Someone else's call is taken back only by an owner or admin, or the agent's owner, and only an agent's.
  const of = req.context?.compensates?.principal;
  if (of && !(of.kind === principal.kind && of.id === principal.id)) {
    const may = principal.kind === "person" && of.kind === "agent" && (principal.role === "owner" || principal.role === "admin" || situation.ownsAgent === true);
    if (!may) return { decision: "deny", reasons: [{ code: FLOOR_RULES.undoForAnother }], obligations: [] };
  }
  // A mandate never covers a credential tool (ADR 0031 decision 6), whatever the caller claims.
  const mandate = situation.mandate === true && !action.areas.some((a) => (CREDENTIAL_AREAS as readonly string[]).includes(a));
  const agent = agentDriven(principal);
  const changes = action.effect !== "read";
  if (agent && changes && action.environment === "production") {
    return { decision: "deny", reasons: [{ code: FLOOR_RULES.agentProductionWrite }], obligations: [] };
  }
  const reasons: PolicyReason[] = [];
  const obligations: ApprovalObligation[] = [];
  if (agent && changes && action.irreversible && !mandate) {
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
  if (agent && situation.tainted === true && !mandate && taintReaches(action)) {
    reasons.push({ code: FLOOR_RULES.untrustedInput });
    obligations.push({
      type: "approval",
      reason: FLOOR_RULES.untrustedInput,
      count: 1,
      approvers: ["person"],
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
  return canonicalRecord(value, canonicalJson);
}

/** A tool's name inside its app, as `tools/list` gives it. */
export const ToolName = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
/** The name of one of a tool's top-level arguments (a property of its input schema). */
export const ToolArgument = z.string().min(1).max(64);

/**
 * The types a declared fact may have, closed so that a fact is never free
 * text: a record's URN, an app's opaque identifier (a template, a segment),
 * a domain name, a count, an amount (credits or minor units), or one of a
 * listed set of values.
 */
export const FACT_TYPES = ["urn", "id", "domain", "count", "amount", "enum"] as const;
export const FactType = z.enum(FACT_TYPES);
export type FactType = z.infer<typeof FactType>;

/**
 * A named argument value the policy point may read for a call (frontier F1,
 * ADR 0031): `recipientDomain` from the argument `to`, typed `domain`.
 * Declared facts go to the decision point (Govern) and into the org's own
 * receipts and audit, and nowhere else: never to another app. A value an app
 * would not show its workspace's policy is not declared.
 */
export const ToolFact = z
  .object({
    name: FactName,
    argument: ToolArgument,
    type: FactType,
    /** The values an `enum` fact may take; only with `enum`. */
    values: z
      .array(z.string().regex(/^[A-Za-z0-9._~-]{1,64}$/))
      .min(1)
      .max(50)
      .optional(),
  })
  .refine((f) => (f.type === "enum") === (f.values !== undefined), "values come with type enum, and only with it");
export type ToolFact = z.infer<typeof ToolFact>;

/**
 * How many a call touches: a fixed number, or read from an argument (the
 * length of an array, or the value of an integer), at most `max` when given.
 */
export const CardinalitySource = z.union([
  z.number().int().min(1).max(MAX_DECLARED_CARDINALITY),
  z.object({ argument: ToolArgument, max: z.number().int().min(1).max(MAX_DECLARED_CARDINALITY).optional() }),
]);
export type CardinalitySource = z.infer<typeof CardinalitySource>;
/**
 * How many records a call changes and how many recipients it reaches
 * (frontier F5). Absent: one record per call, and recipients unknown.
 */
export const ToolCardinality = z
  .object({ records: CardinalitySource.optional(), recipients: CardinalitySource.optional() })
  .refine((c) => c.records !== undefined || c.recipients !== undefined, "name records, recipients or both");
export type ToolCardinality = z.infer<typeof ToolCardinality>;

/**
 * A JSON pointer (RFC 6901) into the original call: `/arguments/...` or
 * `/result/...`, such as `/result/id` or `/arguments/taskId`.
 */
export const CallPointer = z
  .string()
  .max(200)
  .regex(/^\/(arguments|result)(\/([^~/]|~[01])*)*$/, "a JSON pointer under /arguments or /result");

/**
 * Another tool of the same app, called with arguments built from the
 * original call: each of its parameters maps to a pointer into that call.
 */
export const ToolCallTemplate = z.object({
  tool: ToolName,
  arguments: z.record(ToolArgument, CallPointer).refine((a) => Object.keys(a).length <= 20, "at most 20 arguments"),
});
export type ToolCallTemplate = z.infer<typeof ToolCallTemplate>;

/**
 * How a call is taken back (ADR 0032): an inverse tool of the same app with
 * its arguments mapped from the call, `none` (it cannot be), or `manual` (a
 * person must). Absent: not said, which counts as `none`.
 *
 * The inverse runs as the principal that made the call and as no one else
 * (ADR 0032, amended 2026-12-08). One declaration covers every principal an
 * app serves the tool to, and an app may serve the inverse to some of them
 * only (an agent can delete a task, a person through their assistant cannot):
 * for a principal the app does not serve the inverse tool to, the step is
 * `manual`. See `compensationFor`.
 */
/**
 * How a call's record is read back (ADR 0032 decision 5): a `read` tool of
 * the same app, called with arguments from the call, and which fields of its
 * result the call wrote. `fields` maps a pointer into the observing tool's
 * result (`/result/...`) to a pointer into the original call (what it wrote
 * there). Absent, the call wrote its own arguments: each argument is compared
 * with the same name at the top of the observed result, when it is there.
 */
export const ObservedPointer = z
  .string()
  .max(512)
  .regex(/^\/result(\/([^~/]|~[01])*)*$/, "a JSON pointer under /result");
export const ToolObserve = ToolCallTemplate.extend({
  fields: z
    .record(ObservedPointer, CallPointer)
    .refine((f) => Object.keys(f).length >= 1 && Object.keys(f).length <= 20, "1 to 20 fields")
    .optional(),
  /**
   * `etag`: the app answers the observing read with the record's version tag
   * (`ETAG_META` on its result) and honours it on the inverse
   * (`IF_MATCH_META` on the call): when the record has moved since the read,
   * it runs nothing and answers `precondition_failed`. That closes the gap
   * between the check and the inverse. Declare it only for an app that
   * really does both: one that ignores the tag leaves the gap as it was.
   */
  precondition: z.literal("etag").optional(),
});
export type ToolObserve = z.infer<typeof ToolObserve>;

/** One field a call wrote: where the observing tool's result shows it, its value as the call left it, and whether a record without it has changed. */
export interface WrittenField {
  at: string;
  value: unknown;
  required: boolean;
}

/**
 * What a call left behind, field by field, for the check before it is taken
 * back (ADR 0032 decision 5): the declared `fields` read from the call (a
 * pointer the call does not answer was not written and is left out), or
 * else each of its arguments. Only these are ever compared; everything else
 * about the record may change without making the call's inverse unsafe.
 */
/**
 * The first declared field the call's own answer should have given and did
 * not, or undefined. A field taken from an argument the caller left out was
 * not written and is skipped; one taken from the result must be there, or the
 * check would quietly compare less than the declaration says, so the gateway
 * treats the call as `unresolved` instead.
 */
export function missingWrittenField(observe: ToolObserve, call: { arguments: Record<string, unknown>; result?: unknown }): string | undefined {
  for (const from of Object.values(observe.fields ?? {})) {
    if (from.startsWith("/result") && readCallPointer(from, call) === undefined) return from;
  }
  return undefined;
}

export function writtenFields(observe: ToolObserve, call: { arguments: Record<string, unknown>; result?: unknown }): WrittenField[] {
  if (observe.fields) {
    const out: WrittenField[] = [];
    for (const [at, from] of Object.entries(observe.fields)) {
      const value = readCallPointer(from, call);
      if (value !== undefined) out.push({ at, value, required: true });
    }
    return out;
  }
  return Object.entries(call.arguments)
    .filter(([, v]) => v !== undefined)
    .map(([k, value]) => ({ at: `/result/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, value, required: false }));
}

/** A field's value in an observing tool's result (its `structuredContent`), or undefined. */
export function observedValue(at: string, observed: unknown): unknown {
  return readCallPointer(at, { arguments: {}, result: observed });
}

/**
 * The fields of `written` the observed record no longer holds as the call
 * left them, as pointers: empty when the record is untouched in every field
 * the call wrote. `same` compares one field (canonical JSON, or hashes of it).
 */
export function changedFields<T extends { at: string; required: boolean }>(written: readonly T[], observed: unknown, same: (field: T, now: unknown) => boolean): string[] {
  const changed: string[] = [];
  for (const f of written) {
    const now = observedValue(f.at, observed);
    if (now === undefined) {
      if (f.required) changed.push(f.at);
      continue;
    }
    if (!same(f, now)) changed.push(f.at);
  }
  return changed;
}

export const ToolCompensation = z.union([z.enum(["none", "manual"]), ToolCallTemplate]);
export type ToolCompensation = z.infer<typeof ToolCompensation>;

/** Where an app names the version tag of the record a read answered (an HTTP entity tag, strong only), on that read's result (ADR 0032). */
export const ETAG_META = "com.admetos/etag";
/** Where the gateway asks an app to run a call only if the record still has this version tag, on the call (ADR 0032). The app answers `precondition_failed` and runs nothing when it does not. */
export const IF_MATCH_META = "com.admetos/if-match";

/** A strong HTTP entity tag (RFC 9110 section 8.8.3), short enough to carry. A weak tag never matches `If-Match`, so it is never sent. */
export function strongEtag(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 256 && /^"[\x21\x23-\x7e]*"$/.test(value) ? value : undefined;
}

/** Where the gateway puts the compensating call it built for a call, on that call's result. Set only by the gateway. */
export const COMPENSATION_META = "com.admetos/compensation";
/** Where the gateway names the journal entry it wrote for a call (ADR 0032, decision 3): the id `admetos_undo` takes. Set only by the gateway. */
export const JOURNAL_META = "com.admetos/journal";

/** A compensating call with its arguments filled in from the original call. */
export interface BuiltToolCall {
  tool: string;
  arguments: Record<string, unknown>;
}

/**
 * Read one `CallPointer` against a call (RFC 6901): `/arguments/...` against
 * its arguments, `/result/...` against its result, which for an MCP call is
 * the result's `structuredContent`. Only own properties and array indexes are
 * followed. Undefined when the pointer names nothing.
 */
export function readCallPointer(pointer: string, call: { arguments: Record<string, unknown>; result?: unknown }): unknown {
  if (!CallPointer.safeParse(pointer).success) return undefined;
  const [, root, ...rest] = pointer.split("/");
  let at: unknown = root === "arguments" ? call.arguments : call.result;
  for (const raw of rest) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(at)) {
      if (!/^(0|[1-9][0-9]*)$/.test(key)) return undefined;
      at = at[Number(key)];
    } else if (at !== null && typeof at === "object" && Object.prototype.hasOwnProperty.call(at, key)) {
      at = (at as Record<string, unknown>)[key];
    } else {
      return undefined;
    }
  }
  return at;
}

/**
 * Build the call that takes a call back (ADR 0032, decision 3): every
 * argument of the inverse read through its pointer from the original call's
 * arguments or result. If any pointer names nothing (the result had no such
 * field, or the call failed), nothing is built and the pointer is named, so
 * the step is reported as needing a person rather than run half-filled.
 */
export function buildCompensatingCall(
  template: ToolCallTemplate,
  call: { arguments: Record<string, unknown>; result?: unknown },
): { ok: true; call: BuiltToolCall } | { ok: false; unresolved: string } {
  const args: Record<string, unknown> = {};
  for (const [name, pointer] of Object.entries(template.arguments)) {
    const v = readCallPointer(pointer, call);
    if (v === undefined || v === null) return { ok: false, unresolved: pointer };
    args[name] = v;
  }
  return { ok: true, call: { tool: template.tool, arguments: args } };
}

/**
 * How one principal's call to a tool is taken back: by the inverse tool
 * (`inverse`), by a person (`manual`), or not at all (`none`). `served` says
 * whether the app serves a tool to the principal that made the call (what
 * its `tools/list` answers that principal). An inverse the principal is not
 * served is `manual`: it is never run as anyone else, and a person must take
 * the call back. Not declared is `none`.
 */
export function compensationFor(d: Pick<ToolPolicyDeclaration, "effect" | "compensation"> | undefined, served: (tool: string) => boolean): "inverse" | "manual" | "none" {
  const c = d?.compensation;
  if (!d || d.effect === "read" || c === undefined || c === "none") return "none";
  if (c === "manual") return "manual";
  return served(c.tool) ? "inverse" : "manual";
}

/**
 * The header the gateway sets on a `tools/call` it lets through to an app:
 * the policy receipt id of the decision that allowed it (ADR 0025), so the
 * app can name the receipt on what it records about the call, a claim's
 * `receiptId` above all (ADR 0030). It is a reference for the record, never
 * a credential: an app checks its shape and never authorizes anything on
 * it. Absent on a call the gateway did not decide (a direct call to the app).
 */
export const RECEIPT_ID_HEADER = "admetos-receipt-id";
/** A receipt id as the header carries it. */
export const ReceiptId = z.string().regex(/^[A-Za-z0-9._~:-]{1,100}$/);

/**
 * Whether a tool's output may carry content from outside the workspace's
 * people and agents (an email body, a web page, a form answer, an inbound
 * text): `untrusted`, or `trusted`. Absent: not said, which a reader treats
 * no better than `untrusted` (frontier F9).
 */
export const TOOL_OUTPUTS = ["trusted", "untrusted"] as const;
export const ToolOutput = z.enum(TOOL_OUTPUTS);
export type ToolOutput = z.infer<typeof ToolOutput>;

/** An installed tool's minimum scopes and permitted kinds of caller. All
 * listed scopes are required. An empty actor intersection means deny. */
const uniqueGrant = (a: readonly string[]) => new Set(a).size === a.length;
export const ToolAccess = z.object({
  scopes: z.array(Scope).min(1).max(Scope.options.length).refine(uniqueGrant),
  principals: z.array(z.enum(["person", "agent"])).max(2).refine(uniqueGrant),
  /** Restrict the person branch only. Agents never inherit a person's role. */
  personRoles: z.array(MemberRole).min(1).max(MemberRole.options.length).refine(uniqueGrant).optional(),
}).strict().refine(a => !a.personRoles || a.principals.includes("person"));
export type ToolAccess = z.infer<typeof ToolAccess>;

/** A workspace editor (no principal) sees the union. A team editor
 * ("people") sees the union of person roles. Neither issues authority.
 * Every live person or agent path passes the verified kind and role. */
export function admitsTool(
  t: { access?: ToolAccess }, scopes: readonly string[], principal?: "person" | "agent" | "people", role?: string | null,
) {
  if (!t.access) return true; // Legacy installations also depend on the live product's _meta.
  const { principals, personRoles } = t.access;
  if (!principals.length || (principal !== undefined && !principals.includes(principal === "people" ? "person" : principal))) return false;
  if (principal === "person" && personRoles && !personRoles.some(r => r === role)) return false;
  return t.access.scopes.every(s => scopes.includes(s));
}

/** Both restrictions apply. Adding a required scope narrows acceptance. */
function effectiveAccess(a?: ToolAccess, b?: ToolAccess): ToolAccess | undefined {
  if (!a || !b) return a ?? b;
  const roles = a.personRoles && b.personRoles ? a.personRoles.filter(r => b.personRoles!.includes(r)) : a.personRoles ?? b.personRoles;
  // Disjoint person restrictions remove only that branch, including
  // when two independently reviewed policies still admit agents.
  const principals = a.principals.filter(p => b.principals.includes(p) && !(p === "person" && roles?.length === 0)).sort();
  return {
    scopes: [...new Set([...a.scopes, ...b.scopes])].sort(), principals,
    ...(roles && principals.includes("person") ? { personRoles: [...roles].sort() } : {}),
  };
}

export const McpReadTicket = z.enum(["single-use", "fixed-single-use"]);
export type McpReadTicket = z.infer<typeof McpReadTicket>;

/**
 * The policy facts an app declares for one of its MCP tools, in its manifest
 * (`mcp.tools`). Reviewed when an admin installs the app; the gateway reads
 * them from the installed manifest through Accounts' catalog, never from the
 * caller or from the app's runtime `tools/list`.
 *
 * `facts`, `cardinality`, `compensation`, `observe` and `output` are
 * optional. The gateway sends a call's `facts` and `cardinality` in the
 * policy request (ADR 0031 decision 2, `callFacts`, `callCardinality`), and
 * labels the caller after any tool whose `output` is not `trusted` answers
 * (ADR 0040, `toolOutput`); `compensation` and `observe` are read when a call
 * is journaled and taken back (ADR 0032). Leaving any of them out
 * changes nothing about how a call is checked (ADR 0025: what is not
 * declared is checked strictly).
 */
export const ToolPolicyDeclaration = z.object({
  name: ToolName,
  access: ToolAccess.optional(),
  /** Product minimum for gateway-issued reads. A separate control
   * determines how many distinct tickets the issuer may mint. */
  readTicket: McpReadTicket.optional(),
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
  target: z.object({ argument: ToolArgument }).optional(),
  /** How many records and recipients a call touches. Only on a tool that changes something. */
  cardinality: ToolCardinality.optional(),
  /** Argument values the policy point may read, each named and typed. */
  facts: z.array(ToolFact).max(MAX_TOOL_FACTS).optional(),
  /** How a call is taken back. Only on a tool that changes something. */
  compensation: ToolCompensation.optional(),
  /** A `read` tool of the same app that shows the record's current state, called with arguments from the call, and the fields the call wrote. */
  observe: ToolObserve.optional(),
  output: ToolOutput.optional(),
  /**
   * The tool's answer carries a credential issued to or for its caller (a
   * checkout token, a key it minted): the gateway passes the answer on
   * without scrubbing it (ADR 0075). Only ever said, never guessed; kept on a
   * pinned tool only while the pin and the app both say it.
   */
  credential: z.literal(true).optional(),
});
export type ToolPolicyDeclaration = z.infer<typeof ToolPolicyDeclaration>;

/** Use only with verified issuer state or a fully checked signed call.
 * A fixed proof alone says nothing about product replay protection. */
export function admitsReadTicket(required: ToolPolicyDeclaration["readTicket"], singleUse: boolean, fixed: boolean) {
  return required === undefined || (singleUse === true &&
    (required === "single-use" || (required === "fixed-single-use" && fixed === true)));
}

function stricterTicket(a: ToolPolicyDeclaration["readTicket"], b: ToolPolicyDeclaration["readTicket"]) {
  return a === "fixed-single-use" || b === "fixed-single-use" ? "fixed-single-use" as const : a ?? b;
}

/** Whether a tool's answer passes the gateway unscrubbed: only when its declaration says it returns a credential (ADR 0075). */
export function returnsCredential(d: Pick<ToolPolicyDeclaration, "credential"> | undefined): boolean {
  return d?.credential === true;
}

/** The common effect floor for a read-only connection preset and a single
 * read request. The caller must still clear live scope, principal, policy
 * and product checks. No annotation or spelling of a tool name is evidence. */
export function isMcpRead(d: ToolPolicyDeclaration | undefined): boolean {
  return d?.effect === "read" && !d.irreversible && !returnsCredential(d) && !d.areas?.includes("secrets");
}

/** Argument names a declaration reads, with the field that reads each: what conformance holds against the tool's input schema. */
export function declaredArguments(d: ToolPolicyDeclaration): { field: string; argument: string }[] {
  const out: { field: string; argument: string }[] = [];
  if (d.environment && typeof d.environment === "object") out.push({ field: "environment", argument: d.environment.argument });
  if (d.target) out.push({ field: "target", argument: d.target.argument });
  for (const k of ["records", "recipients"] as const) {
    const c = d.cardinality?.[k];
    if (c !== undefined && typeof c === "object") out.push({ field: `cardinality.${k}`, argument: c.argument });
  }
  for (const f of d.facts ?? []) out.push({ field: `facts.${f.name}`, argument: f.argument });
  for (const [field, t] of [["compensation", d.compensation], ["observe", d.observe]] as const) {
    if (!t || typeof t !== "object") continue;
    for (const [param, pointer] of Object.entries(t.arguments)) {
      const m = /^\/arguments\/([^/]+)/.exec(pointer);
      if (m) out.push({ field: `${field}.arguments.${param}`, argument: m[1]!.replace(/~1/g, "/").replace(/~0/g, "~") });
    }
  }
  for (const [at, pointer] of Object.entries(d.observe?.fields ?? {})) {
    const m = /^\/arguments\/([^/]+)/.exec(pointer);
    if (m) out.push({ field: `observe.fields.${at}`, argument: m[1]!.replace(/~1/g, "/").replace(/~0/g, "~") });
  }
  return out;
}

/** One argument value as a fact of `f`'s type, or undefined: a domain may also be read from an email address. */
function factScalar(f: ToolFact, v: unknown): string | number | undefined {
  if (f.type === "count" || f.type === "amount") return Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined;
  if (typeof v !== "string") return undefined;
  if (f.type === "urn") return ObjectUrn.safeParse(v).success ? v : undefined;
  if (f.type === "id") return FACT_ID_PATTERN.test(v) ? v : undefined;
  if (f.type === "enum") return f.values?.includes(v) ? v : undefined;
  const host = (v.includes("@") ? v.slice(v.lastIndexOf("@") + 1) : v).trim().toLowerCase().replace(/\.$/, "");
  return FACT_DOMAIN_PATTERN.test(host) ? host : undefined;
}

/**
 * One fact of a call, or undefined. A fact has one value for the call: an
 * argument holding a list gives one only when every item gives the same
 * value (every recipient in one domain), since a policy checking "this
 * domain" must not pass a call that also reaches another.
 */
function callFact(f: ToolFact, v: unknown): CallFact | undefined {
  const items = Array.isArray(v) ? v : [v];
  const values = items.map((x) => factScalar(f, x));
  if (!items.length || values.some((x) => x === undefined) || new Set(values).size !== 1) return undefined;
  const parsed = CallFact.safeParse({ name: f.name, type: f.type, value: values[0] });
  return parsed.success && new TextEncoder().encode(String(parsed.data.value)).length <= MAX_FACT_BYTES ? parsed.data : undefined;
}

/**
 * The declared facts of one call (ADR 0031 decision 2): each fact the
 * declaration names, read from its top-level argument and kept only when it
 * holds one value of the fact's type. A missing, ill-typed or mixed value is
 * left out rather than guessed, so a policy that needs it fails closed. Read
 * from the effective declaration, so only facts an org admin approved leave
 * the gateway.
 */
export function callFacts(d: ToolPolicyDeclaration | undefined, args: Record<string, unknown>): CallFacts | undefined {
  const out = (d?.facts ?? []).map((f) => callFact(f, args[f.argument])).filter((f): f is CallFact => f !== undefined);
  return out.length ? out : undefined;
}

/** A count read from a cardinality source: the fixed number, an array's length, or an integer's value, never above `max`. */
function cardinalityOf(c: CardinalitySource, args: Record<string, unknown>): number | undefined {
  if (typeof c === "number") return c;
  const v = args[c.argument];
  const n = Array.isArray(v) ? v.length : Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined;
  return n !== undefined && n <= (c.max ?? MAX_DECLARED_CARDINALITY) ? n : undefined;
}

/**
 * How many records and recipients one call touches, from the tool's declared
 * cardinality. A tool that changes something and declares no records changes
 * one per call; recipients are only ever what the tool declares. A count the
 * arguments do not hold, or one over its `max`, is left out. Nothing for a
 * read, or an undeclared tool.
 */
export function callCardinality(d: ToolPolicyDeclaration | undefined, args: Record<string, unknown>): CallCardinality | undefined {
  if (!d || d.effect === "read") return undefined;
  const records = d.cardinality?.records === undefined ? 1 : cardinalityOf(d.cardinality.records, args);
  const recipients = d.cardinality?.recipients === undefined ? undefined : cardinalityOf(d.cardinality.recipients, args);
  const out: CallCardinality = { ...(records !== undefined ? { records } : {}), ...(recipients !== undefined ? { recipients } : {}) };
  return Object.keys(out).length ? out : undefined;
}

/**
 * What is wrong with the tools' declarations taken together, beyond each
 * one's own shape: facts named twice, call shapes on a read, recipients on a
 * tool that sends nothing out, and inverse or observing tools that are not
 * in the same manifest or have the wrong effect.
 */
export function toolDeclarationProblems(tools: readonly ToolPolicyDeclaration[]): string[] {
  const problems: string[] = [];
  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const d of tools) {
    const at = `mcp.tools.${d.name}`;
    if (d.readTicket && (!isMcpRead(d) || !d.access?.principals.length)) {
      problems.push(`${at}.readTicket: requires a read with explicit access`);
    }
    const names = (d.facts ?? []).map((f) => f.name);
    if (new Set(names).size !== names.length) problems.push(`${at}.facts: each name once`);
    if (d.effect === "read") {
      for (const field of ["cardinality", "compensation"] as const) if (d[field] !== undefined) problems.push(`${at}.${field}: a read changes nothing`);
    }
    if (d.cardinality?.recipients !== undefined && d.effect !== "external") problems.push(`${at}.cardinality.recipients: only a tool whose effect is external reaches recipients`);
    for (const k of ["records", "recipients"] as const) {
      const c = d.cardinality?.[k];
      if (c !== undefined && typeof c === "object" && c.argument === d.target?.argument) problems.push(`${at}.cardinality.${k}: reads the target argument, which holds one record`);
    }
    if (d.compensation && typeof d.compensation === "object") {
      const inverse = byName.get(d.compensation.tool);
      if (!inverse) problems.push(`${at}.compensation: ${d.compensation.tool} is not in mcp.tools`);
      else if (inverse.effect === "read") problems.push(`${at}.compensation: ${d.compensation.tool} is a read and changes nothing back`);
      else if (inverse.effect === "external") problems.push(`${at}.compensation: ${d.compensation.tool} is external; taking a call back must stay inside the app`);
    }
    if (d.observe) {
      const reader = byName.get(d.observe.tool);
      if (!reader) problems.push(`${at}.observe: ${d.observe.tool} is not in mcp.tools`);
      else if (reader.effect !== "read") problems.push(`${at}.observe: ${d.observe.tool} is ${reader.effect}, not read`);
    }
  }
  return problems;
}

/** The pending result the gateway answers when a call needs approval. Nothing ran. */
export const PENDING_APPROVAL_META = "com.admetos/pending";
export const PendingApproval = z.object({
  status: z.literal("pending_approval"),
  /** Only the original private host can inspect and resume this hold. */
  requiresApprovalCheck: z.literal(true).optional(),
  tool: z.string(),
  reasons: z.array(PolicyReason).min(1),
  obligations: z.array(PolicyObligation).min(1),
  argumentsHash: Sha256Ref,
  receipt: z.object({ id: z.string(), at: z.string() }),
  traceId: TraceId,
  /**
   * The held call (ADR 0026): its handle, where to follow it, and when it
   * lapses. Absent when the call could not be held (its arguments are over
   * `MAX_HELD_ARGUMENTS_BYTES`); then nothing waits and the caller asks again
   * some other way.
   */
  approval: z.object({ id: z.string(), url: z.string().url(), expiresAt: z.string().datetime() }).optional(),
});
export type PendingApproval = z.infer<typeof PendingApproval>;

// ---- Pinned tool declarations (ADR 0026) ----------------------------------

/**
 * How much a declaration's effect alone lets through, least checked first.
 * `destructive` and `external` share a rank: neither is stricter than the
 * other, so a move between them is never a tightening.
 */
const EFFECT_RANK: Record<PolicyEffect, number> = { read: 0, write: 1, destructive: 2, external: 2 };

function declaredIrreversible(d: ToolPolicyDeclaration): boolean {
  return isIrreversibleEffect(d.effect) || d.irreversible === true;
}

function sameJson(a: unknown, b: unknown): boolean {
  return canonicalJson(a ?? null) === canonicalJson(b ?? null);
}

/** The facts of `next` that `pinned` also declares, exactly: a fact only reaches policy once an admin approved it. */
function pinnedFacts(pinned: ToolPolicyDeclaration, next: ToolPolicyDeclaration | undefined): ToolFact[] {
  return (pinned.facts ?? []).filter((f) => (next?.facts ?? []).some((n) => sameJson(f, n)));
}

/** A tool's output as it counts: not said, or no declaration at all, is untrusted. */
export function toolOutput(d: ToolPolicyDeclaration | undefined): ToolOutput {
  return d?.output ?? "untrusted";
}
const outputOf = toolOutput;

/**
 * Whether `next` checks every call to the tool at least as strictly as
 * `pinned`: the effect ranks no lower (and never moves sideways between
 * destructive and external), irreversible is not dropped, no sensitive area is
 * dropped, the environment is the same or fixed to production, and the target
 * argument is unchanged. Of the shapes policy may later read: no fact is
 * added or changed (a fact is data leaving the gateway), the cardinality and
 * observing tool are unchanged, a compensation is only dropped or made
 * `none`/`manual`, a trusted output only becomes untrusted, and a tool
 * never starts returning a credential the gateway leaves unscrubbed.
 */
export function declarationTightens(pinned: ToolPolicyDeclaration, next: ToolPolicyDeclaration): boolean {
  if (pinned.readTicket && (next.effect !== "read" || stricterTicket(next.readTicket, pinned.readTicket) !== next.readTicket)) return false;
  if (pinned.access && (!next.access ||
    !pinned.access.scopes.every(s => next.access!.scopes.includes(s)) ||
    !next.access.principals.every(p => pinned.access!.principals.includes(p)))) return false;
  if (pinned.access?.personRoles && next.access?.principals.includes("person") &&
      !(next.access.personRoles ?? MemberRole.options).every(r => pinned.access!.personRoles!.includes(r))) return false;
  if (EFFECT_RANK[next.effect] < EFFECT_RANK[pinned.effect]) return false;
  if (EFFECT_RANK[pinned.effect] === 2 && next.effect !== pinned.effect) return false;
  if (declaredIrreversible(pinned) && !declaredIrreversible(next)) return false;
  if (!(pinned.areas ?? []).every((a) => (next.areas ?? []).includes(a))) return false;
  if (!sameJson(pinned.environment, next.environment) && next.environment !== "production") return false;
  if (pinnedFacts(next, pinned).length !== (next.facts ?? []).length) return false;
  if (!sameJson(pinned.cardinality, next.cardinality) || !sameJson(pinned.observe, next.observe)) return false;
  if (typeof next.compensation === "object" && !sameJson(pinned.compensation, next.compensation)) return false;
  if (outputOf(next) === "trusted" && outputOf(pinned) !== "trusted") return false;
  // An answer the gateway no longer scrubs is a looser check (ADR 0075).
  if (returnsCredential(next) && !returnsCredential(pinned)) return false;
  return sameJson(pinned.target, next.target);
}

/**
 * What the gateway checks a pinned tool as: the pinned declaration, made
 * stricter wherever the app now declares more, and never looser. With no
 * current declaration (the app dropped the tool) the pinned one is read as
 * undeclared: destructive (or external, if it was) and irreversible, keeping
 * its areas, environment and target.
 */
export function effectiveDeclaration(pinned: ToolPolicyDeclaration, current: ToolPolicyDeclaration | undefined): ToolPolicyDeclaration {
  const next: ToolPolicyDeclaration = current ?? {
    name: pinned.name,
    effect: pinned.effect === "external" ? "external" : UNDECLARED_TOOL.effect,
    irreversible: true,
    ...(pinned.areas ? { areas: pinned.areas } : {}),
    ...(pinned.environment ? { environment: pinned.environment } : {}),
    ...(pinned.target ? { target: pinned.target } : {}),
  };
  const lateral = EFFECT_RANK[pinned.effect] === 2 && EFFECT_RANK[next.effect] === 2;
  const effect = lateral || EFFECT_RANK[pinned.effect] >= EFFECT_RANK[next.effect] ? pinned.effect : next.effect;
  const areas = [...new Set([...(pinned.areas ?? []), ...(next.areas ?? [])])].sort();
  const environment = sameJson(pinned.environment, next.environment) || next.environment !== "production" ? pinned.environment : "production";
  const irreversible = declaredIrreversible(pinned) || declaredIrreversible(next);
  // The shapes policy may later read hold only where the pin and the app agree; anything else reads as not said.
  const facts = pinnedFacts(pinned, current);
  const agreed = (k: "cardinality" | "compensation" | "observe") => (current && pinned[k] !== undefined && sameJson(pinned[k], current[k]) ? { [k]: pinned[k] } : {});
  const trusted = outputOf(pinned) === "trusted" && outputOf(current) === "trusted";
  const credential = returnsCredential(pinned) && returnsCredential(current);
  const ticket = stricterTicket(pinned.readTicket, current?.readTicket);
  const combined = effectiveAccess(pinned.access, current?.access);
  // An update that changes the effect cannot convert an installed
  // guarded read to an action, or an installed action to a guarded read.
  const access = ticket && effect !== "read" && combined ? { scopes: combined.scopes, principals: [] } : combined;
  return {
    name: pinned.name,
    ...(access ? { access } : {}),
    ...(ticket && effect === "read" ? { readTicket: ticket } : {}),
    effect,
    ...(irreversible && !isIrreversibleEffect(effect) ? { irreversible: true } : {}),
    ...(areas.length ? { areas } : {}),
    ...(environment ? { environment } : {}),
    ...(pinned.target ? { target: pinned.target } : {}),
    ...(effect === "read" ? {} : agreed("cardinality")),
    ...(facts.length ? { facts } : {}),
    ...(effect === "read" ? {} : agreed("compensation")),
    ...agreed("observe"),
    ...(trusted ? { output: "trusted" as const } : pinned.output || current?.output ? { output: "untrusted" as const } : {}),
    ...(credential ? { credential: true as const } : {}),
  };
}

/**
 * The declarations the gateway uses for an installation: one per pinned
 * tool, never looser than the pin (`effectiveDeclaration`). A tool the app
 * declares but the installation never pinned is left out, so the gateway
 * treats it as undeclared until an org admin approves it.
 */
export function effectiveTools(pinned: readonly ToolPolicyDeclaration[], current: readonly ToolPolicyDeclaration[]): ToolPolicyDeclaration[] {
  const now = new Map(current.map((d) => [d.name, d]));
  return pinned.map((p) => effectiveDeclaration(p, now.get(p.name)));
}

/**
 * One difference between what an installation pinned and what the app
 * declares now. `added` and `loosened` would let more through and wait for an
 * org admin; `tightened` already applies (the gateway reads the stricter of
 * the two) and waits only to be acknowledged; `removed` applies at once and
 * waits for nobody.
 */
export interface ToolChange {
  tool: string;
  kind: "added" | "removed" | "tightened" | "loosened";
  from?: ToolPolicyDeclaration;
  to?: ToolPolicyDeclaration;
}

export function toolChanges(pinned: readonly ToolPolicyDeclaration[], current: readonly ToolPolicyDeclaration[]): ToolChange[] {
  const before = new Map(pinned.map((d) => [d.name, d]));
  const after = new Map(current.map((d) => [d.name, d]));
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  const out: ToolChange[] = [];
  for (const tool of names) {
    const from = before.get(tool);
    const to = after.get(tool);
    if (!from) out.push({ tool, kind: "added", to: to! });
    else if (!to) out.push({ tool, kind: "removed", from });
    else if (!sameJson(from, to)) out.push({ tool, kind: declarationTightens(from, to) ? "tightened" : "loosened", from, to });
  }
  return out;
}

/** The changes an org admin must approve before the pin moves: every kind but `removed`. */
export function pendingToolChanges(pinned: readonly ToolPolicyDeclaration[], current: readonly ToolPolicyDeclaration[]): ToolChange[] {
  return toolChanges(pinned, current).filter((c) => c.kind !== "removed");
}

/**
 * A digest of the declarations an app declares now, `sha256:` of their
 * canonical JSON in name order. An admin's approval names the digest it was
 * shown, so a re-registration between showing and approving is refused
 * rather than approved unseen.
 */
export async function toolsDigest(declarations: readonly ToolPolicyDeclaration[]): Promise<string> {
  const sorted = [...declarations].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(sorted)));
  return `sha256:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
