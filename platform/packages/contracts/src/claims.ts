import * as z from "zod";
import { AgentId, Slug, UserId } from "./ids.js";
import { EventEnvelope } from "./events.js";
import { EventObjectData, MAX_LINKS, ObjectUrn, Ref, VerdictOutcome, parseUrn } from "./objects.js";
import { DelegationHop, ToolName, TraceId, type PolicyAction, type PolicyDecisionKind, type PolicyPrincipal } from "./policy.js";

/**
 * Claims and verdicts (ADR 0030): one shape for "did the agent's work do what
 * it said", graded by someone other than the agent. A claim is made by an
 * agent, about a record, with a condition that can be checked and a horizon
 * by which it is. A verdict settles it. Both travel as events of the product
 * that owns the claim, and a claim is its own kind in the shared model
 * (`claim`). People are never claimants: only agents get track records.
 */

export const CLAIM_VERSION = 1;
/** The noun every app uses for its claims: `urn:admetos:<app>:claim:<id>`. */
export const CLAIM_NOUN = "claim";
/** The longest a claim may wait for its verdict. */
export const CLAIM_MAX_HORIZON_DAYS = 365;

/** A claim's URN: `urn:admetos:<app>:claim:<id>`. */
export const ClaimUrn = ObjectUrn.refine((u) => parseUrn(u)?.kind === CLAIM_NOUN, "a claim's URN is urn:admetos:<app>:claim:<id>");

/** An app's own name for a query, a probe or a version: an identifier, never text a reader must trust. */
const AppIdentifier = z.string().regex(/^[A-Za-z0-9._~-]{1,128}$/);
const isoTime = z.string().datetime({ offset: true });

/** The directions a measure may be claimed to move in (Operate's calibration vocabulary). */
export const MEASURE_DIRECTIONS = ["down", "up", "at_most", "at_least", "unchanged"] as const;
export const MeasureDirection = z.enum(MEASURE_DIRECTIONS);
export type MeasureDirection = z.infer<typeof MeasureDirection>;

/**
 * How a claim will be graded. Always one of these: a claim with nothing to
 * check it against is not a claim, only unverified work.
 *
 * - measure: a query the owning app runs, its value read when the claim was
 *   made (`baseline`, never supplied or backfilled later) and again at the
 *   horizon, and the direction it should have moved in. `at_most` and
 *   `at_least` compare against `threshold`.
 * - probe: a deterministic check the owning app runs and versions (a
 *   verification, a re-match, a test run), passing or failing.
 * - attest: a principal who must say yes or no: a person, an agent in
 *   another role, or a counterparty in another workspace, named or by role.
 */
export const ClaimCheck = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("measure"), query: AppIdentifier, direction: MeasureDirection, threshold: z.number().finite().optional(), baseline: z.number().finite() })
    .refine((c) => (c.direction === "at_most" || c.direction === "at_least") === (c.threshold !== undefined), "threshold comes with at_most and at_least, and only with them"),
  z.object({ kind: z.literal("probe"), probe: AppIdentifier, version: AppIdentifier }),
  z
    .object({
      kind: z.literal("attest"),
      attester: z.object({ kind: z.enum(["person", "agent", "counterparty"]), id: z.string().min(1).max(200).optional(), role: z.string().min(1).max(64).optional() }),
    })
    .refine((c) => c.attester.id !== undefined || c.attester.role !== undefined, "name the attester or its role"),
]);
export type ClaimCheck = z.infer<typeof ClaimCheck>;

/**
 * An agent's type, as the registry that holds it records it (Govern's
 * `agent_type`: `autonomous`, `assistant`, `workflow`, `copilot`, or another
 * a registry names). It is the agent's role for the independence rule: see
 * `inAnotherRole`.
 */
export const AgentType = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export type AgentType = z.infer<typeof AgentType>;

/** The agent that made a claim, the version of it that did the work, and its type when the publishing app knows it. */
export const Claimant = z.object({ kind: z.literal("agent"), id: AgentId, version: AppIdentifier.optional(), agentType: AgentType.optional() });
export type Claimant = z.infer<typeof Claimant>;

