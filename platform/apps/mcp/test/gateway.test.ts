import { beforeEach, describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, decodeJwt, exportJWK, generateKeyPair, jwtVerify } from "jose";
import { ACCESS_TOKEN_TYPE, AGENT_ROLE, MCP_AUDIENCE, MCP_TOOL_SCOPES_META, TOKEN_EXCHANGE_GRANT, agentSubject, type OrgClaim } from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { httpAccounts } from "../src/accounts.js";
import { createGateway, gatewayTokenVerifier, type CatalogApp } from "../src/gateway.js";

const ISSUER = "https://accounts.admetos.org";
const ORIGIN = "https://mcp.admetos.org";
const GATEWAY = { id: "cl_gateway", secret: "gateway-secret-not-real" };
const ACME: OrgClaim = { id: "org_acme0001", slug: "acme", name: "Acme", role: "owner" };

const keys = await generateKeyPair("ES256");
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "k1", alg: "ES256", use: "sig" }] });

function sign(claims: Record<string, unknown>, aud: string, sub: string, ttl = "5m") {
  return new SignJWT({ jti: crypto.randomUUID(), ...claims })
    .setProtectedHeader({ alg: "ES256", kid: "k1", typ: "at+jwt" })
    .setIssuer(ISSUER)
    .setAudience(aud)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(keys.privateKey);
}

const personToken = (org: OrgClaim = ACME, scope = "openid offline_access org:read context:read context:write") =>
  sign({ client_id: "cl_claude", scope, org }, MCP_AUDIENCE, "usr_ada00001");
const AGENT = { id: "agt_live_bot00001", name: "Ledger bot" };
const agentToken = (aud = MCP_AUDIENCE) =>
  sign({ client_id: "cl_govern", app: "govern", scope: "org:read context:read", org: { ...ACME, role: AGENT_ROLE }, agent: AGENT }, aud, agentSubject(AGENT.id));

interface Seen {
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

type Mode = "ok" | "down" | "500" | "slow" | "sse" | "redirect";

/** A fake MCP server for one app: verifies the downstream token is for it, then serves tools. */
function fakeApp(appId: string, tools: Record<string, unknown>[], mode: () => Mode) {
  return async (req: Request): Promise<Response> => {
    const m = mode();
    if (m === "down") throw new TypeError("connection refused");
    if (m === "500") return new Response("boom", { status: 500 });
    if (m === "redirect") return new Response(null, { status: 307, headers: { location: "https://elsewhere.test/mcp" } });
    if (m === "slow") return new Promise<Response>((_, reject) => req.signal.addEventListener("abort", () => reject(req.signal.reason)));
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    const claims = await jwtVerify(bearer ?? "", jwks, { issuer: ISSUER, audience: appAudience(appId) }).then(
      (r) => r.payload,
      () => undefined,
    );
    if (!claims) return new Response("unauthorized", { status: 401 });
    const msg = (await req.json()) as { id?: number; method: string; params?: Record<string, unknown> };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    let body: unknown;
    if (msg.method === "initialize") body = { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: appId, version: "1" } } };
    else if (msg.method === "tools/list") body = { jsonrpc: "2.0", id: msg.id, result: { tools } };
    else if (msg.method === "tools/call") {
      const name = msg.params?.name;
      body =
        name === "fail"
          ? { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "bad arguments" } }
          : { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `${appId}:${String(name)}:${JSON.stringify(msg.params?.arguments)}:${String(claims.sub)}` }] } };
    } else body = { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "nope" } };
    const headers: Record<string, string> = msg.method === "initialize" ? { "mcp-session-id": `sess-${appId}` } : {};
    if (m === "sse") return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, { headers: { ...headers, "content-type": "text/event-stream" } });
    return Response.json(body, { headers });
  };
}

