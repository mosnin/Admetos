import { mcpListCatalog } from "@admetos/contracts";
import { productRoutes } from "@admetos/mcp/src/routes.js";
import { memoryApprovals } from "@admetos/mcp/src/govern.js";
import { memoryWaitpoints } from "@admetos/mcp/src/waitpoint.js";
import { memoryOperations } from "@admetos/mcp/src/operations.js";
import { expect } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { McpDefinitionPolicy, mcpDeploymentRoutes, MCP_REVIEWED_ROUTES, MCP_AUDIENCE, MCP_ORIGIN, MCP_STATELESS_VERSION, McpPermit, mcpDefinitionDigest, mcpScopesMatch, type ToolPolicyDeclaration } from "@admetos/contracts";
import { mintAgentReadToken, mintAgentToken } from "@admetos/sdk/auth";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { gatewayRequest } from "@admetos/accounts/src/mcp-gateway-binding.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import type { ProofStore } from "@admetos/mcp/src/proofs.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { harness as billing } from "../../apps/billing/test/harness.js";
import billingManifest from "../../apps/billing/admetos.app.json";
import { collabHarness } from "../../apps/collab/test/harness.js";
import { world as cards } from "../../apps/cards/test/harness.js";
import { world as candor } from "../../apps/candor/test/harness.js";
import { http as drive, world as driveDb } from "../../apps/drive/test/harness.js";
import { harness as connections, manageToken } from "../../apps/connections/test/harness.js";
import { harness as messaging } from "../../apps/messaging/test/harness.js";
import { harness as research } from "../../apps/research/test/harness.js";
import { d1McpCommands, MCP_COMMANDS_SQL } from "@admetos/sdk/mcp";
import definitions from "../../apps/mcp/definitions.json";
import { notesCatalog, notesServer } from "../../packages/sdk/examples/notes.js";
import { testD1 } from "@admetos/events/test/d1.js";
import { researchVerifier } from "../../apps/research/src/auth.js";
import { connectionsManifest } from "../../apps/connections/src/manifest.js";
import { messagingManifest } from "../../apps/messaging/src/manifest.js";
import driveManifest from "../../apps/drive/admetos.app.json";
import cardsManifest from "../../apps/cards/admetos.app.json";
import candorManifest from "../../apps/candor/admetos-app.json";
import researchManifest from "../../apps/research/admetos-app.json";

// Real manifests, registration, installations, signed tokens, exchange, policy
// floor, HTTP handlers and product ACLs. Only the network and vendor services
// are in memory. A product cannot silently drop out of discovery.
export const AGENT = { id: "agt_live_mcp12345", name: "Scout" };
export type Json = Record<string, unknown>;