/**
 * The capability a claim is about: the tool of the owning app the work went
 * through (`<app>_<tool>` as the gateway federates it). A track record is
 * kept per capability (ADR 0030 decision 9), so a claim that names one is
 * counted there; without it, a reader falls back to the policy receipt the
 * claim names, then to the app.
 */
export const ClaimCapability = z.object({ app: Slug, tool: ToolName });
export type ClaimCapability = z.infer<typeof ClaimCapability>;
/** A capability as one key: `<app>_<tool>`. */
export function capabilityKey(c: ClaimCapability): string {
  return `${c.app}_${c.tool}`;
}

export const Claim = z
  .object({
    version: z.literal(CLAIM_VERSION),
    id: ClaimUrn,
    /** The record the claim is about: a task, a deploy, a contact, a send. */
    subject: ObjectUrn,
    claimant: Claimant,
    /** Who the agent acted for, outermost first, as the call's policy request recorded it. */
    delegation: z.array(DelegationHop).max(10).default([]),
    /** One line a person can read. */
    statement: z.string().min(1).max(200),
    check: ClaimCheck,
    madeAt: isoTime,
    dueAt: isoTime,
    evidence: z.array(Ref).max(MAX_LINKS).optional(),
    /** The call that did the work, when there was one: its trace and its policy receipt (ADR 0025). */
    traceId: TraceId.optional(),
    receiptId: z.string().min(1).max(100).optional(),
    /** The tool the work went through, always one of the claiming app's own. */
    capability: ClaimCapability.optional(),
  })
  .refine((c) => c.subject !== c.id, { message: "a claim is about another record", path: ["subject"] })
  .refine((c) => c.capability === undefined || parseUrn(c.id)?.app === c.capability.app, { message: "a claim's capability is a tool of the app that owns the claim", path: ["capability"] })
  .refine(
    (c) => {
      const horizon = Date.parse(c.dueAt) - Date.parse(c.madeAt);
      return horizon > 0 && horizon <= CLAIM_MAX_HORIZON_DAYS * 86_400_000;
    },
    { message: `dueAt is after madeAt, and at most ${CLAIM_MAX_HORIZON_DAYS} days after it`, path: ["dueAt"] },
  );
export type Claim = z.infer<typeof Claim>;

export const GRADER_KINDS = ["person", "agent", "probe", "counterparty"] as const;
/**
 * Who settled a claim. A probe names the probe and its version, so a bad
 * probe's verdicts can be told apart later; an agent may carry its type, so
 * a reader can see it is in another role than the claimant.
 */
export const Grader = z
  .object({ kind: z.enum(GRADER_KINDS), id: z.string().min(1).max(200), version: AppIdentifier.optional(), agentType: AgentType.optional() })
  .refine((g) => g.agentType === undefined || g.kind === "agent", { message: "only an agent grader has an agent type", path: ["agentType"] });
export type Grader = z.infer<typeof Grader>;

/**
 * Whether an agent grader is "an agent in another role" than the claimant
 * (ADR 0030 decisions 2 and 5): a distinct principal (another agent id) whose
 * agent type is known and differs from the claimant's. False when it is the
 * same agent or the same type; null when a type is not known, which a reader
 * resolves from its own registry and otherwise treats as not another role.
 */
export function inAnotherRole(claimant: { id: string; agentType?: string | null }, grader: { id: string; agentType?: string | null }): boolean | null {
  if (grader.id === claimant.id) return false;
  if (!claimant.agentType || !grader.agentType) return null;
  return claimant.agentType !== grader.agentType;
}

export const Verdict = z
  .object({
    version: z.literal(CLAIM_VERSION),
    claim: ClaimUrn,
    outcome: VerdictOutcome,
    grader: Grader,
    /** What the check read: the measured value or the probe's pass. Never payload content. */
    observed: z.union([z.number().finite(), z.boolean()]).optional(),
    /** What the grader looked at, in any app. */
    evidence: z.array(Ref).max(MAX_LINKS).default([]),
    at: isoTime,
  })
  .refine((v) => v.outcome === "unevaluable" || v.observed !== undefined || v.evidence.length > 0, {
    message: "a verdict that settles a claim shows what it saw: observed, or evidence",
    path: ["evidence"],
  });
