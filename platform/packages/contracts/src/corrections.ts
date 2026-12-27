import * as z from "zod";
import { CLAIM_VERSION, Claim, ClaimCapability, ClaimGradedData, ClaimMadeData, Verdict, parseClaimEventType, personGraderProblems } from "./claims.js";
import { AgentId } from "./ids.js";
import { ObjectUrn, Ref, parseUrn } from "./objects.js";
import { TraceId } from "./policy.js";

/**
 * Corrections (ADR 0056): a person undoing an agent's work is the most direct
 * grade that work will ever get, and until now it was thrown away. A
 * correction is published as a `claim.graded` event whose verdict is
 * `refuted`, about a claim every agent write implicitly makes ("this stands"),
 * so it reaches the same track records and scorecards (ADR 0030, 0047) as
 * every other verdict, with no new event type and nothing new to subscribe to.
 *
 * What counts as a correction is defined here, once, for every product:
 *
 * - `override`: a person marks the agent's output wrong and says what it
 *   should have been (Podium's decision log).
 * - `revert`: a person puts a record back to what it was before the agent's
 *   change, and nothing else changed it in between (Operate's task history).
 * - `reject`: a person takes back a decision the agent made (Operate's plan).
 *
 * Not corrections: a later edit that is not a restore (work moves on), a
 * person declining an action the agent asked permission for (the agent did
 * nothing wrong by asking), dismissing a suggestion or a proposal (taste, not
 * error), and anything a person does to another person's work. A correction
 * is never withdrawn: undoing the undo is a new edit, not a retraction.
 */

/** The three ways a person corrects an agent. */
export const CORRECTION_KINDS = ["override", "revert", "reject"] as const;
export const CorrectionKind = z.enum(CORRECTION_KINDS);
export type CorrectionKind = z.infer<typeof CorrectionKind>;

/** A correction counts only within this many days of the work: later, the world has moved on and it is just an edit. */
export const CORRECTION_WINDOW_DAYS = 30;
/** The role a correction's claim names as its attester: whoever reviews the work, a person. */
export const CORRECTION_ATTESTER_ROLE = "reviewer";
/** The prefix of a correction claim's id: `urn:admetos:<app>:claim:correction.<kind>.<work kind>.<work id>`. */
export const CORRECTION_ID_PREFIX = "correction";

const isoTime = z.string().datetime({ offset: true });
const DAY = 86_400_000;

export const Correction = z.object({
  kind: CorrectionKind,
  /** The agent's record that was corrected: a decision, a task, a plan decision. Always the publishing app's own. */
  work: ObjectUrn,
  /** The agent that did the work, by its Admetos id, and the version that did it when the app knows it. */
  agent: AgentId,
  agentVersion: z.string().regex(/^[A-Za-z0-9._~-]{1,128}$/).optional(),
  /** The tool the work went through, when it went through one of the app's declared tools. */
  capability: ClaimCapability.optional(),
  receiptId: z.string().min(1).max(100).optional(),
  traceId: TraceId.optional(),
  /** When the agent did the work, and when the person corrected it (the first time: see `correctionClaimId`). */
  workAt: isoTime,
  at: isoTime,
  /** The person (`personGrader`, ADR 0061): their Admetos subject when the app holds a link to one, else the app's own member URN for them. Never a name or an address. */
  by: z.string().min(1).max(200),
  /** The record that holds the correction, when there is one (the override, the restoring change). */
  evidence: Ref.optional(),
});
export type Correction = z.infer<typeof Correction>;

/**
 * The claim id of a correction, or null when the work's URN is too long to
 * name it. Derived from the kind and the work only, so correcting the same
 * work the same way twice is one correction: the same claim, the same event
 * id in every product that derives its envelope id from the subject, and one
 * verdict in every track record.
 */
export function correctionClaimId(kind: CorrectionKind, work: string): string | null {
  const w = parseUrn(work);
  if (!w) return null;
  const id = `${CORRECTION_ID_PREFIX}.${kind}.${w.kind}.${w.id}`;
  return id.length <= 128 ? `urn:admetos:${w.app}:claim:${id}` : null;
}

/** Whether a claim URN is a correction's. */
export function isCorrectionClaim(claimUrn: string): boolean {
  const c = parseUrn(claimUrn);
  return c?.kind === "claim" && new RegExp(`^${CORRECTION_ID_PREFIX}\\.(${CORRECTION_KINDS.join("|")})\\.`).test(c.id);
}

const STATEMENTS: Record<CorrectionKind, string> = {
  override: "The agent's decision stands",
  revert: "The agent's change stands",
  reject: "The agent's decision is kept",
};

