import * as z from "zod";
import { EventEnvelope } from "./events.js";
import { EventObjectData, ObjectUrn, Ref, MAX_LINKS, parseUrn } from "./objects.js";
import { MandateId, POLICY_DECISIONS, Sha256Ref, strictness, type PolicyDecisionKind } from "./policy.js";
import { Scorecard, type ComparisonState } from "./scorecards.js";

/**
 * Change proposals (ADR 0048): how Admetos changes what steers its agents
 * without ever changing it silently.
 *
 * A regression on a scorecard (ADR 0047), an agent, or a person proposes a new
 * version of one thing (a policy, a routing rule, a prompt, a skill, a loop).
 * The owning product replays it against recorded decisions (ADR 0041) and
 * the verdicts their work later got (ADR 0030) before anyone sees it, so the
 * offer says what the change would have done, computed and never narrated.
 * A person accepts it, or an agent under a mandate when the replay shows it
 * only makes things stricter. Every accepted change is a new version whose
 * parent is the version it replaced (compare-and-set), and a rollback is a new
 * version that restores an older one. Nothing is deleted.
 *
 * The consent shape is Operate's screen and panel proposals: proposed by a
 * machine, previewed against real data, accepted by a person, attributed.
 */

export const PROPOSAL_VERSION = 1;
/** The noun every app uses: `urn:admetos:<app>:proposal:<id>`. Its card is `work` (it waits on a person); no new kind. */
export const PROPOSAL_NOUN = "proposal";

/** What a proposal can change. Each is versioned by the product that owns it. */
export const CHANGE_TARGET_KINDS = ["policy", "routing", "prompt", "skill", "loop"] as const;
export const ChangeTargetKind = z.enum(CHANGE_TARGET_KINDS);
export type ChangeTargetKind = z.infer<typeof ChangeTargetKind>;

export const ProposalUrn = ObjectUrn.refine((u) => parseUrn(u)?.kind === PROPOSAL_NOUN, "a proposal's URN is urn:admetos:<app>:proposal:<id>");

const isoTime = z.string().datetime({ offset: true });
const Line = z.string().min(1).max(200);

/**
 * The thing changed: its kind, its URN, and the content hash of the version
 * the proposal was made against (`from`), null when it creates the thing.
 * Accepting is a compare-and-set on `from`: a proposal made against a version
 * that has since been replaced cannot be accepted (`nextVersion`).
 */
export const ChangeTarget = z.object({ kind: ChangeTargetKind, ref: ObjectUrn, from: Sha256Ref.nullable() });
export type ChangeTarget = z.infer<typeof ChangeTarget>;

/** Who proposed it. A `system` proposer is the owning product acting on a regression; it never accepts anything. */
export const Proposer = z.object({ kind: z.enum(["system", "agent", "person"]), id: z.string().min(1).max(200) });
export type Proposer = z.infer<typeof Proposer>;

/**
 * Why. A regression carries the two scorecards it was computed from, so the
 * reader checks the comparison without asking; a request names who asked.
 */
export const ProposalReason = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("regression"), baseline: Scorecard, current: Scorecard }),
  z.object({ kind: z.literal("requested"), note: Line.optional() }),
  z.object({ kind: z.literal("rollback"), restores: Sha256Ref }),
]);
export type ProposalReason = z.infer<typeof ProposalReason>;

/** A change in a recorded decision under the candidate: `allow>require_approval` and so on. */
export const DECISION_TRANSITIONS = POLICY_DECISIONS.flatMap((a) => POLICY_DECISIONS.filter((b) => b !== a).map((b) => `${a}>${b}` as const));
export type DecisionTransition = `${PolicyDecisionKind}>${PolicyDecisionKind}`;

const Count = z.number().int().min(0);

/**
 * What replaying the candidate against recorded decisions found (ADR 0048
 * decision 3). Counts only, plus at most twenty decision ids as examples:
 * never a request's arguments or a policy's text.
 *
 * `stricter` and `looser` partition `changed`. For a policy or routing change
 * they follow the decision order (deny over approval over allow). A product
 * whose replay has no such order (a prompt judged by its eval) counts every
 * change as `looser`: what cannot be shown to be stricter is treated as not.
 *
 * `graded` joins the flips with the verdicts the recorded work later got: a
 * change that would have held calls whose work was refuted is the evidence a
 * proposal exists to show; one that would have held work that was met is its
 * cost.
 */