export type Verdict = z.infer<typeof Verdict>;

/**
 * Why `verdict` may not settle `claim`, or nothing. The claimant never grades
 * its own claim, and neither does anyone in the chain it acted for; a check
 * says who may grade it (a probe by that probe, an attestation by its
 * attester, a measure by the owning app's measurement or a person). An
 * agent grader must be in another role (`inAnotherRole`): refused here when
 * the event shows it is not, and by Govern, from its registry, when the event
 * does not say.
 */
export function verdictProblems(claim: Claim, verdict: Verdict): string[] {
  const problems: string[] = [];
  const g = verdict.grader;
  if (verdict.claim !== claim.id) problems.push(`verdict is for ${verdict.claim}, not ${claim.id}`);
  if (g.kind === "agent" && g.id === claim.claimant.id) problems.push("the claimant grades its own claim");
  else if (g.kind === "agent" && inAnotherRole(claim.claimant, g) === false) problems.push(`the grader is an agent in the claimant's own role (${g.agentType})`);
  if (claim.delegation.some((h) => h.id === g.id && h.kind !== "client")) problems.push("the grader is in the chain the claimant acted for");
  if (Date.parse(verdict.at) < Date.parse(claim.madeAt)) problems.push("verdict is older than the claim");
  const check = claim.check;
  if (check.kind === "probe" && (g.kind !== "probe" || g.id !== check.probe)) problems.push(`a probe claim is graded by its probe ${check.probe}`);
  if (check.kind === "measure" && g.kind !== "probe" && g.kind !== "person") problems.push("a measure claim is graded by the owning app's measurement or a person");
  if (check.kind === "attest") {
    const a = check.attester;
    if (g.kind !== a.kind && !(g.kind === "person" && a.kind === "agent")) problems.push(`an attest claim is graded by a ${a.kind}`);
    else if (a.id !== undefined && g.id !== a.id) problems.push(`an attest claim is graded by ${a.id}`);
  }
  return problems;
}

/** The verbs claims are published under: `com.admetos.<app>.claim.made` and `.claim.graded`. */
export const CLAIM_EVENT_VERBS = ["made", "graded"] as const;
export type ClaimEventVerb = (typeof CLAIM_EVENT_VERBS)[number];
export function claimEventType(app: string, verb: ClaimEventVerb): string {
  return `com.admetos.${app}.${CLAIM_NOUN}.${verb}`;
}
/** The app and verb of a claim event type, or null when the type is not one. */
export function parseClaimEventType(type: string): { app: string; verb: ClaimEventVerb } | null {
  const m = /^com\.admetos\.([a-z][a-z0-9-]*)\.claim\.(made|graded)$/.exec(type);
  return m ? { app: m[1]!, verb: m[2] as ClaimEventVerb } : null;
}

/**
 * Who a person grader is (ADR 0061): one human is one grader in every
 * product, so Admetos can join their verdicts. A product that has linked the
 * person to Admetos (signed in with Admetos, or account linking) names them
 * by their Admetos subject (`usr_...`), read from its own stored link, never
 * from what a client sent. A product that has not names them by its own URN
 * for the person, `urn:admetos:<app>:member:<local id>`: product-local, and
 * saying so, since the app in the URN is the only one that can resolve it.
 */
export const MEMBER_NOUN = "member";

/** A product's own URN for a person it has not linked to Admetos, or null when the local id cannot be one. */
export function memberUrn(app: string, localId: string): string | null {
  const urn = `urn:admetos:${app}:${MEMBER_NOUN}:${localId}`;
  return ObjectUrn.safeParse(urn).success && urn.length <= 200 ? urn : null;
}

/** The person grader's id: the Admetos subject when the product holds a link to one, else its own member URN. */
export function personGrader(app: string, localId: string, subject?: string | null): string | null {
  return subject && UserId.safeParse(subject).success ? subject : memberUrn(app, localId);
}

