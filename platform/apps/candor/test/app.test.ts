import { describe, expect, it } from "vitest";
import { appAudience } from "@admetos/sdk/auth";
import { rateLimitedResponseProblems } from "@admetos/conformance";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import { ERROR_STATUS } from "../src/errors.js";
import { DEFAULT_CANDOR_LIMITS } from "../src/limits.js";
import { TOOLS } from "../src/tools.js";
import { ADA, AGENT, ORG_A, world } from "./harness.js";

describe("the edge of the app", () => {
  it("answers health, with the platform's security headers and no-store on every answer", async () => {
    const w = await world();
    const r = await w.call("GET", "/health", null);
    expect(r).toMatchObject({ status: 200, body: { ok: true, service: "candor" } });
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    const missing = await w.call("GET", "/nope", null);
    expect(missing).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(missing.headers.get("content-security-policy")).toBeTruthy();
  });

  it("refuses with closed codes only", async () => {
    const w = await world();
    const seen = [
      await w.call("GET", "/v1/me", null),
      await w.call("GET", "/v1/me", "not-a-token"),
      await w.call("GET", "/v1/settings", await w.agentToken()),
      await w.call("PUT", "/v1/settings", await w.personToken(ADA, "member"), {}),
      await w.call("PUT", "/v1/settings", await w.personToken(ADA, "owner"), "{not json"),
      await w.call("PUT", "/v1/settings", await w.personToken(ADA, "owner"), { retentionDays: 30 }),
      await w.call("GET", "/mcp", null),
      await w.call("POST", "/v1/webhooks/events", null, "{}"),
    ];
    expect(seen.map((r) => [r.status, r.body.error])).toEqual([
      [401, "unauthorized"],
      [401, "unauthorized"],
      [403, "person_required"],
      [403, "forbidden"],
      [400, "invalid_request"],
      [400, "invalid_request"],
      [405, "method_not_allowed"],
      [401, "unauthorized"],
    ]);
    for (const r of seen) {
      expect(Object.keys(ERROR_STATUS)).toContain(r.body.error);
      expect(ERROR_STATUS[r.body.error as keyof typeof ERROR_STATUS]).toBe(r.status);
      expect(typeof r.body.message).toBe("string");
    }
  });

  it("verifies Accounts tokens: expired, wrong audience, wrong issuer, ID tokens and the gateway's own are refused", async () => {
    const w = await world();
    const bad = [
      await w.iss.accessToken({ audience: appAudience("candor"), sub: ADA, expiresIn: Math.floor(Date.now() / 1000) - 120 }),
      await w.iss.accessToken({ audience: appAudience("drive"), sub: ADA }),
      await w.iss.accessToken({ audience: appAudience("candor"), sub: ADA, issuer: "https://accounts.evil.example" }),
      await w.iss.accessToken({ audience: appAudience("candor"), sub: ADA, typ: "JWT" }),
      await w.iss.accessToken({ audience: "urn:admetos:mcp", sub: ADA }),
    ];
    for (const t of bad) expect((await w.call("GET", "/v1/me", t)).status).toBe(401);
    expect((await w.call("POST", "/mcp", await w.iss.accessToken({ audience: "urn:admetos:mcp", sub: ADA }), { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  it("tells a person, an agent and a product apart", async () => {
    const w = await world();
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "member"))).body).toEqual({ org: ORG_A, kind: "person", id: ADA, role: "member" });
    expect((await w.call("GET", "/v1/me", await w.agentToken())).body).toEqual({ org: ORG_A, kind: "agent", id: AGENT.id, role: null });
    expect((await w.call("GET", "/v1/me", await w.appToken())).body.error).toBe("person_required");
    // A person needs openid (a sign-in to Candor); an agent needs drive:app.
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "admin", ORG_A, { scope: "org:read drive:app" }))).status).toBe(403);
    expect((await w.call("GET", "/v1/me", await w.agentToken(AGENT, ORG_A, "wallet:read"))).status).toBe(403);
  });

  it("answers rate-limited requests in ADR 0062's shape", async () => {
    const w = await world({ limiter: memoryLimiter(), limits: { ...DEFAULT_CANDOR_LIMITS, defaults: { ...DEFAULT_CANDOR_LIMITS.defaults, member: { principal: 2, org: 10 } } } });
    const t = await w.personToken(ADA, "member");
    await w.call("GET", "/v1/me", t);
    await w.call("GET", "/v1/me", t);
    const res = await w.app.request("https://candor.sh/v1/me", { headers: { authorization: `Bearer ${t}` } });
    expect(res.status).toBe(429);
    expect(await rateLimitedResponseProblems(res)).toEqual([]);
  });

  it("answers a rate-limited MCP call as a JSON-RPC error with its id (ADR 0062)", async () => {
    const w = await world({ limiter: memoryLimiter(), limits: { ...DEFAULT_CANDOR_LIMITS, defaults: { ...DEFAULT_CANDOR_LIMITS.defaults, mcp: { principal: 1, org: 10 } } } });
    const t = await w.agentToken();
    expect((await w.call("POST", "/mcp", t, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);
    const res = await w.app.request("https://candor.sh/mcp", { method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: "call-7", method: "ping" }) });
    expect(res.status).toBe(429);
    expect(await rateLimitedResponseProblems(res)).toEqual([]);
    const body = (await res.json()) as { jsonrpc: string; id: unknown; error: { code: number; data: { retryAfter: number } } };
    expect(body).toMatchObject({ jsonrpc: "2.0", id: "call-7", error: { code: -32029 } });
    expect(body.error.data.retryAfter).toBeGreaterThan(0);
  });
});

describe("the MCP endpoint", () => {
  it("initializes and lists the agent subset and refuses GET and DELETE", async () => {
    const w = await world();
    const t = await w.agentToken();
    const init = await w.call("POST", "/mcp", t, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(init.body.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    const peopleOnly = new Set(["evidence_set_tier", "review_import", "review_draft", "review_submit", "trust_page_rollback"]);
    const listed = await w.call("POST", "/mcp", t, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(listed.body.result.tools.map((x: { name: string }) => x.name)).toEqual(TOOLS.map(x => x.name).filter(n => !peopleOnly.has(n)));
    expect((await w.call("POST", "/mcp", t, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "no_such_tool" } })).body.error.code).toBe(-32602);
    expect((await w.call("POST", "/mcp", t, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await w.call("GET", "/mcp", t)).status).toBe(405);
    expect((await w.call("DELETE", "/mcp", t)).status).toBe(405);
  });

  it("refuses a product's machine token and a token without drive:app", async () => {
    const w = await world();
    expect((await w.call("POST", "/mcp", await w.appToken(), { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(403);
    expect((await w.call("POST", "/mcp", await w.agentToken(AGENT, ORG_A, "wallet:read"), { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(403);
  });
});
