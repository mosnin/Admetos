import * as z from "zod";
import { VerdictOutcome } from "./objects.js";

/**
 * Scorecards and regressions (ADR 0047): graded outcomes, aggregated per
 * thing that steers agents, and compared between its versions by a rule that
 * does not flap.
 *
 * A scorecard counts verdicts (ADR 0030) for one subject at one version: an
 * agent version and capability, a policy, a loop version, a prompt, a skill
 * or a routing rule. The owning product keeps it; the shape, the score and the
 * comparison are here so every product says "this got worse" the same way and
 * the same evidence means the same thing in every proposal (ADR 0048).
 */

export const SCORECARD_VERSION = 1;

/** What a scorecard is about. Each is something a proposal (ADR 0048) can change. */
export const SCORE_SUBJECT_KINDS = ["agent", "policy", "routing", "prompt", "skill", "loop"] as const;
export const ScoreSubjectKind = z.enum(SCORE_SUBJECT_KINDS);
export type ScoreSubjectKind = z.infer<typeof ScoreSubjectKind>;

const AppIdentifier = z.string().regex(/^[A-Za-z0-9._~:/-]{1,200}$/);
const isoTime = z.string().datetime({ offset: true });

/**
 * The subject: its kind, the owning product's id for it (an agent id, a policy
 * id, a loop URN), the version that did the work, and for an agent the
 * capability (`<app>_<tool>`), because a track record is kept per capability
 * (ADR 0030 decision 9) so a safe capability cannot launder a risky one.
 */
export const ScoreSubject = z.object({
  kind: ScoreSubjectKind,
  ref: AppIdentifier,
  version: AppIdentifier,
  capability: AppIdentifier.optional(),
});
export type ScoreSubject = z.infer<typeof ScoreSubject>;

const Count = z.number().int().min(0);
export const OutcomeCounts = z.object({ met: Count, missed: Count, refuted: Count, unevaluable: Count });
export type OutcomeCounts = z.infer<typeof OutcomeCounts>;

/**
 * The score of a set of verdicts. `refuted` weighs twice a `missed` (ADR 0030:
 * work that was wrong costs more than work that did nothing), so `trials` is
 * met + missed + 2 x refuted and `rate` is met / trials. `lower` and `upper`
 * are the 95% Wilson interval of the rate. `unevaluable` never counts: a
 * verdict that could not see is not evidence either way. All four are rounded
 * to four places so the same counts give the same bytes everywhere.
 */
export const Score = z.object({
  graded: Count,
  trials: Count,
  rate: z.number().min(0).max(1).nullable(),
  lower: z.number().min(0).max(1).nullable(),
  upper: z.number().min(0).max(1).nullable(),
});
export type Score = z.infer<typeof Score>;

export const Scorecard = z
  .object({
    version: z.literal(SCORECARD_VERSION),
    subject: ScoreSubject,
    /** The verdicts counted: those given in [from, to). */
    window: z.object({ from: isoTime, to: isoTime }),
    counts: OutcomeCounts,
    /** Claims made in the window and not yet graded. Not part of the score. */
    open: Count,
    score: Score,
  })
  .refine((s) => Date.parse(s.window.from) < Date.parse(s.window.to), { message: "the window ends after it starts", path: ["window"] });
export type Scorecard = z.infer<typeof Scorecard>;

/** 1.96: the 95% interval. Fixed, so every product draws the same line. */
export const SCORE_Z = 1.96;
/** Below this many graded verdicts on either side, a comparison says `insufficient`, never `regressed`. */
export const REGRESSION_MIN_GRADED = 20;

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

export function zeroCounts(): OutcomeCounts {
  return { met: 0, missed: 0, refuted: 0, unevaluable: 0 };
}

/** Count verdict outcomes. */
export function countOutcomes(outcomes: Iterable<VerdictOutcome>): OutcomeCounts {
  const c = zeroCounts();
  for (const o of outcomes) c[o]++;
  return c;
}

/** The score of `counts` (see `Score`). With no trials, the rate and its interval are null. */
export function scoreOf(counts: OutcomeCounts): Score {
  const graded = counts.met + counts.missed + counts.refuted;
  const trials = counts.met + counts.missed + 2 * counts.refuted;
  if (trials === 0) return { graded, trials, rate: null, lower: null, upper: null };
  const p = counts.met / trials;
  const z2 = SCORE_Z * SCORE_Z;
  const denom = 1 + z2 / trials;
  const centre = (p + z2 / (2 * trials)) / denom;
  const half = (SCORE_Z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / denom;
  return { graded, trials, rate: round4(p), lower: round4(Math.max(0, centre - half)), upper: round4(Math.min(1, centre + half)) };
}

/** A scorecard for `subject` over `window`, from its verdict outcomes and the claims still open. */
export function scorecardOf(subject: ScoreSubject, window: { from: string; to: string }, counts: OutcomeCounts, open = 0): Scorecard {
  return Scorecard.parse({ version: SCORECARD_VERSION, subject, window, counts, open, score: scoreOf(counts) });
}

export const COMPARISON_STATES = ["insufficient", "steady", "improved", "regressed"] as const;
export type ComparisonState = (typeof COMPARISON_STATES)[number];

export interface Comparison {
  state: ComparisonState;
  baseline: Score;
  current: Score;
}

/**
 * Compare a version (`current`) with the one it replaced, or a window with the
 * one before it (`baseline`). Deterministic, and it does not flap:
 *
 * - `insufficient` when either side has fewer than `REGRESSION_MIN_GRADED`
 *   graded verdicts. Too little evidence is never a regression.
 * - `regressed` is entered only when the intervals do not overlap and
 *   `current` is below (its upper bound under the baseline's lower bound),
 *   and, once entered (`wasRegressed`), is left only when the current upper
 *   bound reaches the baseline's own rate. Between the two lines is a dead
 *   band, so a subject on the edge does not open and close proposals as each
 *   verdict arrives (the rule Operate's situations learned).
 * - `improved` when `current`'s lower bound is above the baseline's upper.
 * - `steady` otherwise.
 */
export function compareScores(baseline: OutcomeCounts, current: OutcomeCounts, wasRegressed = false): Comparison {
  const b = scoreOf(baseline);
  const c = scoreOf(current);
  if (b.graded < REGRESSION_MIN_GRADED || c.graded < REGRESSION_MIN_GRADED) return { state: "insufficient", baseline: b, current: c };
  // Both sides have trials here, so every bound is a number.
  const enter = c.upper! < b.lower!;
  const stay = wasRegressed && c.upper! < b.rate!;
  if (enter || stay) return { state: "regressed", baseline: b, current: c };
  if (c.lower! > b.upper!) return { state: "improved", baseline: b, current: c };
  return { state: "steady", baseline: b, current: c };
}
