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
 * Per minute. `call` is `tools/call` (every core tool included: one search
 * fans out to every app). `list` is everything else a token sends:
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

/**
 * The bucket an address counts in: an IPv4 address as is, an IPv6 address by
 * its /64, the smallest block one subscriber is normally given (counting per
 * address would hand one caller 2^64 buckets).
 */
export function addressBucket(ip: string): string {
  const v = ip.trim().toLowerCase();
  if (!v.includes(":")) return v || "unknown";
  // An IPv4 address written as IPv6 is that IPv4 address.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v);
  if (mapped) return mapped[1]!;
  const [head = "", tail] = v.split("::", 2);
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // An embedded IPv4 tail fills the last two groups; it never reaches the /64.
  const missing = Math.max(0, 8 - left.length - right.length);
  const groups = tail === undefined ? left : [...left, ...Array<string>(missing).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => (g || "0").replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}
