import { describe, expect, it, vi } from "vitest";
import { rateLimitedResponseProblems } from "@admetos/conformance";
import { memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { LIMITS } from "../src/app.js";
import type { InstallFlow } from "../src/installs.js";
import { agentToken, harness, manageToken } from "./harness.js";

// ADR 0062 at Messaging: failing tokens and webhook signatures count per address and only they are
// refused for it; the install callback, which has no credential until its state is read, counts every
// request. A limiter that cannot answer refuses.

const FROM = { "cf-connecting-ip": "203.0.113.20" };
/** A limiter on a clock that does not move: the buckets refill with time, so a slow run would otherwise get its tokens back mid-test. */
const still = () => memoryLimiter({ now: () => 1_800_000_000_000 });

describe("rate limits", () => {
  it("refuses failing tokens past the limit and still serves a valid token from the same address", async () => {
    const h = harness({ limiter: still() });
    const bad = () => h.app.request("/v1/manage/state", { headers: { ...FROM, authorization: "Bearer not-a-token" } });
    for (let i = 0; i < LIMITS.credentialFailures; i++) expect((await bad()).status).toBe(401);
    expect(await rateLimitedResponseProblems(await bad())).toEqual([]);
    // One address shared by many callers (an office, a carrier NAT): the valid ones keep working.
    const ok = await h.app.request("/v1/manage/state", { headers: { ...FROM, authorization: `Bearer ${await manageToken()}` } });
    expect(ok.status).toBe(200);
    // Another address has its own budget.
    expect((await h.app.request("/v1/manage/state", { headers: { "cf-connecting-ip": "198.51.100.1", authorization: "Bearer not-a-token" } })).status).toBe(401);
  });

  it("answers /mcp's failing tokens past the limit with a JSON-RPC refusal, and serves an agent behind the same address", async () => {
    const h = harness({ limiter: still() });
    const rpc = (token: string) =>
      h.app.request("/mcp", { method: "POST", headers: { ...FROM, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    for (let i = 0; i < LIMITS.credentialFailures; i++) expect((await rpc("nope")).status).toBe(401);
    expect(await rateLimitedResponseProblems(await rpc("nope"))).toEqual([]);
    expect((await rpc(await agentToken())).status).toBe(200);
  });

  it("refuses unsigned webhook deliveries past the limit and still takes a signed one from the same address", async () => {
    const h = harness({ limiter: still() });
    const forged = () => h.app.request("/v1/inbound", { method: "POST", headers: { ...FROM, "content-type": "application/json" }, body: "{}" });
    for (let i = 0; i < LIMITS.signatureFailures; i++) expect((await forged()).status).toBe(401);
    expect(await rateLimitedResponseProblems(await forged())).toEqual([]);
    const d = await h.provider.delivery({ id: "dlv_signed", channel: "imessage", from: "+15550100199", text: "hello", at: h.state.clock });
    d.headers.set("cf-connecting-ip", FROM["cf-connecting-ip"]);
    expect((await h.app.request("/v1/inbound", { method: "POST", headers: d.headers, body: d.body })).status).toBe(204);
  });

  it("counts every install callback for the address", async () => {
    let finished = 0;
    const flow: InstallFlow = {
      provider: "slack",
      start: async () => ({ url: "https://slack.example/oauth" }),
      finish: async () => (finished++, { redirect: "https://accounts.admetos.org/messaging?install=expired" }),
      remove: async () => false,
    };
    const h = harness({ installs: () => [flow], limiter: still() });
    const back = () => h.app.request("/v1/installs/slack/callback?state=guess&code=x", { headers: FROM });
    for (let i = 0; i < LIMITS.unauthenticated; i++) expect((await back()).status).toBe(302);
    expect(await rateLimitedResponseProblems(await back())).toEqual([]);
    // The refused request never reached the state lookup.
    expect(finished).toBe(LIMITS.unauthenticated);
    expect((await h.app.request("/v1/installs/slack/callback?state=guess&code=x", { headers: { "cf-connecting-ip": "198.51.100.1" } })).status).toBe(302);
  });

  it("writes one ratelimit.tripped line for a flood, though the Worker builds an app per request", async () => {
    const limiter = still();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const bad = () => harness({ limiter }).app.request("/v1/manage/state", { headers: { "cf-connecting-ip": "192.0.2.77", authorization: "Bearer not-a-token" } });
      for (let i = 0; i < LIMITS.credentialFailures; i++) expect((await bad()).status).toBe(401);
      for (let i = 0; i < 5; i++) expect((await bad()).status).toBe(429);
      const tripped = warn.mock.calls.filter(([line]) => String(line).includes("ratelimit.tripped"));
      expect(tripped).toHaveLength(1);
      expect(String(tripped[0]![0])).not.toContain("192.0.2");
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses rather than serve uncounted when the limiter cannot answer", async () => {
    const down: RateLimiter = { take: () => Promise.reject(new Error("counter unavailable")) };
    const h = harness({ limiter: down });
    const res = await h.app.request("/v1/inbound", { method: "POST", headers: { ...FROM, "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    // A valid token is never looked up against the limiter.
    expect((await h.app.request("/v1/manage/state", { headers: { ...FROM, authorization: `Bearer ${await manageToken()}` } })).status).toBe(200);
  });
});