/** Why `c` is not a correction `app` may publish, or nothing. */
export function correctionProblems(app: string, c: Correction): string[] {
  const problems: string[] = [];
  const w = parseUrn(c.work);
  if (w?.app !== app) problems.push(`the work ${c.work} is not ${app}'s`);
  if (!correctionClaimId(c.kind, c.work)) problems.push("the work's URN is too long to name a correction");
  if (c.capability && c.capability.app !== app) problems.push("the capability is a tool of another app");
  problems.push(...personGraderProblems(app, c.by));
  const workAt = Date.parse(c.workAt);
  const at = Date.parse(c.at);
  if (at < workAt) problems.push("the correction is older than the work");
  if (at > workAt + CORRECTION_WINDOW_DAYS * DAY) problems.push(`the correction is more than ${CORRECTION_WINDOW_DAYS} days after the work`);
  return problems;
}

/**
 * The claim and the refuting verdict a correction publishes as `claim.graded`,
 * or the reasons it may not. The claim is the one every agent write makes
 * implicitly: made when the work was done, due at the end of the correction
 * window, attested by a person who reviews it. No delegation is named: the
 * person the agent acted for may refute its work (a principal can only lower
 * its own agent's record this way, never raise it).
 */
export function correctionClaim(app: string, raw: Correction): { claim: Claim; verdict: Verdict } | { problems: string[] } {
  const parsed = Correction.safeParse(raw);
  if (!parsed.success) return { problems: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  const c = parsed.data;
  const problems = correctionProblems(app, c);
  if (problems.length) return { problems };
  const id = correctionClaimId(c.kind, c.work)!;
  const claim = Claim.parse({
    version: CLAIM_VERSION,
    id,
    subject: c.work,
    claimant: { kind: "agent", id: c.agent, ...(c.agentVersion ? { version: c.agentVersion } : {}) },
    statement: STATEMENTS[c.kind],
    check: { kind: "attest", attester: { kind: "person", role: CORRECTION_ATTESTER_ROLE } },
    madeAt: new Date(Date.parse(c.workAt)).toISOString(),
    dueAt: new Date(Date.parse(c.workAt) + CORRECTION_WINDOW_DAYS * DAY).toISOString(),
    ...(c.traceId ? { traceId: c.traceId } : {}),
    ...(c.receiptId ? { receiptId: c.receiptId } : {}),
    ...(c.capability ? { capability: c.capability } : {}),
  });
  const verdict = Verdict.parse({
    version: CLAIM_VERSION,
    claim: id,
    outcome: "refuted",
    grader: { kind: "person", id: c.by },
    observed: false,
    evidence: c.evidence ? [c.evidence] : [],
    at: new Date(Date.parse(c.at)).toISOString(),
  });
  return { claim, verdict };
}

/**
 * What is wrong with a correction as published, or nothing: a correction's
 * claim is only ever graded, only `refuted`, only by a person, and asks a
 * person to attest. `claimEventProblems` runs this on every claim whose id
 * says it is a correction.
 */
export function correctionEventProblems(verb: "made" | "graded", claim: Claim, verdict?: Verdict): string[] {
  const problems: string[] = [];
  if (verb === "made") problems.push("a correction is published graded, never made");
  if (claim.check.kind !== "attest" || claim.check.attester.kind !== "person") problems.push("a correction's claim is attested by a person");
  if (claim.delegation.length) problems.push("a correction's claim names no delegation");
  if (Date.parse(claim.dueAt) - Date.parse(claim.madeAt) !== CORRECTION_WINDOW_DAYS * DAY) problems.push(`a correction's claim is due ${CORRECTION_WINDOW_DAYS} days after the work`);
  if (verdict && verdict.outcome !== "refuted") problems.push("a correction refutes");
  if (verdict && verdict.grader.kind !== "person") problems.push("a person corrects");
  return problems;
}

/**
 * `correctionEventProblems` for a raw claim event: nothing when the event is
 * not a claim event about a correction, or does not parse (`claimEventProblems`
 * says why). The conformance kit runs both on every claim event.
 */
export function correctionsInClaimEvent(raw: unknown): string[] {
  const e = raw as { type?: unknown; data?: unknown } | null;
  const kind = typeof e?.type === "string" ? parseClaimEventType(e.type) : null;
  if (!kind) return [];
  const data = (kind.verb === "made" ? ClaimMadeData : ClaimGradedData).safeParse(e!.data);
  if (!data.success || !isCorrectionClaim(data.data.claim.id)) return [];
  return correctionEventProblems(kind.verb, data.data.claim, kind.verb === "graded" ? (data.data as ClaimGradedData).verdict : undefined);
}
