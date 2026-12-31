import { RATE_LIMITED, RATE_LIMITED_RPC_CODE } from "@admetos/sdk/ratelimit";

/**
 * What is wrong with a product's answer to a request a rate limit refused
 * (ADR 0062): an empty list when it is the contract's 429. Offline and
 * deterministic: hand it the response the product gave once its limit was
 * spent (with its own limiter in memory and a fixed clock).
 *
 * - status 429;
 * - `Retry-After` in whole seconds, at least 1 (never an HTTP date);
 * - the body carries the same wait: `{error: "rate_limited", retryAfter}`
 *   (or `{error: "<message>", code: "rate_limited", retryAfter}`), or for a
 *   JSON-RPC request an error with code -32029 and `data.retryAfter`;
 * - never cached.
 */
export async function rateLimitedResponseProblems(res: Response): Promise<string[]> {
  return check(res, false);
}

/** Check a 429 on the per-request MCP 2026-07-28 profile, including the positive application code. */
export async function mcpRateLimitProblems(res: Response): Promise<string[]> {
  return check(res, true);
}

async function check(res: Response, modern: boolean): Promise<string[]> {
  const problems: string[] = [];
  if (res.status !== 429) problems.push(`answered ${res.status}, not 429`);
  const header = res.headers.get("retry-after");
  const wait = header !== null && /^\d+$/.test(header.trim()) ? Number(header.trim()) : undefined;
  if (header === null) problems.push("no Retry-After header");
  else if (wait === undefined) problems.push(`Retry-After is ${JSON.stringify(header)}, not whole seconds`);
  else if (!Number.isSafeInteger(wait)) problems.push("Retry-After exceeds the safe integer range");
  else if (wait < 1) problems.push("Retry-After is 0: a client would retry at once");
  const cache = res.headers.get("cache-control") ?? "";
  if (modern && !/(^|,)\s*no-store\s*(,|$)/i.test(cache)) problems.push("the per-request throttle must specify no-store");
  if (/\b(public|max-age=[1-9])/i.test(cache)) problems.push(`a refusal may be cached (${cache})`);
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    problems.push("the body is not JSON");
    return problems;
  }
  const b = (body ?? {}) as Record<string, unknown>;
  const rpc = b.jsonrpc === "2.0" ? ((b.error ?? {}) as Record<string, unknown>) : undefined;
  if (rpc) {
    const expected = modern ? 32029 : RATE_LIMITED_RPC_CODE;
    if (rpc.code !== expected) problems.push(`the JSON-RPC error code is ${String(rpc.code)}, not ${expected}`);
    if (modern && (typeof rpc.message !== "string" || "result" in b || (b.id !== undefined &&
        !(typeof b.id === "string" && b.id.length <= 256) && !Number.isSafeInteger(b.id)))) {
      problems.push("the rate-limit response has an invalid MCP envelope");
    }
    const data = (rpc.data ?? {}) as Record<string, unknown>;
    if (wait !== undefined && data.retryAfter !== wait) problems.push(`data.retryAfter is ${String(data.retryAfter)}, not the header's ${wait}`);
  } else {
    if (modern) problems.push("expected a JSON-RPC error");
    // A product whose `error` already carries the message a person reads names the code in `code` instead.
    if (b.error !== RATE_LIMITED && b.code !== RATE_LIMITED) problems.push(`neither error nor code is "${RATE_LIMITED}" (error is ${JSON.stringify(b.error)})`);
    if (wait !== undefined && b.retryAfter !== wait) problems.push(`retryAfter is ${String(b.retryAfter)}, not the header's ${wait}`);
  }
  return problems;
}