export const ReplayReport = z
  .object({
    version: z.literal(PROPOSAL_VERSION),
    /** The candidate's content hash and the current version's (null when it creates the thing). */
    candidate: Sha256Ref,
    current: Sha256Ref.nullable(),
    /** The recorded decisions sampled: made in [from, to), at most `limit`, newest first. */
    window: z.object({ from: isoTime, to: isoTime }),
    sampled: Count,
    /** Decisions that could not be replayed (ADR 0041: recorded before bases, or a text missing). */
    unreplayable: Count,
    unchanged: Count,
    changed: Count,
    stricter: Count,
    looser: Count,
    transitions: z.record(z.string().regex(/^(allow|deny|require_approval)>(allow|deny|require_approval)$/), Count).default({}),
    graded: z.object({ stricterOnRefuted: Count, stricterOnMissed: Count, stricterOnMet: Count, looserOnRefuted: Count, looserOnMet: Count }),
    examples: z.array(z.string().min(1).max(100)).max(20).default([]),
    at: isoTime,
  })
  .refine((r) => r.unreplayable + r.unchanged + r.changed === r.sampled, { message: "unreplayable, unchanged and changed add up to sampled", path: ["sampled"] })
  .refine((r) => r.stricter + r.looser === r.changed, { message: "stricter and looser add up to changed", path: ["changed"] });
export type ReplayReport = z.infer<typeof ReplayReport>;

export const PROPOSAL_STATES = ["offered", "accepted", "dismissed", "superseded", "expired", "rolled_back"] as const;
export const ProposalState = z.enum(PROPOSAL_STATES);
export type ProposalState = z.infer<typeof ProposalState>;

/** The longest a proposal waits for an answer. A regression that persists opens a fresh one. */
export const PROPOSAL_MAX_DAYS = 14;

/** Who accepted, dismissed or rolled back: a person, or an agent acting under a mandate (named). */
export const Decider = z
  .object({ kind: z.enum(["person", "agent"]), id: z.string().min(1).max(200), mandate: MandateId.optional() })
  .refine((d) => d.kind === "person" || d.mandate !== undefined, { message: "an agent decides a proposal only under a mandate", path: ["mandate"] });
export type Decider = z.infer<typeof Decider>;

export const ChangeProposal = z
  .object({
    version: z.literal(PROPOSAL_VERSION),
    id: ProposalUrn,
    target: ChangeTarget,
    /** The content hash of the candidate version. */
    to: Sha256Ref,
    /** What changes, computed from the two versions by the owning product, never written by the proposer. */
    summary: z.array(Line).min(1).max(10),
    reason: ProposalReason,
    proposer: Proposer,
    /** Every offered proposal was replayed first (ADR 0048 decision 3). */
    replay: ReplayReport,
    state: ProposalState,
    createdAt: isoTime,
    expiresAt: isoTime,
    decidedAt: isoTime.optional(),
    decidedBy: Decider.optional(),
    evidence: z.array(Ref).max(MAX_LINKS).default([]),
  })
  .refine((p) => p.target.from !== p.to, { message: "a proposal changes something", path: ["to"] })
  .refine((p) => p.replay.candidate === p.to && p.replay.current === p.target.from, { message: "the replay is of this candidate against this target's version", path: ["replay"] })
  .refine((p) => p.reason.kind !== "rollback" || p.reason.restores === p.to, { message: "a rollback restores exactly the version it names", path: ["reason"] })
  .refine((p) => (p.state === "offered" || p.state === "expired" || p.state === "superseded") === (p.decidedBy === undefined), { message: "decidedBy exactly when a person or a mandate decided it", path: ["decidedBy"] })
  .refine((p) => (p.decidedBy === undefined) === (p.decidedAt === undefined), { message: "decidedAt with decidedBy", path: ["decidedAt"] })
  .refine(
    (p) => {
      const life = Date.parse(p.expiresAt) - Date.parse(p.createdAt);
      return life > 0 && life <= PROPOSAL_MAX_DAYS * 86_400_000;
    },
    { message: `expires after it is made, and at most ${PROPOSAL_MAX_DAYS} days after`, path: ["expiresAt"] },
  );
