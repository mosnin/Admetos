import { beforeAll, describe, expect, it } from "vitest";
import { IDEMPOTENCY_META, MCP_CATALOG_META, MCP_PROTOCOL_VERSIONS, MCP_TOOL_ERROR_META } from "@admetos/contracts";
import { routeApp, serveApp, ToolRefusal, type ToolContext } from "@admetos/sdk/app";
import { appAudience } from "@admetos/sdk/auth";
import { homeName, homeOf } from "@admetos/sdk/geometry";
import { connectGateway } from "@admetos/sdk/gateway";
import { mcp20260728 as profile } from "@admetos/sdk/mcp";
import { app, urn } from "./sdk-fixture.js";
import { CLIENT_PROFILES, checkMcpClient, mcpRateLimitProblems, rateLimitedResponseProblems } from "../src/index.js";
import { mockIssuer, TEST_AGENT, TEST_ORG, type MockIssuer } from "../src/issuer.js";

const version = "2026-07-28";
const protocol = "io.modelcontextprotocol/protocolVersion";
const caps = "io.modelcontextprotocol/clientCapabilities";
const info = "io.modelcontextprotocol/serverInfo";
const _meta = { [protocol]: version, [caps]: {} };
const key = { ..._meta, [IDEMPOTENCY_META]: "edit1" };
const input = { urn, title: "note", version: 0 };
const edit = { name: "write", arguments: input, _meta: key };
const options = { "mcp-protocol-version": version, "mcp-method": "tools/call", "mcp-name": "write" };
const grant = { installationId: "a", revision: 1 };
let issuer: MockIssuer;
let token: string;
beforeAll(async () => {
  issuer = await mockIssuer();
  token = await issuer.agentToken({ audience: appAudience("demo"), scope: "context:write context:read" });
});

function request(method: string, params: object, headers: Record<string, string>, id: unknown = 5) {
  return new Request(app.manifest.mcp.url, { method: "POST", headers: {
    authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers,
  }, body: JSON.stringify({ jsonrpc: "2.0", method, id, params }) });
}
function fixture(routed = false) {
  const auth = { jwks: issuer.jwks, authorize: () => grant };
  const calls: ToolContext[] = [], hops: Request[] = [];
  const one = serveApp(app, {
    ...auth, mcp: routed ? undefined : profile,
    owns: routed ? name => name === homeName(homeOf(TEST_ORG.id, urn)) : undefined,
    handlers: {
      read: () => ({ title: "data" }), private: () => ({ title: "hidden" }),
      remove: () => ({ version: 2 }),
      write(ctx) { calls.push(ctx); return { version: 1 }; },
      change(ctx) { calls.push(ctx); throw new ToolRefusal("conflict"); },
    },
  });
  const service = routed ? routeApp(app, {
    ...auth, mcp: profile,
    owner() { return { async fetch(req) { hops.push(req.clone()); return one.fetch(req); } }; },
  }) : one;
  return { send: (req: Request) => service.fetch(req), calls, hops };
}

