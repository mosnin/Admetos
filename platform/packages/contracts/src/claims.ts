import { z } from "zod";
import { AgentId } from "./ids.js";
import { EventEnvelope } from "./events.js";
import { EventObjectData, MAX_LINKS, ObjectUrn, Ref, VerdictOutcome, parseUrn } from "./objects.js";
import { DelegationHop, TraceId } from "./policy.js";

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

/** The agent that made a claim, and the version of it that did the work. */
export const Claimant = z.object({ kind: z.literal("agent"), id: AgentId, version: AppIdentifier.optional() });
export type Claimant = z.infer<typeof Claimant>;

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
  })
  .refine((c) => c.subject !== c.id, { message: "a claim is about another record", path: ["subject"] })
  .refine(
    (c) => {
      const horizon = Date.parse(c.dueAt) - Date.parse(c.madeAt);
      return horizon > 0 && horizon <= CLAIM_MAX_HORIZON_DAYS * 86_400_000;
    },
    { message: `dueAt is after madeAt, and at most ${CLAIM_MAX_HORIZON_DAYS} days after it`, path: ["dueAt"] },
  );
export type Claim = z.infer<typeof Claim>;

export const GRADER_KINDS = ["person", "agent", "probe", "counterparty"] as const;
/** Who settled a claim. A probe names the probe and its version, so a bad probe's verdicts can be told apart later. */
export const Grader = z.object({ kind: z.enum(GRADER_KINDS), id: z.string().min(1).max(200), version: AppIdentifier.optional() });
export type Grader = z.infer<typeof Grader>;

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
 * attester, a measure by the owning app's measurement or a person). Govern
 * also refuses an agent grader in the claimant's own role, which only it
 * knows.
 */
export function verdictProblems(claim: Claim, verdict: Verdict): string[] {
  const problems: string[] = [];
  const g = verdict.grader;
  if (verdict.claim !== claim.id) problems.push(`verdict is for ${verdict.claim}, not ${claim.id}`);
  if (g.kind === "agent" && g.id === claim.claimant.id) problems.push("the claimant grades its own claim");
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
