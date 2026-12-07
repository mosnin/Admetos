import { parseOrgOverrides, type LimitPolicy } from "@admetos/sdk/ratelimit";

/**
 * The bus's rate limits (ADR 0023, specs/events.md "Rate limits"), per app in
 * an org (the principal: every client and machine token of one app) and per
 * org across its apps. Only the API is limited; deliveries and their retries
 * run on the queue and are never counted here.
 */
export const BUS_LIMIT_CLASSES = ["publish", "manage"] as const;
export type BusLimitClass = (typeof BUS_LIMIT_CLASSES)[number];

/**
 * Per minute. `publish` is `POST /v1/events` (up to 100 events a request).
 * `manage` is every subscription and failed-delivery route: creating,
 * listing, deleting, enabling, redelivering.
 */
export const DEFAULT_BUS_LIMITS: LimitPolicy<BusLimitClass> = {
  windowSeconds: 60,
  defaults: {
    publish: { principal: 600, org: 1200 },
    manage: { principal: 60, org: 120 },
  },
  orgs: {},
};

/** The defaults with per-org overrides from `RATE_LIMITS` (JSON). Throws on a malformed value. */
export function busLimits(raw: string | undefined): LimitPolicy<BusLimitClass> {
  return { ...DEFAULT_BUS_LIMITS, orgs: parseOrgOverrides(raw, BUS_LIMIT_CLASSES) };
}