describe("opt-in tools profile", () => {
  it.each([false, true])("handles the first call without discovery (routed %s)", async routed => {
    const { send, calls, hops } = fixture(routed);
    const client = { "io.modelcontextprotocol/clientInfo": { name: "unverified", version: "1" } };
    const reply = await send(request("tools/call", { ...edit, _meta: { ...key, ...client } }, {
      ...options, "mcp-name": "=?base64?d3JpdGU=?=",
    }));
    expect(reply.status).toBe(200);
    expect(await reply.json()).toMatchObject({ id: 5, result: {
      resultType: "complete", structuredContent: { version: 1 }, _meta: { [info]: { name: "demo" } },
    } });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ principal: { kind: "agent", id: TEST_AGENT.id }, idempotencyKey: "edit1" });
    expect(hops).toHaveLength(Number(routed));
    if (routed) {
      expect(hops[0]!.headers.get("mcp-protocol-version")).toBe("2025-06-18");
      expect(hops[0]!.headers.get("mcp-name")).toBeNull();
      expect((await hops[0]!.json() as any).params._meta).toEqual({ [IDEMPOTENCY_META]: "edit1" });
    }
    const res = await send(request("tools/call", {
      name: "change", arguments: { ...input, requestId: "edit2" }, _meta,
    }, { ...options, "mcp-name": "change" }));
    expect(await res.json()).toMatchObject({ result: {
      resultType: "complete", isError: true, _meta: { [MCP_TOOL_ERROR_META]: { error: { code: "conflict" } } },
    } });
    expect(calls).toHaveLength(2);
  });

  it("lets the profile checker observe actual per-request support", async () => {
    const { send } = fixture();
    const methods: unknown[] = [];
    expect(await checkMcpClient({ ...CLIENT_PROFILES.modern, auth: "bearer" }, {
      url: app.manifest.mcp.url, token: async () => token, call: { name: "read", arguments: { urn } },
      async fetch(req) {
        const msg = await req.clone().json() as { method: string };
        expect(profile.inspect(msg, req.headers)).toMatchObject({ kind: "accept" });
        methods.push(msg.method);
        return send(req);
      },
    })).toEqual([]);
    expect(methods).toEqual(["server/discover", "tools/list", "tools/call"]);
  });

  it("does not dispatch with a parameter mirror the local profile cannot send", async () => {
    const { send } = fixture();
    const methods: string[] = [];
    const issues = await checkMcpClient({ ...CLIENT_PROFILES.modern, auth: "bearer" }, {
      url: app.manifest.mcp.url, token: async () => token, call: { name: "read", arguments: { urn } },
      async fetch(req) {
        const msg = await req.clone().json() as { method: string; id: number };
        methods.push(msg.method);
        if (msg.method === "tools/list") return Response.json({ jsonrpc: "2.0", id: msg.id, result: {
          cacheScope: "private", resultType: "complete", ttlMs: 0,
          tools: [{ name: "read", inputSchema: { type: "object", properties: { urn: { type: "string", "x-mcp-header": "location" } } } }],
        } });
        return send(req);
      },
    });
    expect(issues.join(" ")).toContain("mirrored parameter");
    expect(methods).toEqual(["server/discover", "tools/list"]);
  });

  it("omits unreadable ids on parse failures and never executes a notification", async () => {
    const { send, calls } = fixture();
    for (const body of ["{", "null", "[]", "{}", "1", JSON.stringify({ jsonrpc: "2.0", id: 0.5, method: "tools/call", params: edit })]) {
      const res = await send(new Request(request("tools/call", edit, options), { body }));
      expect(res.status).toBe(400);
      const msg = await res.json();
      expect(msg).not.toHaveProperty("id");
      expect(msg).toMatchObject({ error: { code: body === "{" ? -32700 : -32600 } });
    }
    for (const id of [0, "", 1, "id"]) {
      expect(await (await send(request("tools/call", {}, options, id))).json()).toMatchObject({ id });
    }
    const body = JSON.stringify({ jsonrpc: "2.0", method: "tools/call", params: edit });
    const res = await send(new Request(request("tools/call", edit, options), { body }));
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
    expect(calls).toHaveLength(0);
  });

  it("checks a throttle before authentication against the requested revision", async () => {
    const service = routeApp(app, {
      jwks: issuer.jwks, mcp: profile, authorize: () => grant,
      owner() { throw Error("no owner expected"); }, admission: { prepare: () => undefined },
    });
    const modern = await service.fetch(request("tools/call", edit, options));
    expect(await mcpRateLimitProblems(modern)).toEqual([]);
    expect(await rateLimitedResponseProblems(modern)).toHaveLength(1);
    expect(await modern.json()).not.toHaveProperty("id");
    const first = await service.fetch(request("initialize", {}, {}));
    expect(await rateLimitedResponseProblems(first)).toEqual([]);
    expect((await mcpRateLimitProblems(first)).length).toBeGreaterThan(0);
  });

  it("interleaves callers without borrowing capabilities, version or identity", async () => {
    const { send, calls } = fixture();
    const rpc = (method: string, extra = {}) => send(request(method, { _meta }, {
      "mcp-protocol-version": version, "mcp-method": method, ...extra,
    }));
    const hints = { ttlMs: 0, cacheScope: "private", resultType: "complete" };
    expect(await (await rpc("server/discover")).json()).toMatchObject({ result: {
      ...hints, capabilities: { tools: {} }, supportedVersions: [version, ...MCP_PROTOCOL_VERSIONS],
    } });
    expect((await rpc("server/discover", { authorization: "Bearer other" })).status).toBe(401);
    const legacy = await send(request("initialize", { protocolVersion: "2025-03-26" }, {}));
    const hello = await legacy.json() as any;
    expect(hello.result.protocolVersion).toBe("2025-03-26");
    expect(hello.result).not.toHaveProperty("resultType");
    const list = await (await rpc("tools/list")).json();
    expect(list).toMatchObject({ result: { ...hints, tools: app.catalog.filter(t => t.name !== "private") } });
    expect((await rpc("ping")).status).toBe(404);
    expect((await send(request("ping", {}, {}))).status).toBe(200);
    const invalid = await send(request("tools/call", edit, options, null));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ jsonrpc: "2.0", error: { code: -32600, message: "Invalid request" } });
    expect(calls).toEqual([]);
  });

  it("checks the original body and all required mirrors before one owner can be reached", async () => {
    const { send, calls, hops } = fixture(true);
    for (const change of ["", "different", "=?base64?bm90LXdyaXRl?=", "=?base64?%%%%?=", "=?base64?/w==?="]) {
      const reply = await send(request("tools/call", edit, { ...options, "mcp-name": change }));
      expect(reply.status).toBe(400);
      expect(await reply.json()).toMatchObject({ id: 5, error: { code: -32020 } });
    }
    const broken: Record<string, string>[] = [
      {}, { ...options, "mcp-protocol-version": "2025-11-25" }, { ...options, "mcp-method": "tools/list" },
      { ...options, "mcp-param-user": "example" },
    ];
    for (const skip of Object.keys(options)) broken.push(Object.fromEntries(Object.entries(options).filter(([k]) => k !== skip)));
    for (const headers of broken) {
      const res = await send(request("tools/call", edit, headers));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: -32020 } });
    }
    for (const changed of [
      { _meta: {} }, { _meta: { [protocol]: version } }, { _meta: { ...key, [caps]: [] } },
      { inputResponses: {} }, { requestState: "prior" }, { arguments: [] }, { task: {} },
    ]) {
      const res = await send(request("tools/call", { ...edit, ...changed }, options));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: -32602 } });
    }
    const reply = await send(request("tools/call", { ...edit, _meta: { ...key, [protocol]: "future" } }, {
      ...options, "mcp-protocol-version": "future",
    }));
    expect(reply.status).toBe(400);
    expect(await reply.json()).toMatchObject({ error: {
      code: -32022, data: { requested: "future", supported: [version, ...MCP_PROTOCOL_VERSIONS] },
    } });
    expect(hops).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});

