import * as z from "zod";
import { ObjectUrn } from "./objects.js";
import { OutcomeCounts, Score, scoreOf } from "./scorecards.js";

/**
 * The fitness ledger (ADR 0068): each agent's track record in one org, read
 * from what products already publish on the bus. Claims and their verdicts
 * (ADR 0030, corrections included, ADR 0056), verification gates
 * (`verification.passed` / `.failed`) and spend (billing's ledger lines and
 * the source-reported spend on an agent's card, ADR 0055).
 *
 * The shape and the score are here so a reader (Govern's autonomy dials,
 * Heat Ray, a product's own review screen) computes the same number from the
 * same counts. The bus computes it on read; nothing stores a score.
 */

export const FITNESS_VERSION = 1;
/** Below this many graded outcomes, claims and verifications together, the score is shown but marked `insufficient`. */
export const FITNESS_MIN_GRADED = 10;
/** The widest window a reader may ask for, and the default, in days. */
export const FITNESS_MAX_DAYS = 365;
export const FITNESS_DEFAULT_DAYS = 30;

export const FITNESS_STATES = ["insufficient", "scored"] as const;
export type FitnessState = (typeof FITNESS_STATES)[number];

export interface VerificationCounts {
  passed: number;
  failed: number;
}

/**
 * Everything graded about an agent, as one set of outcomes: a verdict counts
 * as itself, a passed verification as `met`, a failed one as `missed`.
 * Verification is a gate the work went through, not a claim the agent made,
 * so a failure there is "did not achieve it", never "was wrong" (`refuted`).
 */
export function fitnessEvidence(claims: OutcomeCounts, verification: VerificationCounts): OutcomeCounts {
  return {
    met: claims.met + verification.passed,
    missed: claims.missed + verification.failed,
    refuted: claims.refuted,
    unevaluable: claims.unevaluable,
  };
}

export interface Fitness {
  /**
   * The lower bound of the 95% Wilson interval of the evidence's rate
   * (`scoreOf`, ADR 0047): met / (met + missed + 2 x refuted). Null with no
   * graded evidence. In [0, 1], four places.
   */
  score: number | null;
  state: FitnessState;
  /** The score of all the evidence, with its interval. */
  evidence: Score;
}

/**
 * An agent's fitness from its graded claims and verifications. The score is
 * the interval's lower bound, so it is what the evidence supports at 95%: few
 * outcomes give a wide interval and a low score, and only more evidence raises
 * it. That is the prior: an agent starts unproven and earns its number.
 * Deterministic: the same counts give the same bytes.
 */
export function fitnessOf(claims: OutcomeCounts, verification: VerificationCounts): Fitness {
  const evidence = scoreOf(fitnessEvidence(claims, verification));
  return { score: evidence.lower, state: evidence.graded < FITNESS_MIN_GRADED ? "insufficient" : "scored", evidence };
}

/**
 * What one held outcome cost: spend divided by outcomes that held (claims
 * `met` and verifications passed), rounded to whole micros. Null when nothing
 * held, because a cost per nothing is not a number. Spend is never negative here.
 */
export function costPerHeld(spendMicros: number, held: number): number | null {
  if (held <= 0) return null;
  return Math.round(Math.max(0, spendMicros) / held);
}

export interface Rankable {
  id: string;
  fitness: Pick<Fitness, "score" | "state">;
  costPerHeld: number | null;
}

/**
 * The ledger's order: scored agents before insufficient ones, then the higher
 * score, then the cheaper held outcome (unknown cost last), then the id, so
 * the order is total and the same in every reader.
 */
export function compareFitness(a: Rankable, b: Rankable): number {
  const rank = (r: Rankable) => (r.fitness.state === "scored" ? 0 : 1);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  const sa = a.fitness.score ?? -1;
  const sb = b.fitness.score ?? -1;
  if (sa !== sb) return sb - sa;
  const ca = a.costPerHeld ?? Number.POSITIVE_INFINITY;
  const cb = b.costPerHeld ?? Number.POSITIVE_INFINITY;
  if (ca !== cb) return ca < cb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

const Count = z.number().int().min(0);
const isoTime = z.string().datetime({ offset: true });
const Money = z.object({ currency: z.string(), micros: z.number().int() });

/** Counts and calibration for one capability (`<app>_<tool>`), or the claiming app when a claim names none. */
export const FitnessNiche = z.object({
  capability: z.string(),
  made: Count,
  open: Count,
  counts: OutcomeCounts,
  calibration: Score,
});
export type FitnessNiche = z.infer<typeof FitnessNiche>;

/** One agent's ledger entry (`GET /v1/fitness/agents/:urn`, and each row of the ranked list). */
export const AgentFitness = z.object({
  version: z.literal(FITNESS_VERSION),
  /** The agent's node: the canonical URN of the records joined by `same_as` (ADR 0067). */
  id: ObjectUrn,
  title: z.string().nullable(),
  urns: z.array(ObjectUrn),
  /** The Admetos agent ids (`agt_...`) the node's records name: who claims and spends as this agent. */
  agentIds: z.array(z.string()),
  window: z.object({ from: isoTime, to: isoTime }),
  /** Claims made in the window, those still open, and the verdicts given in it (the latest per claim). */
  claims: z.object({ made: Count, open: Count, counts: OutcomeCounts }),
  /** How often what it claimed turned out so: the claims' score (ADR 0047). */
  calibration: Score,
  /** Verification gates its work went through in the window. */
  verification: z.object({ passed: Count, failed: Count, rate: Score }),
  spend: z.object({
    /** Net Admetos credits the wallet's ledger charged to it in the window. */
    window: Money,
    /** What its sources metered this calendar month (UTC), per currency, from its cards. */
    month: z.object({ period: z.string(), amounts: z.array(Money) }),
  }),
  /** Window credits per held outcome; null when nothing held. */
  costPerHeld: z.number().int().nonnegative().nullable(),
  fitness: z.object({ score: z.number().min(0).max(1).nullable(), state: z.enum(FITNESS_STATES), evidence: Score }),
  niches: z.array(FitnessNiche),
  /** Suites its verifications ran under. */
  suites: z.array(z.object({ suite: z.string(), passed: Count, failed: Count })),
  /** True when a read bound cut the evidence: the counts are a floor. */
  truncated: z.boolean(),
});
export type AgentFitness = z.infer<typeof AgentFitness>;
