import { describe, expect, it, vi } from "vitest";
import { withTrace } from "@admetos/sdk/trace";
import { createGateway, CORE_TOOLS } from "../src/gateway.js";
import { eventFields, gatewayEvents, gatewayOperations, MCP_LOG_SCHEMA, requestFields } from "../src/telemetry.js";

describe("operational disclosure", () => {
  it("limits all event names, attributes, counts and error categories to the public vocabulary", () => {
    const privateText = "distinctive-private-detail";
    const secret = { key: privateText, toString() { throw Error("Never stringify a payload"); } };
    for (const event of gatewayEvents) {
      expect(eventFields({ event, receipt: privateText, args: secret, org: privateText, handle: privateText,
        entry: privateText, traceId: privateText, argumentsHash: privateText, fields: [privateText],
        principal: privateText, reason: privateText, approvals: [privateText], op: secret, retryAfter: 12,
        effect: "external", recorded: secret, count: NaN, code: 124, outcome: "failed", rows: -1,
        budgets: [privateText], used: secret, enforced: false, countOverride: 0,
      })).toEqual({ schema: MCP_LOG_SCHEMA, event, cause: "other", effect: "external", outcome: "failed", enforced: false, retryAfter: 12 });
    }
    expect(eventFields({ event: privateText, principal: { kind: privateText }, rows: 2 ** 31, outcome: privateText }))
      .toEqual({ schema: MCP_LOG_SCHEMA, event: "mcp.other" });
    for (const [reason, cause] of [
      ["timed out", "deadline"], ["Product definition differs from its review", "definition_mismatch"],
      ["response too large", "size"], ["catalog busy", "capacity"], ["timed out " + privateText, "other"],
    ]) expect(eventFields({ event: "mcp.app_unavailable", reason })).toMatchObject({ cause });
    const available = new Set<string>(gatewayOperations);
    for (const tool of CORE_TOOLS) expect(available.has(tool.name)).toBe(true);
    expect(requestFields({
      "admetos.org": privateText, "admetos.app": privateText, schema: privateText, msg: privateText,
      "admetos.catalog.hits": 2, "admetos.catalog.more": true, "admetos.catalog.loads": 1.5,
      "admetos.mcp.operation": privateText, "admetos.mcp.policy": "allow", "admetos.mcp.recovery": "conflict",
      "admetos.search.matches": secret, "url.path": privateText, "admetos.mcp.principal": privateText,
    })).toEqual({ schema: MCP_LOG_SCHEMA, "admetos.catalog.hits": 2, "admetos.catalog.more": true,
      "admetos.mcp.policy": "allow", "admetos.mcp.recovery": "conflict" });
  });

  it("keeps the failure classification and counters even with a non-sampled trace, without caller or dependency text", async () => {
    const lines: string[] = [];
    const gateway = createGateway({
      enterprise: true, origin: "https://gateway.example.org", issuer: "https://issuer.example.org",
      log: value => { lines.push(JSON.stringify(value)); },
      verify: async () => ({
        kind: "person", sub: "usr_secretid", scope: "context:read",
        org: { id: "org_secretid", slug: "secret", name: "Secret", role: "member" },
      }),
      accounts: {
        catalog: async () => [{ id: "secret-app", name: "Secret", mcp: "https://secret.example.org/mcp",
          scopes: ["context:read"], tools: [{ name: "secret_tool", effect: "read" }] }],
        exchange: async () => { throw Error("private text from an authorization response"); },
        graphToken: async () => { throw Error("unexpected access"); },
      },
      resolve: async () => { throw Error("unexpected lookup"); },
      fetch: async () => { throw Error("unexpected request"); },
    });
    const handler = withTrace("mcp", req => gateway.fetch(req), { pathLabel: "/:workspace", project: requestFields });
    const log = vi.spyOn(console, "log").mockImplementation((s: string) => void lines.push(s));
    try {
      const res = await handler(new Request("https://gateway.example.org/secret", {
        method: "POST", headers: {
          "content-type": "application/json", authorization: "Bearer private-credential",
          traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: "private-id", method: "tools/call",
          params: { name: "admetos_search", arguments: { query: "confidential phrase" } } }),
      }));
      expect(res.status).toBe(200);
      expect(lines.map(line => JSON.parse(line))).toEqual([
        { schema: MCP_LOG_SCHEMA, event: "mcp.app_unavailable", op: "tools/list", cause: "other" },
        expect.objectContaining({ schema: MCP_LOG_SCHEMA, msg: "request", method: "POST", status: 200, path: "/:workspace",
          "admetos.mcp.principal": "person", "admetos.mcp.operation": "admetos_search",
          "admetos.catalog.unavailable": 1, "admetos.catalog.apps": 1 }),
      ]);
      expect(lines.join(" ")).not.toMatch(/secret|private|confidential|Bearer/i);
    } finally {
      log.mockRestore();
    }
  });
});