describe("pinned Admetos gateway", () => {
  const options = { mcp: profile, token: "local", slug: "acme", baseUrl: "https://gateway.example" };
  const greeting = {
    supportedVersions: [version], capabilities: { tools: {} }, resultType: "complete", ttlMs: 0, cacheScope: "private",
  };

  it("commits to one revision at discovery and validates the reply, even without a model", async () => {
    const calls: string[] = [];
    const client = await connectGateway({
      ...options, fetch: async (url, init) => {
        const req = new Request(url, init);
        const message = await req.json() as { id: number; method: string; params: object };
        const { id, method, params } = message;
        calls.push(method);
        expect(profile.inspect(message, req.headers)).toEqual({ kind: "accept", method });
        if (method === "server/discover") return Response.json({ jsonrpc: "2.0", id, result: greeting });
        expect(params).toMatchObject({ _meta: key });
        if (calls.length === 2) return Response.json({ jsonrpc: "2.0", id, error: { code: 32030, message: "policy" } });
        if (calls.length === 3) return Response.json({ jsonrpc: "2.0", id, error: { code: 32032, message: "application" } });
        return Response.json({ jsonrpc: "2.0", id, result: {
          resultType: "input_required", content: [], structuredContent: { version: 2 },
        } });
      },
    });
    expect(client.protocolVersion).toBe(version);
    const write = () => client.call(app, "write", input, { idempotencyKey: "edit1" });
    expect(await write()).toMatchObject({ kind: "refused", code: 32030 });
    expect(await write()).toMatchObject({ kind: "tool_error", rpcCode: 32032 });
    expect(await write()).toMatchObject({ kind: "indeterminate", reason: "invalid_response" });
    expect(calls).toEqual(["server/discover", "tools/call", "tools/call", "tools/call"]);
  });

  it("never falls back on an error, missing hints, a public list or a different version", async () => {
    for (const result of [
      undefined, { ...greeting, ttlMs: undefined }, { ...greeting, cacheScope: "public" },
      { ...greeting, supportedVersions: [...MCP_PROTOCOL_VERSIONS] }, { ...greeting, resultType: undefined },
    ]) {
      const calls: string[] = [];
      await expect(connectGateway({
        ...options, fetch: async (url, init) => {
          const { id, method } = (await new Request(url, init).json()) as { id: number; method: string };
          calls.push(method);
          return result ? Response.json({ jsonrpc: "2.0", id, result }) :
            Response.json({ jsonrpc: "2.0", id, error: { code: -32022 } }, { status: 400 });
        },
      })).rejects.toThrow();
      expect(calls).toEqual(["server/discover"]);
    }
  });

  it("requires the selected catalog capability on this request and rejects mirrored tool parameters", () => {
    const params = { name: "admetos_describe", _meta: { ..._meta, [MCP_CATALOG_META]: {} } };
    const msg = { jsonrpc: "2.0", id: 1, method: "tools/call", params };
    expect(profile.inspect(msg)).toMatchObject({ status: 400, error: { code: -32021, data: {
      requiredCapabilities: { extensions: { [MCP_CATALOG_META]: { catalogVersion: 1 } } },
    } } });
    const built = profile.outbound("tools/call", { name: "sdk", version: "1" }, params);
    expect(profile.inspect({ ...msg, params: built.params }, new Headers(built.headers))).toMatchObject({ kind: "accept" });
    expect(profile.supports({ properties: { nested: { allOf: [{ "x-mcp-header": "region" }] } } })).toBe(false);
    expect(profile.supports({ properties: { nested: { type: "string" } } })).toBe(true);
  });
});