function world() {
  const seen: Seen[] = [];
  const logs: Record<string, unknown>[] = [];
  const modes: Record<string, Mode> = { operate: "ok", stored: "sse", down: "down", slow: "slow" };
  const catalog: CatalogApp[] = [
    { id: "operate", name: "Operate", mcp: "https://operate.test/api/mcp", scopes: ["org:read", "context:read"] },
    { id: "stored", name: "Stored", mcp: "https://stored.test/mcp", scopes: ["context:read"] },
    { id: "down", name: "Down", mcp: "https://down.test/mcp", scopes: ["org:read"] },
    { id: "slow", name: "Slow", mcp: "https://slow.test/mcp", scopes: ["org:read"] },
  ];
  const exchanges: { appId: string; subject: string }[] = [];

  const apps: Record<string, (req: Request) => Promise<Response>> = {
    "operate.test": fakeApp(
      "operate",
      [
        { name: "create_task", description: "Create a task", inputSchema: { type: "object" }, _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"] } },
        { name: "charge_wallet", inputSchema: { type: "object" }, _meta: { [MCP_TOOL_SCOPES_META]: ["wallet:charge"] } },
        { name: "fail", inputSchema: { type: "object" } },
        { name: "bad name!", inputSchema: { type: "object" } },
      ],
      () => modes.operate!,
    ),
    "stored.test": fakeApp("stored", [{ name: "search", inputSchema: { type: "object" } }], () => modes.stored!),
    "down.test": fakeApp("down", [], () => modes.down!),
    "slow.test": fakeApp("slow", [{ name: "wait", inputSchema: { type: "object" } }], () => modes.slow!),
  };

  /** A fake Accounts: the catalog and the gateway's token exchange. */
  async function accounts(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const verifyGatewayToken = async (token: string) =>
      (await jwtVerify(token, jwks, { issuer: ISSUER, audience: MCP_AUDIENCE, typ: "at+jwt" })).payload;
    if (url.pathname === "/mcp/apps") {
      const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
      const ok = await verifyGatewayToken(bearer).catch(() => undefined);
      if (!ok) return Response.json({ error: "invalid_token" }, { status: 401 });
      const agent = String(ok.sub).startsWith("agent:");
      // Stored declares no agent scopes, as in Accounts.
      return Response.json({ org: ACME, apps: catalog.filter((a) => !agent || a.id !== "stored") });
    }
    if (url.pathname === "/oauth2/token") {
      if (req.headers.get("authorization") !== `Basic ${btoa(`${GATEWAY.id}:${GATEWAY.secret}`)}`) return Response.json({ error: "invalid_client" }, { status: 401 });
      const form = new URLSearchParams(await req.text());
      if (form.get("grant_type") !== TOKEN_EXCHANGE_GRANT || form.get("subject_token_type") !== ACCESS_TOKEN_TYPE) return Response.json({ error: "invalid_request" }, { status: 400 });
      const subject = await verifyGatewayToken(form.get("subject_token") ?? "").catch(() => undefined);
      if (!subject) return Response.json({ error: "invalid_grant" }, { status: 400 });
      const appId = (form.get("resource") ?? "").replace("urn:admetos:app:", "");
      const app = catalog.find((a) => a.id === appId);
      if (!app) return Response.json({ error: "invalid_target" }, { status: 400 });
      exchanges.push({ appId, subject: form.get("subject_token")! });
      const { aud: _a, iat: _i, exp: _e, jti: _j, iss: _s, ...rest } = subject;
      const token = await sign({ ...rest, scope: app.scopes.join(" ") }, appAudience(appId), String(subject.sub));
      return Response.json({ access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: "Bearer", expires_in: 300, scope: app.scopes.join(" ") });
    }
    return new Response("not found", { status: 404 });
  }

  const net: typeof fetch = async (input, init) => {
    const req = new Request(input as string, init);
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.clone().text() : "";
    seen.push({ host: url.host, path: url.pathname, headers: Object.fromEntries(req.headers), body });
    if (url.host === "accounts.admetos.org") return accounts(req);
    const app = apps[url.host];
    if (!app) throw new TypeError(`no route to ${url.host}`);
    return app(req);
  };

  let clock = 1_800_000_000_000;
  const gateway = createGateway({
    origin: ORIGIN,
    issuer: ISSUER,
    verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
    accounts: httpAccounts({ issuer: ISSUER, clientId: GATEWAY.id, clientSecret: GATEWAY.secret, fetch: net }),
    fetch: net,
    timeouts: { accounts: 1000, list: 200, call: 500 },
    now: () => clock,
    log: (e) => logs.push(e),
  });

  async function rpc(token: string | undefined, method: string, params: Record<string, unknown> = {}, slug = "acme") {
    const res = await gateway.fetch(
      new Request(`${ORIGIN}/${slug}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
      }),
    );
    const text = await res.text();
    return { res, json: text ? (JSON.parse(text) as { result?: Record<string, unknown>; error?: { code: number; message: string } }) : {} };
  }

  return { gateway, rpc, seen, logs, modes, exchanges, advance: (ms: number) => (clock += ms) };
}

let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
});

const downstreamRequests = () => w.seen.filter((s) => s.host !== "accounts.admetos.org");
const toolNames = (r: { result?: Record<string, unknown> }) => ((r.result?.tools ?? []) as { name: string }[]).map((t) => t.name).sort();

describe("sign-in", () => {
  it("publishes protected resource metadata naming Accounts", async () => {
    const res = await w.gateway.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/acme`));
    expect(res.status).toBe(200);
    const meta = (await res.json()) as Record<string, unknown>;
    expect(meta).toMatchObject({ resource: `${ORIGIN}/acme`, authorization_servers: [ISSUER], bearer_methods_supported: ["header"] });
    expect(meta.scopes_supported).toContain("openid");
  });

  it("requires a token, answering 401 with the resource metadata", async () => {
    const { res } = await w.rpc(undefined, "initialize");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/acme"`);
    expect(downstreamRequests()).toEqual([]);
  });

  it("refuses a token that is not a gateway token", async () => {
    for (const token of ["garbage", await sign({ client_id: "cl_x", scope: "org:read", org: ACME }, appAudience("operate"), "usr_ada00001"), await sign({ client_id: "cl_operate", app: "operate", scope: "org:read", org: { ...ACME, role: "app" } }, MCP_AUDIENCE, "cl_operate")]) {
      const { res } = await w.rpc(token, "initialize");
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
    }
  });

  it("refuses another org's token at this address", async () => {
    const globex = await personToken({ id: "org_globex01", slug: "globex", name: "Globex", role: "owner" });
    const { res } = await w.rpc(globex, "tools/list");
    expect(res.status).toBe(403);
    expect(w.seen).toEqual([]);
  });

  it("answers initialize and refuses GET streams", async () => {
    const { res, json } = await w.rpc(await personToken(), "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(res.status).toBe(200);
    expect(json.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "admetos" } });
    const get = await w.gateway.fetch(new Request(`${ORIGIN}/acme`, { headers: { authorization: `Bearer ${await personToken()}` } }));
    expect(get.status).toBe(405);
  });
});