export type ChangeProposal = z.infer<typeof ChangeProposal>;

/** Whether a recorded decision moving from `a` to `b` is stricter. */
export function isStricter(a: PolicyDecisionKind, b: PolicyDecisionKind): boolean {
  return strictness(b) > strictness(a);
}

/**
 * Only a change the replay shows is purely stricter (nothing looser, nothing
 * unreplayable) may be accepted by an agent under a mandate. Loosening
 * autonomy is a person's call, always.
 */
export function onlyStricter(r: ReplayReport): boolean {
  return r.looser === 0 && r.unreplayable === 0;
}

/**
 * Targets whose replay cannot order a change as stricter or looser (no
 * recorded decisions to run them against): only a person accepts a change to
 * one (ADR 0077). A skill or a prompt steers how an agent works, and nothing
 * shows a new one only tightens what it does.
 */
export const PERSON_ONLY_TARGETS: readonly ChangeTargetKind[] = ["skill", "prompt"];

/**
 * Why `decider` may not accept `p` at `at`, or nothing (ADR 0048 decision 5).
 *
 * - Only an offered, unexpired proposal is accepted.
 * - The proposer never accepts its own proposal, unless it is a person (a
 *   person proposing and accepting is a person editing, with a replay). A
 *   `system` proposer is never a decider.
 * - An agent decides only under a mandate the owning product checked, and
 *   only a change that is purely stricter by the replay, and never a skill
 *   or a prompt (`PERSON_ONLY_TARGETS`).
 *
 * The owning product still checks that a person may manage the target (its
 * own permission) and that the named mandate applied to this very call.
 */
export function acceptanceProblems(p: ChangeProposal, decider: Decider, at: string): string[] {
  const problems: string[] = [];
  if (p.state !== "offered") problems.push(`the proposal is ${p.state}`);
  if (Date.parse(at) >= Date.parse(p.expiresAt)) problems.push("the proposal has expired");
  if (p.proposer.kind !== "person" && p.proposer.id === decider.id) problems.push("a proposer never accepts its own proposal");
  if (decider.kind === "agent") {
    if (!decider.mandate) problems.push("an agent accepts only under a mandate");
    if (!onlyStricter(p.replay)) problems.push("only a person accepts a change that loosens anything or could not be replayed in full");
    if (PERSON_ONLY_TARGETS.includes(p.target.kind)) problems.push(`only a person accepts a change to a ${p.target.kind}`);
  }
  return problems;
}

/** One version in a target's history. `parent` is the version it replaced; `restores` marks a rollback. */
export const ChangeVersion = z.object({
  version: z.literal(PROPOSAL_VERSION),
  target: z.object({ kind: ChangeTargetKind, ref: ObjectUrn }),
  seq: z.number().int().min(1),
  hash: Sha256Ref,
  parent: Sha256Ref.nullable(),
  /** The proposal that made it, when one did. */
  proposal: ProposalUrn.optional(),
  restores: Sha256Ref.optional(),
  by: Decider,
  at: isoTime,
});
export type ChangeVersion = z.infer<typeof ChangeVersion>;

/** The newest version in `history`, or null. */
export function headOf(history: readonly ChangeVersion[]): ChangeVersion | null {
  return history.reduce<ChangeVersion | null>((h, v) => (!h || v.seq > h.seq ? v : h), null);
}

/**
 * The version accepting `p` makes, or why it cannot: compare-and-set on the
 * head (the proposal must have been made against the version in force), and
 * a rollback must restore a version in the history, or the one the first
 * version replaced, and not the head (which `to !== from` already refuses).
 */
export function nextVersion(history: readonly ChangeVersion[], p: ChangeProposal, by: Decider, at: string): { ok: true; version: ChangeVersion } | { ok: false; reason: string } {
  const head = headOf(history);
  if ((head?.hash ?? null) !== p.target.from) return { ok: false, reason: `the proposal was made against ${p.target.from ?? "nothing"}, and ${head?.hash ?? "nothing"} is in force` };
  if (p.reason.kind === "rollback") {
    const restores = p.reason.restores;
    // A version, or the version the first one replaced (what was in force before any proposal).
    if (!history.some((v) => v.hash === restores || v.parent === restores)) return { ok: false, reason: `${restores} is not in this target's history` };
  }
  const version = ChangeVersion.parse({
    version: PROPOSAL_VERSION,
    target: { kind: p.target.kind, ref: p.target.ref },
    seq: (head?.seq ?? 0) + 1,
    hash: p.to,
    parent: head?.hash ?? null,
    proposal: p.id,
    ...(p.reason.kind === "rollback" ? { restores: p.reason.restores } : {}),
    by,
    at,
  });
  return { ok: true, version };
}

