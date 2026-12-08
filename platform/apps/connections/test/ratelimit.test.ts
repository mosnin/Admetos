import { describe, expect, it } from "vitest";
import { rateLimitedResponseProblems } from "@admetos/conformance";
import { LIMITS } from "../src/app.js";
import { agentToken, harness, productToken } from "./harness.js";

// ADR 0062 at Connections: authenticated calls count per principal and per org, failing tokens and webhook
// signatures per address, and only failures are ever refused for their address.

const FROM = { "cf-connecting-ip": "203.0.113.20" };

describe("rate limits", () => {
  it("refuses failing tokens past the limit and still serves a valid token from the same address", async () => {
    const h = harness();
    const bad = () => h.app.request("/v1/toolkits", { headers: { ...FROM, authorization: "Bearer not-a-token" } });
    for (let i = 0; i < LIMITS.credentialFailures; i++) expect((await bad()).status).toBe(401);
    const refused = await bad();
    expect(await rateLimitedResponseProblems(refused)).toEqual([]);
    // One address shared by many callers (an office, a carrier NAT): the valid ones keep working.
    expect((await h.call("GET", "/v1/toolkits", productToken(), undefined, FROM)).status).toBe(200);
    // Another address has its own budget.
    expect((await h.app.request("/v1/toolkits", { headers: { "cf-connecting-ip": "198.51.100.1", authorization: "Bearer not-a-token" } })).status).toBe(401);
  });

  it("answers /mcp's failing tokens past the limit with a JSON-RPC refusal, and serves an agent behind the same address", async () => {
    const h = harness();
    const bad = () => h.app.request("/mcp", { method: "POST", headers: { ...FROM, authorization: "Bearer nope", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    for (let i = 0; i < LIMITS.credentialFailures; i++) expect((await bad()).status).toBe(401);
    const refused = await bad();
    expect(await rateLimitedResponseProblems(refused)).toEqual([]);
    expect((await h.call("POST", "/mcp", agentToken(), { jsonrpc: "2.0", id: 2, method: "tools/list" }, FROM)).status).toBe(200);
  });

  it("caps one agent's /mcp calls a minute and names the request's id in the refusal", async () => {
    const h = harness();
    const token = await agentToken();
    for (let i = 0; i < LIMITS.mcp.principal; i++) expect((await h.rpc(token, "tools/list")).status).toBe(200);
    const refused = await h.app.request("/mcp", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: "last", method: "tools/list" }) });
    expect(await rateLimitedResponseProblems(refused.clone())).toEqual([]);
    expect(((await refused.json()) as { id: unknown }).id).toBe("last");
    // Another agent in the org has its own count.
    expect((await h.rpc(agentToken({ agent: "agt_fedcba9876543210" }), "tools/list")).status).toBe(200);
  });

  it("caps one product's /v1/execute calls a minute", async () => {
    const h = harness();
    const token = await productToken();
    const exec = () => h.app.request("/v1/execute", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ tool: "GMAIL_SEND_EMAIL", arguments: {} }) });
    for (let i = 0; i < LIMITS.execute.principal; i++) expect((await exec()).status).not.toBe(429);
    expect(await rateLimitedResponseProblems(await exec())).toEqual([]);
  });

  it("refuses failing webhook signatures past the limit", async () => {
    const h = harness({ webhooks: { github: "hook-secret" } });
    const hook = () => h.app.request("/v1/webhooks/github", { method: "POST", headers: { ...FROM, "content-type": "application/json", "x-hub-signature-256": "sha256=00", "x-github-event": "ping" }, body: "{}" });
    for (let i = 0; i < LIMITS.signatureFailures; i++) expect((await hook()).status).toBe(401);
    expect(await rateLimitedResponseProblems(await hook())).toEqual([]);
  });

  it("reads no /mcp body over 1 MiB", async () => {
    const h = harness();
    const res = await h.app.request("/mcp", { method: "POST", headers: { authorization: `Bearer ${await agentToken()}`, "content-type": "application/json" }, body: "x".repeat(1024 * 1024 + 1) });
    expect(res.status).toBe(413);
  });
});