describe("federation", () => {
  it("merges and namespaces the tools of every reachable app", async () => {
    const { json } = await w.rpc(await personToken(), "tools/list");
    expect(toolNames(json)).toEqual(["operate_create_task", "operate_fail", "stored_search"]);
  });

  it("lists the rest when one app is down or slow, and logs it", async () => {
    const { json } = await w.rpc(await personToken(), "tools/list");
    expect(toolNames(json)).toContain("stored_search");
    const failed = w.logs.filter((l) => l.event === "mcp.app_unavailable").map((l) => [l.app, l.reason]);
    expect(failed).toContainEqual(["down", expect.stringContaining("unreachable")]);
    expect(failed).toContainEqual(["slow", "timed out"]);
    // A redirect is never followed, so the token cannot leave for another host.
    w.modes.operate = "redirect";
    w.advance(60_000);
    const again = await w.rpc(await personToken(), "tools/list");
    expect(toolNames(again.json)).toEqual(["stored_search"]);
    expect(w.seen.some((s) => s.host === "elsewhere.test")).toBe(false);
  });

  it("filters tools by the scopes of the downstream token", async () => {
    const { json } = await w.rpc(await personToken(), "tools/list");
    expect(toolNames(json)).not.toContain("operate_charge_wallet");
    const call = await w.rpc(await personToken(), "tools/call", { name: "operate_charge_wallet", arguments: {} });
    expect(call.json.error?.code).toBe(-32602);
    expect(w.seen.some((s) => s.body.includes('"tools/call"'))).toBe(false);
  });

  it("routes a call to the right app with a token for that app's audience", async () => {
    const inbound = await personToken();
    const { json } = await w.rpc(inbound, "tools/call", { name: "operate_create_task", arguments: { title: "Ship it" } });
    expect(json.result).toEqual({ content: [{ type: "text", text: 'operate:create_task:{"title":"Ship it"}:usr_ada00001' }] });
    const call = downstreamRequests().find((s) => s.body.includes('"tools/call"'))!;
    expect(call.host).toBe("operate.test");
    expect(call.headers["mcp-session-id"]).toBe("sess-operate");
    const sent = /^Bearer (\S+)$/.exec(call.headers.authorization ?? "")![1]!;
    expect(decodeJwt(sent).aud).toBe(appAudience("operate"));
    expect(w.exchanges.map((e) => e.appId)).toContain("operate");
  });

  it("never forwards the inbound token to an app", async () => {
    const inbound = await personToken();
    await w.rpc(inbound, "tools/list");
    await w.rpc(inbound, "tools/call", { name: "operate_create_task", arguments: {} });
    await w.rpc(inbound, "tools/call", { name: "stored_search", arguments: {} });
    expect(downstreamRequests().length).toBeGreaterThan(0);
    for (const s of downstreamRequests()) {
      expect(JSON.stringify(s.headers)).not.toContain(inbound);
      expect(s.body).not.toContain(inbound);
    }
    // Accounts, its issuer, is the only place it goes.
    expect(w.seen.filter((s) => JSON.stringify(s) .includes(inbound)).every((s) => s.host === "accounts.admetos.org")).toBe(true);
  });

  it("serves agents with agent tokens, only where the app accepts agents", async () => {
    const token = await agentToken();
    const { json } = await w.rpc(token, "tools/list");
    expect(toolNames(json)).toEqual(["operate_create_task", "operate_fail"]);
    const call = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    expect((call.json.result?.content as { text: string }[])[0]!.text).toContain(`agent:${AGENT.id}`);
    expect((await w.rpc(token, "tools/call", { name: "stored_search", arguments: {} })).json.error?.code).toBe(-32602);
    // An agent token for an app is not a gateway token.
    expect((await w.rpc(await agentToken(appAudience("operate")), "tools/list")).res.status).toBe(401);
  });

  it("passes an app's JSON-RPC error through and reports an app that fails mid-call as a tool error", async () => {
    const token = await personToken();
    expect((await w.rpc(token, "tools/call", { name: "operate_fail", arguments: {} })).json.error).toEqual({ code: -32602, message: "bad arguments" });
    await w.rpc(token, "tools/list");
    w.modes.stored = "500";
    const down = await w.rpc(token, "tools/call", { name: "stored_search", arguments: {} });
    expect(down.json.result).toMatchObject({ isError: true });
    expect((await w.rpc(token, "tools/call", { name: "nowhere_tool" })).json.error?.code).toBe(-32602);
    expect((await w.rpc(token, "resources/list")).json.error?.code).toBe(-32601);
  });

  it("caches tool lists briefly and never tool results", async () => {
    const token = await personToken();
    const listCalls = () => w.seen.filter((s) => s.body.includes('"tools/list"')).length;
    await w.rpc(token, "tools/list");
    const first = listCalls();
    await w.rpc(token, "tools/list");
    expect(listCalls()).toBe(first);
    w.advance(31_000);
    await w.rpc(token, "tools/list");
    expect(listCalls()).toBeGreaterThan(first);

    const calls = () => w.seen.filter((s) => s.body.includes('"tools/call"')).length;
    await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    expect(calls()).toBe(2);
  });

  it("acknowledges notifications without a body", async () => {
    const res = await w.gateway.fetch(
      new Request(`${ORIGIN}/acme`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${await personToken()}` },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
    );
    expect(res.status).toBe(202);
  });
});