/** Why `id` may not name a person grader in a claim `app` publishes, or nothing. */
export function personGraderProblems(app: string, id: string): string[] {
  if (UserId.safeParse(id).success) return [];
  const u = parseUrn(id);
  if (u?.kind === MEMBER_NOUN && u.app === app) return [];
  return [`the person grader ${id} is neither an Admetos subject (usr_...) nor ${app}'s own member URN (urn:admetos:${app}:${MEMBER_NOUN}:<id>)`];
}

/** `personGraderProblems` for a raw `claim.graded` event; nothing for any other event, or one that does not parse. */
export function personGradersInClaimEvent(raw: unknown): string[] {
  const e = raw as { type?: unknown; data?: unknown } | null;
  const kind = typeof e?.type === "string" ? parseClaimEventType(e.type) : null;
  if (kind?.verb !== "graded") return [];
  const data = ClaimGradedData.safeParse(e!.data);
  if (!data.success || data.data.verdict.grader.kind !== "person") return [];
  return personGraderProblems(kind.app, data.data.verdict.grader.id);
}

/** `claim.made`: the claim, and its card (`is: "claim"`, state `open`) linked `about` its subject. */
export const ClaimMadeData = EventObjectData.extend({ claim: Claim });
export type ClaimMadeData = z.infer<typeof ClaimMadeData>;
/** `claim.graded`: the claim as made, so a reader checks the grader without asking, and the verdict. */
export const ClaimGradedData = EventObjectData.extend({ claim: Claim, verdict: Verdict });
export type ClaimGradedData = z.infer<typeof ClaimGradedData>;

/**
 * What is wrong with a claim event, or nothing: its subject is the claim's
 * URN, in the publishing app's own namespace, its data parses, its card says
 * what the claim is, and a verdict passes `verdictProblems`.
 */
export function claimEventProblems(raw: unknown): string[] {
  const env = EventEnvelope.safeParse(raw);
  if (!env.success) return ["not a valid event envelope"];
  const e = env.data;
  const kind = parseClaimEventType(e.type);
  if (!kind) return [`${e.type} is not a claim event`];
  const data = (kind.verb === "made" ? ClaimMadeData : ClaimGradedData).safeParse(e.data);
  if (!data.success) return [`data is not a claim.${kind.verb} payload: ${data.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`];
  const problems: string[] = [];
  const { claim } = data.data;
  if (e.subject !== claim.id) problems.push(`subject is ${e.subject ?? "missing"}, not the claim's URN ${claim.id}`);
  if (parseUrn(claim.id)?.app !== kind.app) problems.push(`the claim ${claim.id} is not ${kind.app}'s`);
  const card = data.data.object;
  if (card && card.is !== "claim") problems.push(`data.object is a ${card.is} card, not a claim`);
  if (kind.verb === "graded") {
    const { verdict } = data.data as ClaimGradedData;
    problems.push(...verdictProblems(claim, verdict));
    if (card?.is === "claim" && card.outcome !== verdict.outcome) problems.push("the card's outcome is not the verdict's");
  }
  return problems;
}

/**
 * Agent work, for the unclaimed share (ADR 0030, Open risks): a policy
 * decision for an agent principal that was `allow`ed and whose action is
 * not a `read`. Work a claim names (by `receiptId`) is claimed; the rest is
 * unverified, and the share of it is the number to push down.
 */
export function isClaimableWork(d: { principal: Pick<PolicyPrincipal, "kind">; action: Pick<PolicyAction, "effect">; decision: PolicyDecisionKind }): boolean {
  return d.principal.kind === "agent" && d.decision === "allow" && d.action.effect !== "read";
}

/** The share of `calls` units of agent work that no claim covers, to three places; null with no work. */
export function unclaimedShare(calls: number, claimed: number): number | null {
  if (calls <= 0) return null;
  return Math.round((1 - Math.min(Math.max(claimed, 0), calls) / calls) * 1000) / 1000;
}
