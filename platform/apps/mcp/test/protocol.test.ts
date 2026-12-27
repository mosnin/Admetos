import { describe, expect, it } from "vitest";
import { MCP_STATELESS_VERSION } from "@admetos/contracts";
import { createGateway, type GatewayDeps } from "../src/gateway.js";
import { MAX_REQUEST_BYTES, parseJson, readJson, TooDeep, TooLarge } from "@admetos/sdk/mcp-wire";
import { openSession } from "../src/downstream.js";

const origin = "https://mcp.admetos.org";
const caller = { kind: "person" as const, sub: "usr_ada00001", scope: "org:read", org: { id: "org_acme0001", slug: "acme", name: "Acme", role: "member" as const } };
const unreachable = async (): Promise<never> => { throw new Error("unexpected network call"); };
const makeGateway = (options: Pick<GatewayDeps, "enterprise" | "browserOrigins"> = {}) => createGateway({
  ...options,
  issuer: "https://accounts.admetos.org", origin, verify: async () => caller, resolve: unreachable, fetch: unreachable,
  accounts: { catalog: async () => [], graphToken: unreachable, exchange: unreachable },
  log: () => undefined,
});
const version = MCP_STATELESS_VERSION;
const meta = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} };
async function send(method: string, params: Record<string, unknown> = {}, extra: Record<string, string> = {}, id: unknown = "test") {
  const res = await makeGateway().fetch(new Request(origin + "/acme", {
    method: "POST",
    headers: {
      authorization: "Bearer test", "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-method": method, "mcp-protocol-version": version,
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}), ...extra,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { _meta: meta, ...params } }),
  }));
  expect(res.headers.get("cache-control")).toContain("no-store");
  return { status: res.status, body: await res.json() };
}

describe("per-request metadata and dual-era HTTP", () => {
  it("discovers, lists and calls without initialize, a session or a shared cache", async () => {
    expect(await send("server/discover")).toMatchObject({
      status: 200, body: { id: "test", result: { resultType: "complete", supportedVersions: expect.arrayContaining([version]), capabilities: { tools: {} },
        cacheScope: "private", ttlMs: 0, _meta: { "io.modelcontextprotocol/serverInfo": { name: "admetos" } } } },
    });
    expect(await send("tools/list")).toMatchObject({ status: 200, body: { result: { tools: expect.any(Array), resultType: "complete", ttlMs: 0, cacheScope: "private" } } });
    const tool = { name: "admetos_search" };
    expect(await send("tools/call", tool, { "mcp-name": "=?base64?" + btoa(tool.name) + "?=" })).toMatchObject({
      status: 200, body: { result: { resultType: "complete", structuredContent: { apps: [] } } },
    });
    for (const method of ["initialize", "ping", "other"]) {
      expect(await send(method)).toMatchObject({ status: 404, body: { error: { code: -32601 } } });
    }
  });

  it("rejects missing capabilities, malformed IDs, header disagreement and invalid arguments before dispatch", async () => {
    const tool = { name: "admetos_search" };
    for (const headers of [{ "mcp-method": "tools/list" }, { "mcp-name": "another" }, { "mcp-protocol-version": "2025-11-25" }, { "mcp-name": "=?base64?%?=" }] as Record<string, string>[]) {
      expect(await send("tools/call", tool, headers)).toMatchObject({ status: 400, body: { error: { code: -32020 } } });
    }
    for (const params of [{ _meta: {} }, { ...tool, arguments: [] }, { ...tool, _meta: { ...meta, "io.modelcontextprotocol/clientCapabilities": [] } }]) {
      expect(await send("tools/call", params)).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
    }
    expect(await send("tools/list", {}, {}, {})).toMatchObject({ status: 400, body: { error: { code: -32600 }, id: null } });
    expect(await send("tools/list", { extra: "x".repeat(MAX_REQUEST_BYTES) })).toMatchObject({ status: 413 });
  });
});

function stream(parts: Uint8Array[]) {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { for (const chunk of parts) controller.enqueue(chunk); },
    cancel() { cancelled = true; },
  });
  return { body, cancelled: () => cancelled };
}
const encode = (s: string) => new TextEncoder().encode(s);
describe("bounded transport", () => {
  it("counts bytes even without content-length, cancels the reader, rejects malformed UTF-8, deep or nonfinite input", async () => {
    const data = stream([encode('{"x":"'), encode("🧪🧪🧪")]);
    await expect(readJson(new Response(data.body), 12)).rejects.toBeInstanceOf(TooLarge);
    expect(data.cancelled()).toBe(true);
    await expect(readJson(new Response(Uint8Array.of(34, 255, 34)))).rejects.toThrow();
    expect(() => parseJson("[".repeat(65) + "]".repeat(65))).toThrow(TooDeep);
    expect(() => parseJson('{"n":1e999}')).toThrow(SyntaxError);
  });
  it("stops at a matching split SSE frame without waiting for EOF or accepting another ID", async () => {
    const data = stream(Array.from(encode(': idle\r\n\r\ndata: {"jsonrpc":"2.0","id":9,"result":{}}\r\n\r\ndata: {"jsonrpc":"2.0","id":2,\r\ndata: "result":{"content":[{"type":"text","text":"🧪"}]}}\r\n\r\n'), b => Uint8Array.of(b)));
    let calls = 0;
    const session = await openSession(async () => {
      if (++calls === 1) return Response.json({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } });
      if (calls === 2) return new Response(null, { status: 202 });
      return new Response(data.body, { headers: { "content-type": "text/event-stream" } });
    }, origin, "test", AbortSignal.timeout(900));
    expect(await session.request("tools/call", { name: "read" })).toEqual({ content: [{ type: "text", text: "🧪" }] });
    expect(data.cancelled()).toBe(true);
  });
});
it("requires an explicitly reviewed HTTPS browser origin in enterprise mode", async () => {
  const client = "https://client.example.org";
  const preflight = (from: string) => new Request(origin + "/acme", { method: "OPTIONS", headers: { origin: from } });
  expect((await makeGateway({ enterprise: true }).fetch(preflight(client))).status).toBe(403);
  const gateway = makeGateway({ enterprise: true, browserOrigins: new Set([client]) });
  for (const from of ["http://client.example.org", "https://other.example.org", "null"]) {
    const response = await gateway.fetch(preflight(from));
    expect(response.status).toBe(403);
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
  }
  const response = await gateway.fetch(preflight(client));
  expect(response.status).toBe(204);
  expect(response.headers.get("access-control-allow-origin")).toBe(client);
  expect(response.headers.has("access-control-allow-credentials")).toBe(false);
  for (const headers of [new Headers(), new Headers({ origin: client })]) {
    expect((await gateway.fetch(new Request(origin + "/acme", { method: "POST", headers }))).status).toBe(401);
  }
});
