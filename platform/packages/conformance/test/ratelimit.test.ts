import { describe, expect, it } from "vitest";
import { rateLimitedResponse } from "@admetos/sdk/ratelimit";
import { rateLimitedResponseProblems } from "../src/index.js";

describe("rateLimitedResponseProblems (ADR 0062)", () => {
  it("passes the SDK's refusal, plain and JSON-RPC", async () => {
    expect(await rateLimitedResponseProblems(rateLimitedResponse(30))).toEqual([]);
    expect(await rateLimitedResponseProblems(rateLimitedResponse(5, { rpc: { id: null } }))).toEqual([]);
    const withMessage = Response.json({ error: "Too many tries. Wait a minute.", code: "rate_limited", retryAfter: 60 }, { status: 429, headers: { "retry-after": "60" } });
    expect(await rateLimitedResponseProblems(withMessage)).toEqual([]);
  });

  it("names each way a refusal falls short", async () => {
    const bare = new Response("slow down", { status: 429 });
    expect(await rateLimitedResponseProblems(bare)).toEqual(["no Retry-After header", "the body is not JSON"]);

    const date = Response.json({ error: "too_many" }, { status: 503, headers: { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT", "cache-control": "public, max-age=60" } });
    expect(await rateLimitedResponseProblems(date)).toEqual([
      "answered 503, not 429",
      'Retry-After is "Wed, 21 Oct 2026 07:28:00 GMT", not whole seconds',
      "a refusal may be cached (public, max-age=60)",
      'neither error nor code is "rate_limited" (error is "too_many")',
    ]);

    const mismatch = Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32000, data: { retryAfter: 9 } } }, { status: 429, headers: { "retry-after": "0" } });
    expect(await rateLimitedResponseProblems(mismatch)).toEqual([
      "Retry-After is 0: a client would retry at once",
      "the JSON-RPC error code is -32000, not -32029",
      "data.retryAfter is 9, not the header's 0",
    ]);
  });
});
