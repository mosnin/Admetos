import { parseOrgOverrides, type LimitPolicy } from "@admetos/sdk/ratelimit";

/**
 * Candor's rate limits (specs/candor.md, "Limits"; ADR 0062), per minute.
 * `member` is a member route, `mcp` a call on the MCP endpoint; each has a
 * cap per caller (a person or an agent) and per workspace. The portal's
 * limits (per address and per org) and the code limits of ADR 0014 land with
 * the portal in M4.
 */
export const CANDOR_LIMIT_CLASSES = ["member", "mcp"] as const;
export type CandorLimitClass = (typeof CANDOR_LIMIT_CLASSES)[number];

export interface CandorLimits extends LimitPolicy<CandorLimitClass> {
  /** Requests without a valid token, and failed tokens, per address. */
  unauthenticated: number;
  /** `POST /v1/webhooks/events` and `POST /auth/backchannel-logout`, per address. */
  inbound: number;
}

export const DEFAULT_CANDOR_LIMITS: CandorLimits = {
  windowSeconds: 60,
  defaults: {
    member: { principal: 300, org: 600 },
    mcp: { principal: 120, org: 240 },
  },
  orgs: {},
  unauthenticated: 60,
  inbound: 600,
};

/** The defaults, with per-workspace overrides from the RATE_LIMITS variable (malformed: throws). */
export function candorLimits(raw: string | undefined): CandorLimits {
  return { ...DEFAULT_CANDOR_LIMITS, orgs: parseOrgOverrides(raw, CANDOR_LIMIT_CLASSES) };
}
