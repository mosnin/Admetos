import { DEFAULT_HOP_LIMIT, MAX_HOP_LIMIT } from "@admetos/contracts";
import { parseOrgOverrides, type LimitPolicy } from "@admetos/sdk/ratelimit";

/**
 * The bus's rate limits (ADR 0023, specs/events.md "Rate limits"), per app in
 * an org (the principal: every client and machine token of one app) and per
 * org across its apps. Only the API is limited; deliveries and their retries
 * run on the queue and are never counted here.
 */
export const BUS_LIMIT_CLASSES = ["publish", "manage", "consume"] as const;
export type BusLimitClass = (typeof BUS_LIMIT_CLASSES)[number];

/**
 * Per minute. `publish` is `POST /v1/events` (up to 100 events a request).
 * `manage` is every subscription and failed-delivery route: creating,
 * listing, deleting, enabling, redelivering, and creating or deleting a pull
 * consumer. `consume` is a pull consumer's pull, ack, nack and extend (ADR
 * 0024): the hot path of a worker, so it has its own room.
 */
export const DEFAULT_BUS_LIMITS: LimitPolicy<BusLimitClass> = {
  windowSeconds: 60,
  defaults: {
    publish: { principal: 600, org: 1200 },
    manage: { principal: 60, org: 120 },
    consume: { principal: 1200, org: 3000 },
  },
  orgs: {},
};

/** The defaults with per-org overrides from `RATE_LIMITS` (JSON). Throws on a malformed value. */
export function busLimits(raw: string | undefined): LimitPolicy<BusLimitClass> {
  return { ...DEFAULT_BUS_LIMITS, orgs: parseOrgOverrides(raw, BUS_LIMIT_CLASSES) };
}

/**
 * Hop limits per org (ADR 0024): `HOP_LIMITS`, a var holding JSON
 * `{"<org id>": 4}`. An org without an entry gets `DEFAULT_HOP_LIMIT`.
 * Values are whole numbers from 1 to `MAX_HOP_LIMIT`; anything else throws, so
 * the caller can log it and keep the defaults.
 */
export function parseHopLimits(raw: string | undefined): Record<string, number> {
  if (!raw || !raw.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("HOP_LIMITS must be an object of org ids");
  const out: Record<string, number> = {};
  for (const [org, v] of Object.entries(parsed)) {
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > MAX_HOP_LIMIT) throw new Error(`HOP_LIMITS.${org} must be a whole number from 1 to ${MAX_HOP_LIMIT}`);
    out[org] = v as number;
  }
  return out;
}

/** The hop limit of `orgId` under `limits`. */
export function hopLimitFor(limits: Record<string, number>, orgId: string): number {
  return Object.hasOwn(limits, orgId) ? limits[orgId]! : DEFAULT_HOP_LIMIT;
}
