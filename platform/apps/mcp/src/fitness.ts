import { MCP_GRAPH_FITNESS_MAX } from "@admetos/contracts";

/**
 * `admetos_fitness` (ADR 0068): an agent's track record from the fitness
 * ledger at the event bus, or the workspace's agents ranked by it. Pure: the
 * gateway reads the ledger with the caller's graph token, and this shapes it.
 */

/** One entry as the ledger answers it (`GET /v1/fitness/agents/:urn`, `@admetos/contracts` `AgentFitness`). */
export interface FitnessEntryView {
  id: string;
  title: string | null;
  window: { from: string; to: string };
  claims: { made: number; open: number; counts: { met: number; missed: number; refuted: number; unevaluable: number } };
  calibration: { rate: number | null; lower: number | null; upper: number | null };
  verification: { passed: number; failed: number };
  spend: { window: { currency: string; micros: number } };
  costPerHeld: number | null;
  fitness: { score: number | null; state: string; evidence: { graded: number } };
  truncated: boolean;
  [k: string]: unknown;
}

/** Most agents the tool lists, and the default. */
export const FITNESS_LIST_MAX = MCP_GRAPH_FITNESS_MAX;
export const FITNESS_LIST_DEFAULT = 10;

/** One line of the ranked list: enough to pick an agent, never its niches or names. */
export function fitnessRow(e: FitnessEntryView, url: string) {
  return {
    id: e.id,
    title: e.title,
    url,
    score: e.fitness.score,
    state: e.fitness.state,
    graded: e.fitness.evidence.graded,
    calibration: e.calibration.rate,
    claims: { ...e.claims.counts, open: e.claims.open },
    verification: { passed: e.verification.passed, failed: e.verification.failed },
    spend: e.spend.window,
    costPerHeld: e.costPerHeld,
  };
}
