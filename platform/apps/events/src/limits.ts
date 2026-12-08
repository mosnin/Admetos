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
 * A per-org table of whole numbers from a var holding JSON `{"<org id>": n}`.
 * Values are whole numbers from 1 to `max`; anything else throws, so the
 * caller can log it and keep the defaults.
 */
function parseOrgNumbers(raw: string | undefined, name: string, max: number): Record<string, number> {
  if (!raw || !raw.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${name} must be an object of org ids`);
  const out: Record<string, number> = {};
  for (const [org, v] of Object.entries(parsed)) {
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > max) throw new Error(`${name}.${org} must be a whole number from 1 to ${max}`);
    out[org] = v as number;
  }
  return out;
}

/**
 * Hop limits per org (ADR 0024): `HOP_LIMITS`, a var holding JSON
 * `{"<org id>": 4}`. An org without an entry gets `DEFAULT_HOP_LIMIT`.
 * Values are whole numbers from 1 to `MAX_HOP_LIMIT`; anything else throws, so
 * the caller can log it and keep the defaults.
 */
export function parseHopLimits(raw: string | undefined): Record<string, number> {
  return parseOrgNumbers(raw, "HOP_LIMITS", MAX_HOP_LIMIT);
}

/** The hop limit of `orgId` under `limits`. */
export function hopLimitFor(limits: Record<string, number>, orgId: string): number {
  return Object.hasOwn(limits, orgId) ? limits[orgId]! : DEFAULT_HOP_LIMIT;
}

/**
 * Webhook deliveries one subscription may have in flight (sent and not yet
 * delivered, dead-lettered or dropped; retries included), ADR 0024 amendment.
 * Past it, deliveries wait in order and are sent as slots free. Conservative:
 * one queue batch's worth, so a slow receiver is never asked to take more
 * than ten at once.
 */
export const DEFAULT_INFLIGHT_LIMIT = 10;
export const MAX_INFLIGHT_LIMIT = 100;

/**
 * In-flight limits per org: `INFLIGHT_LIMITS`, a var holding JSON
 * `{"<org id>": 25}`, applying to each subscription in that org. Whole numbers
 * from 1 to `MAX_INFLIGHT_LIMIT`; anything else throws, so the caller can log
 * it and keep the default.
 */
export function parseInflightLimits(raw: string | undefined): Record<string, number> {
  return parseOrgNumbers(raw, "INFLIGHT_LIMITS", MAX_INFLIGHT_LIMIT);
}

/** The in-flight limit of each subscription in `orgId` under `limits`. */
export function inflightLimitFor(limits: Record<string, number>, orgId: string): number {
  return Object.hasOwn(limits, orgId) ? limits[orgId]! : DEFAULT_INFLIGHT_LIMIT;
}

/**
 * Unlinked follow-ups (ADR 0024 amendment): agent events that name no cause
 * but land on a record the publishing app was handed an event about, by
 * another actor, within `UNLINKED_WINDOW_MS`. Counted per agent (`principal`)
 * and per org, per hour. Within the budget they are stored and flagged; past
 * it the request is refused with 429 until the bucket refills.
 */
export type UnlinkedClass = "unlinked";
export const DEFAULT_UNLINKED_BUDGET: LimitPolicy<UnlinkedClass> = {
  windowSeconds: 3600,
  defaults: { unlinked: { principal: 30, org: 300 } },
  orgs: {},
};
/** How soon after a receipt an uncaused agent event on the same record counts as following it. */
export const UNLINKED_WINDOW_MS = 2 * 60 * 1000;
