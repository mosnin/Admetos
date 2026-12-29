import { addressBucket, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger } from "@admetos/sdk/trace";
import { fileDiagnostic } from "./diagnostics.js";
import { sha256Hex } from "./util.js";

const log = createLogger("drive");

/** Per minute: what one file request, and one address, may ask of the file request endpoints (ADR 0053 decision 18). */
export interface RequestLimits {
  token: number;
  address: number;
}
export const DEFAULT_REQUEST_LIMITS: RequestLimits = { token: 300, address: 600 };

/**
 * Count one call to a file request's endpoints against its token and its address, before the token is looked
 * up, so a bad token and a good one are counted alike and a refusal says nothing about which it was. The key
 * names the token's digest, never the token. Seconds to wait when either is spent; null when there is room,
 * and when the limiter cannot answer (a throughput guard, open like Drive's other transfer limits).
 */
export async function takeRequest(limiter: RateLimiter, limits: RequestLimits, token: string, address: string): Promise<number | null> {
  const digest = (await sha256Hex(token)).slice(0, 32);
  const bucket = addressBucket(address || "unknown");
  try {
    for (const [scope, key, max] of [
      [`request:${digest}`, `drive:request:${digest}`, limits.token],
      [`ip:${bucket}`, `drive:request:ip:${bucket}`, limits.address],
    ] as const) {
      const r = await limiter.take(scope, [{ key, max, windowSeconds: 60 }]);
      if (!r.ok) return r.retryAfterSeconds;
    }
  } catch (err) {
    log.warn("rate limiter unavailable; allowed", { class: "request", failed: "open", ...fileDiagnostic(err) });
  }
  return null;
}