export async function world(benchmark = false, privateSubjects = false, mode: "standard" | "approvals" = "standard") {
  const counts = { directory: 0, exchanges: 0, product: 0 };
  const env = await setup({ keyRecheck: "compare", publicRecheck: "compare" });
  const acme = await org(env, "acme");
  const jwks = createLocalJWKSet(await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
  const mcpIssuer = { issuer: ISSUER, jwks };
  const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read", "agents:read", "agents:act"] }));
  const install = (appId: string) => installFirstPartyApp(env.auth, env.config, { org: "acme", appId }, { headers: env.operator });
  await install("govern");
  const finance = billing({ mcpIssuer });
  const collab = collabHarness(mcpIssuer);
  const links = connections({ mcpIssuer });
  const database = driveDb();
  const deliveries: Json[] = [];
  const listings: { app: string; names: string[]; selected: string[]; scopes: string[]; bytes: number }[] = [];
  const evidence = await candor({ mcpIssuer });
  const paid = research({ verify: researchVerifier(mcpIssuer), fundedOrg: mode === "approvals" ? acme.id : undefined });
  const products: [unknown, { request(req: Request): Response | Promise<Response> }][] = [
    [billingManifest, finance.app],
    [collab.service.manifest, collab.app],
    [driveManifest, (await drive(database, mcpIssuer)).app],
    [cardsManifest, (await cards({ mcpIssuer })).app],
    [candorManifest, evidence.app],
    [researchManifest, paid.app],
    [connectionsManifest("https://connections.admetos.org"), links.app],
    [messagingManifest("https://messaging.admetos.org"), messaging({ mcpIssuer }).app],
  ];
  const handlers = new Map<string, (req: Request) => Promise<Response>>();
  const seen: { app: string; audience: unknown; org: unknown; method: string; permit: McpPermit; scope: string; ttl: number }[] = [];
  for (const [definition, app] of products) {
    const { id, mcp } = definition as { id: string; mcp: { url: string; tools: ToolPolicyDeclaration[] } };
    const declared = new Map(mcp.tools.map(t => [t.name, t]));
    await register(env, definition);
    await install(id);
    handlers.set(mcp.url, async (req) => {
      counts.product++;
      // Exclude test-only decoding and deep assertions from the timing loop.
      if (benchmark) return app.request(req);
      const claims = decodeJwt(req.headers.get("authorization")!.slice(7));
      const { method } = await req.clone().json() as { method: string };
      seen.push({ app: id, audience: claims.aud, org: (claims.org as Json).id, method, permit: McpPermit.parse(claims.admetos_mcp), scope: String(claims.scope), ttl: claims.exp! - claims.iat! });
      expect(req.headers.get("mcp-protocol-version")).toBe(MCP_STATELESS_VERSION);
      expect(req.headers.get("mcp-method")).toBe(method);
      // Repeat this write and each one-ticket agent read at the product
      // boundary. Both copies carry the exact same signed delegation.
      const duplicate = claims.admetos_agent_input === "once" ||
        (id === "drive" && req.headers.get("mcp-name") === "create_folder")
        ? new Request(req.url, { method: req.method, headers: req.headers, body: await req.clone().text() })
        : undefined;
      const response = await app.request(req);
      if (duplicate) {
        const repeated = await app.request(duplicate);
        deliveries.push(await repeated.json() as Json);
      }
      if (method === "tools/list" && response.ok) {
        const wire = await response.clone().arrayBuffer();
        const list = JSON.parse(new TextDecoder().decode(wire)) as { result: { tools: { name: string; _meta?: Json }[] } };
        const selected = await mcpListCatalog(id, [...declared.keys()]).open(claims.admetos_mcp_selection);
        const names = list.result.tools.map(t => t.name).sort();
        listings.push({ app: id, names, selected: [...selected], scopes: String(claims.scope).split(" ").sort(), bytes: wire.byteLength });
        for (const tool of list.result.tools) {
          expect(selected.has(tool.name)).toBe(true);
          const registered = declared.get(tool.name);
          expect(registered?.access, id + "_" + tool.name).toBeDefined();
          expect(mcpScopesMatch(registered!, tool._meta?.["com.admetos/scopes"]), id + "_" + tool.name).toBe(true);
        }
      }
      return response;
    });
  }

  const user = { orgId: acme.id, user: acme.owner.id, role: "owner" as const };
  const link = await links.connected("linear", "org", user);
  const grant = (method: "PUT" | "DELETE") => links.call(method, `/v1/manage/connections/${link}/grants/agent:${AGENT.id}`, manageToken(user));
  expect((await grant("PUT")).status).toBe(200);

  const accountsFetch: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname === "/mcp/apps") counts.directory++;
    else counts.exchanges++;
    if (privateSubjects) {
      const req = new Request(input, init);
      return gatewayRequest(req, ISSUER, async () => env.app.request(req));
    }
    return env.app.request(String(input), init);
  };
  // Use the exact production routing table. No internal call may fall
  // through to public DNS. The Notes example uses guarded public egress.
  const routes = mcpDeploymentRoutes(McpDefinitionPolicy.parse(definitions)).filter(r => "binding" in r);
  expect(routes).toHaveLength(products.length);
  const service = Object.fromEntries(routes.map(r => [r.binding, { fetch: handlers.get(r.url) }]));
  const noAction = async (): Promise<never> => { throw Error("Discovery cannot run a domain action"); };
  const notes = notesCatalog("notes", "https://notes.example.com/mcp", { get: noAction, rename: noAction });
  const review = {
    app: notes.appId, url: notes.mcp.url, transport: "public",
    tools: await Promise.all(notes.tools.map(async t => ({ name: t.declaration.name, digest: await mcpDefinitionDigest(t.wire) }))),
  };
  const routing = productRoutes(MCP_REVIEWED_ROUTES, service, {
    ...definitions, products: [...definitions.products.filter(p => p.transport === "service"), review],
  });
  const policy = memoryPolicy();
  const approvals = memoryApprovals(), waitpoints = memoryWaitpoints();
  const directory = (batchDiscovery = true, send = accountsFetch, resolve = false, grouped = false) => httpAccounts({
    groupService: grouped ? routing.readService : undefined,
    readService: resolve ? routing.readService : undefined,
    batchDiscovery, privateSubjects, issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!,
    fetch: send, requireAccessVersion: true, checkListing: routing.checkListing,
  });
  const fresh = (batchDiscovery = true, metadataCache: "credential" | "token" | "off" = "credential", send = accountsFetch, resolve = false, proofs?: ProofStore, grouped = false) => createGateway({
    proofs,
    origin: MCP_ORIGIN, issuer: ISSUER, verify: gatewayTokenVerifier(mcpIssuer),
    metadataCache, accounts: directory(batchDiscovery, send, resolve, grouped),
    fetch: async () => { throw new Error("unexpected network access"); },
    routes: routing,
    resolve: async (name) => { if (name !== "notes.example.com") throw new Error("unexpected public DNS"); return ["93.184.216.34"]; },
    connect: async (url, init) => {
      const serve = handlers.get(url.href);
      if (!serve) throw new Error("unknown destination");
      return serve(new Request(url, init));
    },
    ...(mode === "approvals" ? { approvals, waitpoints } : {}),
    enterprise: true, policy, operations: memoryOperations(), log: () => undefined,
  });
  const gateway = fresh();
  const mintRead = async (readList: string, readInputs?: string, ttlSeconds?: number, oncePerTool?: true) =>
    (await mintAgentReadToken({ issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!,
      orgId: acme.id, agent: AGENT, jwks, readList, readInputs, ttlSeconds, oncePerTool,
      fetch: (input, init) => Promise.resolve(env.app.request(String(input), init)) })).access_token;
  const agent = (await mintAgentToken({
    issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!,
    org: "acme", agent: AGENT, resource: MCP_AUDIENCE, fetch: accountsFetch,
  })).access_token;
  const browser = acme.owner.browser;
  const submit = (path: string, body: URLSearchParams) => browser.fetch(path, {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: body.toString(),
  });
  const form = new URLSearchParams({ name: "Local client", org: "acme", days: "1", selection: "inherit" });
  for (const s of ["drive:read", "messaging:read"]) form.append("scope", s);
  const minted = await submit("/mcp-keys", form);
  const key = /value="(amk_[A-Za-z0-9]+)"/.exec(await minted.text())?.[1];
  expect(key).toBeTruthy();

  let seq = 0;
  async function rpc(token: string, method: string, params: Json = {}, suffix = "") {
    const res = await gateway.fetch(new Request(`${MCP_ORIGIN}/acme${suffix}`, {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }),
    }));
    expect(res.status).toBe(200);
    const msg = await res.json() as { result: { tools?: { name: string }[]; isError?: boolean; structuredContent?: Json; content?: unknown[] }; error?: unknown };
    expect(msg.error).toBeUndefined();
    return msg.result;
  }
  const list = async (token: string) => (await rpc(token, "tools/list", {}, "/all")).tools!.map(t => t.name);
  const call = (name: string, args: Json = {}, token = agent, idempotencyKey?: string) =>
    rpc(token, "tools/call", { name: "admetos_call", arguments: { name, arguments: args, idempotencyKey } });
  const status = (name: string, idempotencyKey: string, token: string) =>
    rpc(token, "tools/call", { name: "admetos_describe", arguments: { name, idempotencyKey, checkProduct: true } });
  async function onboard() {
    const { d1, raw } = testD1();
    raw.exec(MCP_COMMANDS_SQL);
    const state = { title: "First", allowed: true, calls: 0, reads: 0, loseReply: false, statusRequests: 0 };
    const { catalog, handler } = notesServer("notes", "https://notes.example.com/mcp", {
      get: async (_, id) => {
        state.reads++;
        return { id, title: state.title };
      },
      rename: async (ctx, id, title) => {
        expect(ctx.operation).toMatch(/^sha256:/);
        state.title = title;
        state.calls++;
        if (title === "No receipt") throw new Error("provider response lost");
        return { id, title };
      },
    }, {
      ...mcpIssuer, version: "1.0.0", commands: d1McpCommands(d1),
      authorize: async p => p.org.id === acme.id && p.id === AGENT.id && state.allowed,
    });
    handlers.set(catalog.mcp.url, async req => {
      const method = req.headers.get("mcp-method");
      if (method === "org.admetos/commands/status") {
        state.statusRequests++;
        expect(await req.clone().text()).not.toMatch(/rename-[0-9]|title|No receipt|Lost reply|admetos-call/);
      }
      const reply = await handler.fetch(req);
      if (state.loseReply && method === "tools/call") {
        state.loseReply = false;
        return new Response(null, { status: 503 });
      }
      return reply;
    });
    await register(env, {
      ...manifest({ id: catalog.appId, firstParty: true, scopes: catalog.auth.scopes, agentScopes: catalog.auth.agents?.scopes }) as object,
      mcp: catalog.mcp,
    });
    await install(catalog.appId);
    const renewed = (await mintAgentToken({
      issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!,
      org: "acme", agent: AGENT, resource: MCP_AUDIENCE, fetch: accountsFetch,
    })).access_token;
    return { state, renewed, raw };
  }
  const publicIssuer: typeof fetch = async (input, init) => env.app.request(new Request(input, init));
  return { mintRead, approvals, waitpoints, evidence, paid, gateway, fresh, rpc, directory, accountsFetch, publicIssuer, counts, sqlite: env.sqlite, acme, finance, collab, seen, listings, deliveries, database, agent, key: key!, submit, grant, list, call, policy, onboard, status };
}