/**
 * Whether a comparison should open a proposal: only on entering `regressed`
 * (it was not regressed before), so a regression that persists does not open
 * one per verdict, and nothing opens on `insufficient`.
 */
export function opensProposal(previous: ComparisonState | null, now: ComparisonState): boolean {
  return now === "regressed" && previous !== "regressed";
}

/** The verbs proposals are published under: `com.admetos.<app>.proposal.<verb>`. */
export const PROPOSAL_EVENT_VERBS = ["offered", "accepted", "dismissed", "expired", "rolled_back"] as const;
export type ProposalEventVerb = (typeof PROPOSAL_EVENT_VERBS)[number];
export function proposalEventType(app: string, verb: ProposalEventVerb): string {
  return `com.admetos.${app}.${PROPOSAL_NOUN}.${verb}`;
}
export function parseProposalEventType(type: string): { app: string; verb: ProposalEventVerb } | null {
  const m = /^com\.admetos\.([a-z][a-z0-9-]*)\.proposal\.(offered|accepted|dismissed|expired|rolled_back)$/.exec(type);
  return m ? { app: m[1]!, verb: m[2] as ProposalEventVerb } : null;
}

/** The state each verb leaves the proposal in. `rolled_back` is published on the proposal whose version was undone. */
const VERB_STATE: Record<ProposalEventVerb, ProposalState> = { offered: "offered", accepted: "accepted", dismissed: "dismissed", expired: "expired", rolled_back: "rolled_back" };

/**
 * A proposal event's data: the proposal as it now stands, its card
 * (`is: "work"`: open while offered, done once accepted, canceled otherwise),
 * linked `about` the target, and for `accepted` and `rolled_back` the version
 * that came into force.
 */
export const ProposalEventData = EventObjectData.extend({ proposal: ChangeProposal, version: ChangeVersion.optional() });
export type ProposalEventData = z.infer<typeof ProposalEventData>;

/** What is wrong with a proposal event, or nothing. */
export function proposalEventProblems(raw: unknown): string[] {
  const env = EventEnvelope.safeParse(raw);
  if (!env.success) return ["not a valid event envelope"];
  const e = env.data;
  const kind = parseProposalEventType(e.type);
  if (!kind) return [`${e.type} is not a proposal event`];
  const data = ProposalEventData.safeParse(e.data);
  if (!data.success) return [`data is not a proposal payload: ${data.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`];
  const { proposal, version, object } = data.data;
  const problems: string[] = [];
  if (e.subject !== proposal.id) problems.push(`subject is ${e.subject ?? "missing"}, not the proposal's URN ${proposal.id}`);
  if (parseUrn(proposal.id)?.app !== kind.app) problems.push(`the proposal ${proposal.id} is not ${kind.app}'s`);
  if (proposal.state !== VERB_STATE[kind.verb]) problems.push(`a proposal.${kind.verb} carries a proposal in state ${proposal.state}`);
  if (object && object.is !== "work") problems.push(`data.object is a ${object.is} card, not work`);
  if (kind.verb === "accepted") {
    if (!version) problems.push("proposal.accepted carries the version it made");
    else if (version.hash !== proposal.to || version.parent !== proposal.target.from || version.proposal !== proposal.id) problems.push("the version is not the one this proposal makes");
    if (proposal.decidedBy) problems.push(...acceptanceProblems({ ...proposal, state: "offered" }, proposal.decidedBy, proposal.decidedAt!));
  }
  if (kind.verb === "offered" && proposal.proposer.kind === "agent" && proposal.reason.kind === "regression") problems.push("a regression is proposed by the product that measured it (system), not by an agent");
  return problems;
}

/** The decision transition key for a replayed decision. */
export function transitionOf(a: PolicyDecisionKind, b: PolicyDecisionKind): DecisionTransition {
  return `${a}>${b}`;
}
