import { parseOrgOverrides, type LimitPolicy } from "@admetos/sdk/ratelimit";

/**
 * The gateway's rate limits (ADR 0023, specs/mcp-gateway.md "Rate limits").
 * Two classes of authenticated request, each capped per principal (a person's
 * `sub` or an agent's) in an org and per org across all its principals, and a
 * stricter cap on unauthenticated requests per network address.
 */
export const GATEWAY_LIMIT_CLASSES = ["call", "list"] as const;
export type GatewayLimitClass = (typeof GATEWAY_LIMIT_CLASSES)[number];

export interface GatewayLimits extends LimitPolicy<GatewayLimitClass> {
  /** Requests without a valid token, per address (IPv4, or an IPv6 /64), per window. */
  unauthenticated: number;
}

/**
 * Per minute. `call` is `tools/call` (every core tool included: a search can
 * fan out across a window of products). `list` is everything else a token sends:
 * `initialize`, `tools/list`, `ping`, notifications, unknown methods. An org
 * cap is five principals' worth, so one runaway agent cannot use up its
 * org's room alone.
 */
export const DEFAULT_GATEWAY_LIMITS: GatewayLimits = {
  windowSeconds: 60,
  defaults: {
    call: { principal: 120, org: 600 },
    list: { principal: 60, org: 300 },
  },
  orgs: {},
  unauthenticated: 30,
};

/** The defaults with per-org overrides from `RATE_LIMITS` (JSON, see the README). Throws on a malformed value. */
export function gatewayLimits(raw: string | undefined): GatewayLimits {
  return { ...DEFAULT_GATEWAY_LIMITS, orgs: parseOrgOverrides(raw, GATEWAY_LIMIT_CLASSES) };
}

/** The bucket an address counts in (IPv4 as is, IPv6 by its /64): shared with billing, so it lives in the SDK. */
export { addressBucket } from "@admetos/sdk/ratelimit";
