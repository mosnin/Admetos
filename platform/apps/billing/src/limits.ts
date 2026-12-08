import { parseOrgOverrides, type LimitPolicy } from "@admetos/sdk/ratelimit";

/**
 * Billing's rate limits (ADR 0023, specs/billing.md "Rate limits").
 *
 * Authenticated routes count per principal in an org and per org, in three
 * classes. A principal is a product (its manifest id, shared by its clients
 * and machine tokens) or a person (their user id). Operators are counted per
 * operator, across orgs. Requests without a token are counted per network
 * address, stricter than any authenticated cap, and so are the x402 payment
 * resource and the card webhook, which take no bearer token.
 */
export const BILLING_LIMIT_CLASSES = ["read", "meter", "manage"] as const;
export type BillingLimitClass = (typeof BILLING_LIMIT_CLASSES)[number];

export interface BillingLimits extends LimitPolicy<BillingLimitClass> {
  /** Every operator route, per operator (a person acting across orgs, so no org cap). */
  operator: number;
  /** Requests without a valid token, per address (IPv4, or an IPv6 /64). */
  unauthenticated: number;
  /** `GET` and `POST /v1/x402/:intentId`, per address: each paid request costs a facilitator settlement. */
  payment: number;
  /** `POST /v1/webhooks/card`, per address: signed by the processor, which retries a refusal. */
  webhook: number;
}

/**
 * Per minute. `meter` is the hot path, every product action that costs
 * money: usage, holds, captures, releases. `read` is the wallet, ledger,
 * budgets and a hold. `manage` changes what the wallet allows or starts a
 * top-up: budgets, challenges, card checkouts, imports. An org cap is a few
 * principals' worth, so one runaway product cannot use up its org's room.
 */
export const DEFAULT_BILLING_LIMITS: BillingLimits = {
  windowSeconds: 60,
  defaults: {
    meter: { principal: 1200, org: 3000 },
    read: { principal: 300, org: 600 },
    manage: { principal: 60, org: 120 },
  },
  orgs: {},
  operator: 60,
  unauthenticated: 30,
  payment: 20,
  webhook: 120,
};

/** The defaults with per-org overrides from `RATE_LIMITS` (JSON). Throws on a malformed value. */
export function billingLimits(raw: string | undefined): BillingLimits {
  return { ...DEFAULT_BILLING_LIMITS, orgs: parseOrgOverrides(raw, BILLING_LIMIT_CLASSES) };
}
