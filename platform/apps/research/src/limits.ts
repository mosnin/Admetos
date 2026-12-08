import { parseOrgOverrides, type LimitPolicy } from "@admetos/sdk/ratelimit";

/**
 * Research's rate limits (ADR 0033, decision 11), per minute. `lookup` is a
 * paid synchronous call (search, extract, entities), `run` starts a task,
 * `catalog` searches, describes or calls a catalog tool, `read` reads a task.
 * Each has a cap per caller (a product, a person or an agent) and per
 * workspace, below the providers' own limits.
 */
export const RESEARCH_LIMIT_CLASSES = ["lookup", "run", "catalog", "read"] as const;
export type ResearchLimitClass = (typeof RESEARCH_LIMIT_CLASSES)[number];

export interface ResearchLimits extends LimitPolicy<ResearchLimitClass> {
  /** Requests without a valid token, per address. */
  unauthenticated: number;
  /** `POST /v1/webhooks/parallel`, per address. */
  webhook: number;
}

export const DEFAULT_RESEARCH_LIMITS: ResearchLimits = {
  windowSeconds: 60,
  defaults: {
    lookup: { principal: 60, org: 120 },
    run: { principal: 15, org: 30 },
    catalog: { principal: 60, org: 120 },
    read: { principal: 150, org: 300 },
  },
  orgs: {},
  unauthenticated: 30,
  webhook: 600,
};

export function researchLimits(raw: string | undefined): ResearchLimits {
  return { ...DEFAULT_RESEARCH_LIMITS, orgs: parseOrgOverrides(raw, RESEARCH_LIMIT_CLASSES) };
}
