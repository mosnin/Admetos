import { checkFixtureListing } from "./mcp-fixture-listing.js";
import workflows from "../../integrations/mcp/workflows.lock.json";
import inventory from "../../integrations/mcp/inventory.json";
import { MCP_CORE_TOOL_NAMES, MCP_ACCESS_KEY_GRANT, mcpListCatalog } from "@admetos/contracts";
import { verifyMcpCommandOrder, verifyMcpCommands } from "@admetos/conformance";
import { productRoutes } from "@admetos/mcp/src/routes.js";
import { memoryOperations } from "@admetos/mcp/src/operations.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { base64url, createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { McpDefinitionPolicy, mcpDeploymentRoutes, MCP_REVIEWED_ROUTES, MCP_AUDIENCE, MCP_ORIGIN, MCP_STATELESS_VERSION, McpDiscoveryEnvelope, McpPermit, mcpDefinitionDigest, mcpScopesMatch, type ToolPolicyDeclaration } from "@admetos/contracts";
import { appAudience, mintAgentToken } from "@admetos/sdk/auth";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { gatewayRequest } from "@admetos/accounts/src/mcp-gateway-binding.js";
import { declarationReader } from "@admetos/accounts/src/mcp-declarations.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { harness as billing, token as walletToken, ORG_B } from "../../apps/billing/test/harness.js";
import billingManifest from "../../apps/billing/admetos.app.json";
import { collabHarness } from "../../apps/collab/test/harness.js";
import { world as cards } from "../../apps/cards/test/harness.js";
import { world as candor } from "../../apps/candor/test/harness.js";
import { http as drive, world as driveDb } from "../../apps/drive/test/harness.js";
import { harness as connections, manageToken } from "../../apps/connections/test/harness.js";
import { harness as messaging } from "../../apps/messaging/test/harness.js";
import { harness as research } from "../../apps/research/test/harness.js";
import { d1McpCommands, MCP_COMMANDS_SQL, pruneMcpCommands } from "@admetos/sdk/mcp";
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
const AGENT = { id: "agt_live_mcp12345", name: "Scout" };
type Json = Record<string, unknown>;

async function world(benchmark = false, privateSubjects = false) {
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
  const products: [unknown, { request(req: Request): Response | Promise<Response> }][] = [
    [billingManifest, finance.app],
    [collab.service.manifest, collab.app],
    [driveManifest, (await drive(database, mcpIssuer)).app],
    [cardsManifest, (await cards({ mcpIssuer })).app],
    [candorManifest, (await candor({ mcpIssuer })).app],
    [researchManifest, research({ verify: researchVerifier(mcpIssuer) }).app],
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
      // Simulate duplicate delivery at the service boundary on this
      // one write. Both copies carry exactly the same signed delegation.
      const duplicate = id === "drive" && req.headers.get("mcp-name") === "create_folder"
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
    if (String(input).includes("/mcp/apps?")) counts.directory++;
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
  const directory = (batchDiscovery = true, send = accountsFetch) => httpAccounts({
    batchDiscovery, privateSubjects, issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!,
    fetch: send, requireAccessVersion: true, checkListing: routing.checkListing,
  });
  const fresh = (batchDiscovery = true, metadataCache: "credential" | "token" | "off" = "credential", send = accountsFetch) => createGateway({
    origin: MCP_ORIGIN, issuer: ISSUER, verify: gatewayTokenVerifier(mcpIssuer),
    metadataCache, accounts: directory(batchDiscovery, send),
    fetch: async () => { throw new Error("unexpected network access"); },
    routes: routing,
    resolve: async (name) => { if (name !== "notes.example.com") throw new Error("unexpected public DNS"); return ["93.184.216.34"]; },
    connect: async (url, init) => {
      const serve = handlers.get(url.href);
      if (!serve) throw new Error("unknown destination");
      return serve(new Request(url, init));
    },
    enterprise: true, policy, operations: memoryOperations(), log: () => undefined,
  });
  const gateway = fresh();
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
    const state = { title: "First", allowed: true, calls: 0, loseReply: false, statusRequests: 0 };
    const { catalog, handler } = notesServer("notes", "https://notes.example.com/mcp", {
      get: async (_, id) => ({ id, title: state.title }),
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
  return { gateway, fresh, directory, accountsFetch, counts, sqlite: env.sqlite, acme, finance, collab, seen, listings, deliveries, database, agent, key: key!, submit, grant, list, call, policy, onboard, status };
}

describe("one gateway across the first-party HTTP products", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world(); }, 30_000);

  it("keeps core discovery independent of the directory and products", async () => {
    const counts = { ...w.counts };
    const client = createGatewayClient({
      url: MCP_ORIGIN + "/acme", client: { name: "smoke", version: "1" },
      fetch: async (url, init) => w.gateway.fetch(new Request(url, init)),
    });
    const result = await client.request({ token: w.agent, signal: AbortSignal.timeout(5000), id: 1, method: "tools/list" });
    expect(result.result?.tools).toHaveLength(MCP_CORE_TOOL_NAMES.length);
    expect(w.counts).toEqual(counts);
  });

  it("addresses each installed service with its own workspace token", async () => {
    const previous = { ...w.counts };
    const names = await w.list(w.agent);
    expect(w.counts).toEqual({ directory: previous.directory + 1, exchanges: previous.exchanges + 2, product: previous.product + 7 });
    expect(await w.list(w.agent)).toEqual(names);
    expect(w.counts).toEqual({ directory: previous.directory + 2, exchanges: previous.exchanges + 2, product: previous.product + 7 });
    expect(names).toEqual(expect.arrayContaining([
      "drive_list_files", "cards_list_cards", "candor_evidence_list", "research_get_task", "collab_list_threads",
      "connections_linear_list_linear_issues", "messaging_peek",
    ]));
    checkFixtureListing(names, "handlerAgent");
    expect(names).not.toContain("research_catalog_call");
    expect(names).not.toContain("billing_wallet_summary");
    expect(new Set(w.seen.map(t => t.app)).size).toBe(7);
    expect(w.seen).toHaveLength(7);
    expect(w.seen.every(row => row.method === "tools/list")).toBe(true);
    for (const req of w.seen) {
      expect(req.org).toBe(w.acme.id);
      expect(req.audience).toBe(appAudience(req.app));
      expect(req.permit.purpose).toBe("list");
    }
    const individual = await discoveryBurst(w.fresh(false), w.agent, 1);
    expect(individual[0]).toEqual(names);
  });

  it("stops a workspace mismatch before returning names, loading listings or dispatching a call", async () => {
    const previous = { ...w.counts };
    let changed: "id" | "slug" | undefined;
    const gateway = w.fresh(true, "credential", async (url, init) => {
      const res = await w.accountsFetch(url, init);
      if (!String(url).includes("/mcp/apps?")) return res;
      const response = await res.json() as { org?: { id: string; slug: string } };
      expect(response.org).toMatchObject({ id: w.acme.id, slug: "acme" });
      if (changed) response.org![changed] = "different";
      else delete response.org;
      return Response.json(response);
    });
    for (const field of ["id", "slug", undefined] as const) {
      changed = field;
      for (const params of [
        undefined,
        { name: "admetos_search", arguments: {} },
        { name: "admetos_search", arguments: { query: "file", effect: "read" } },
        { name: "admetos_describe", arguments: { name: "drive_list_files" } },
        { name: "admetos_call", arguments: { name: "drive_list_files", arguments: {} } },
      ]) {
        const res = await gateway.fetch(new Request(MCP_ORIGIN + "/acme" + (params ? "" : "/all"), {
          method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + w.agent },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: params ? "tools/call" : "tools/list", params }),
        }));
        expect(res.status).toBe(503);
        expect(res.headers.get("cache-control")).toContain("no-store");
        expect(await res.json()).toEqual({ jsonrpc: "2.0", id: 1, error: {
          code: -32603, message: "The workspace catalog is temporarily unavailable.",
        } });
      }
    }
    expect(w.counts).toEqual({ ...previous, directory: previous.directory + 15 });
  });

  it("compares full and projected directory pages after live permission checks", async () => {
    const path = ISSUER + "/mcp/apps?access=1&page=1";
    const send = (query: string) => w.accountsFetch(path + query, { headers: { authorization: "Bearer " + w.agent } });
    const full = await (await send("")).text();
    const original = (JSON.parse(full) as { apps: { id: string; name: string; tools: ToolPolicyDeclaration[] }[] }).apps;
    expect(original).toHaveLength(7);
    const client = w.directory();
    const workspace = { id: w.acme.id, slug: "acme" };
    const deadline = AbortSignal.timeout(15_000);
    const start = { ...w.counts };
    for (const view of ["browse", "read", "external", "write", "destructive"] as const) {
      const res = await send("&view=" + view);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("no-store");
      const bytes = await res.text();
      const body = JSON.parse(bytes);
      const matches = original.filter(a => view === "browse" || a.tools.some(t => t.effect === view));
      if (view !== "browse" && matches.length === original.length) expect(bytes).toBe(full);
      else {
        expect(body).toMatchObject({ projection: 1, view, page: 1, accessVersion: 1 });
        expect(body).not.toHaveProperty("apps");
        expect(body.entries.map((a: Json) => a.id)).toEqual(original.map(a => a.id));
      }
      if (view === "browse") {
        expect(bytes).not.toMatch(/"tools"|"scopes"|"principals"|drive:read/);
        const browse = (await client.browsePage!(w.agent, deadline, undefined, workspace)).apps;
        expect(browse.map(({ id, name }) => ({ id, name }))).toEqual(original.map(({ id, name }) => ({ id, name })));
        expect(browse).toEqual(body.entries);
        expect(bytes.length).toBeLessThan(full.length / 4);
      } else {
        const projected = (await client.catalogPage!(w.agent, deadline, undefined, view, workspace)).apps;
        expect(projected).toEqual(matches);
        expect(body.entries ?? body.apps).toEqual(original.map(a => matches.includes(a) ? a : { id: a.id }));
      }
      if (process.env.MCP_VIEW_BENCH === "1") console.log("MCP_VIEW", JSON.stringify({
        view, supported: matches.length, apps: original.length, full: Buffer.byteLength(full), bytes: Buffer.byteLength(bytes),
      }));
    }
    expect((await send("&view=unknown")).status).toBe(400);
    expect((await send("&view=read&view=write")).status).toBe(400);
    expect((await send("&view=browse&app=drive")).status).toBe(400);
    expect(w.counts).toMatchObject({ exchanges: start.exchanges, product: start.product });
  });

  it("rechecks every caller but shares identical reads in a simultaneous cold discovery burst", async () => {
    const previous = { ...w.counts };
    const rows = await discoveryBurst(w.fresh(), w.agent, 8);
    expect(rows[0]).toContain("drive_list_files");
    expect(rows[0]).not.toContain("billing_wallet_summary");
    expect(w.counts).toEqual({ directory: previous.directory + 8, exchanges: previous.exchanges + 2, product: previous.product + 7 });
  }, 20_000);

  it("requires an exact list response and never retries malformed discovery as another grant", async () => {
    const signal = AbortSignal.timeout(5000);
    const api = w.directory();
    const apps = (await api.catalog(w.agent, signal, undefined, { id: w.acme.id, slug: "acme" })).slice(0, 2);
    expect(w.directory(false).exchangeDiscovery).toBeUndefined();
    const issued = await api.exchangeDiscovery!(w.agent, apps, signal);
    const entries = [...issued.entries()].map(([app, { access_token, scope }]) => ({ app, access_token, scope }));
    const [a,b] = McpDiscoveryEnvelope.parse({ v: 1, entries }).entries;
    const ttl = issued.get(a!.app)!.expires_in!;
    let requests = 0;
    const reply = (rows: unknown[], extra: Json = {}) => ({
      issued_token_type: "urn:admetos:params:oauth:token-type:mcp-discovery-set", token_type: "N_A", expires_in: ttl,
      access_token: base64url.encode(JSON.stringify({ v: 1, entries: rows })), ...extra,
    });
    const simulate = (body: Json) => w.directory(true, async () => {
      requests++;
      return Response.json(body);
    }).exchangeDiscovery!(w.agent, apps, signal);
    const cases = [
      reply([a, a]), reply([a, { ...b, app: "other" }]), reply([a, { ...b, access_token: a!.access_token }]),
      reply([a, { ...b, scope: "org:read" }]), reply([a, b], { expires_in: ttl - 1 }),
      reply([a, b], { token_type: "Bearer" }), reply([a, b], { issued_token_type: "" }),
    ];
    for (const sample of cases) await expect(simulate(sample)).rejects.toThrow("Discovery exchange unavailable");
    expect(requests).toBe(cases.length);
    // Missing grants are private denials. Keep only complete, authorized rows.
    expect([...(await simulate(reply([b]))).keys()]).toEqual([b!.app]);
    expect([...(await simulate(reply([b,a]))).keys()].sort()).toEqual([a!.app,b!.app].sort());
  });

  it("calls read handlers, including dynamic grants, through the small surface", async () => {
    for (const name of ["cards_list_cards", "drive_list_files", "candor_evidence_list", "connections_linear_list_linear_issues", "messaging_peek"]) {
      const result = await w.call(name);
      expect(result.isError, name + " " + JSON.stringify(result.content)).not.toBe(true);
    }
    const result = await w.call("research_get_task", { id: "rtk_00000000000000000000000000" });
    expect(result.isError).toBe(true);
    expect(w.seen.filter(r => r.app === "research" && r.method === "tools/call")).toHaveLength(1);
    expect(w.policy.requests.length).toBeGreaterThanOrEqual(6);
    const calls = w.seen.filter(t => t.method === "tools/call");
    expect(calls).toHaveLength(6);
    expect(w.seen.every(r => ["tools/list", "tools/call"].includes(r.method))).toBe(true);
    const required: Record<string, string> = { drive: "drive:read", cards: "cards:pay", messaging: "messaging:read",
      connections: "connections:use", research: "research:read", candor: "drive:app" };
    for (const t of calls) {
      expect(t.permit.purpose).toBe("call");
      expect(t.ttl).toBeLessThanOrEqual(60);
      expect(t.scope).toBe(required[t.app]);
    }
  });

  it("schedules signed product reads independently and never widens a refusal to an action", async () => {
    const names = ["cards_list_cards", "drive_list_files", "candor_evidence_list", "connections_linear_list_linear_issues", "messaging_peek"];
    const client = createGatewayClient({
      url: MCP_ORIGIN + "/acme", client: { name: "read-only", version: "1" },
      fetch: async (url, init) => w.gateway.fetch(new Request(url, init)),
    });
    const run = (token: string, keys: string[]) => client.readMany({
      token, signal: AbortSignal.timeout(15_000), reads: keys.map(name => ({ name })),
    });
    const initial = w.seen.length;
    const report = await run(w.agent, names);
    expect(report.outcomes.map(o => o.state)).toEqual(names.map(() => "success"));
    expect(report.complete).toBe(true);
    const calls = w.seen.slice(initial).filter(row => row.method === "tools/call");
    expect(calls).toHaveLength(5);
    for (const row of calls) expect(row.permit).toMatchObject({ purpose: "call", effect: "read" });
    const after = w.seen.length;
    const rejected = await run(w.agent, ["research_search_web", "drive_create_folder", "messaging_inbox"]);
    expect(rejected.complete).toBe(false);
    expect(rejected.outcomes.map(o => o.state)).toEqual(["tool_error", "tool_error", "tool_error"]);
    expect(w.seen.slice(after).filter(row => row.method === "tools/call")).toEqual([]);
    const key = await run(w.key, ["cards_list_cards", "messaging_peek", "drive_list_files"]);
    expect(key.outcomes.map(o => o.state)).toEqual(["tool_error", "tool_error", "success"]);
    expect(w.seen.slice(after).filter(row => row.method === "tools/call")).toMatchObject([
      { app: "drive", permit: { purpose: "call", effect: "read" }, scope: "drive:read" },
    ]);
  }, 30_000);

  it("takes paid reads through billing approval before contacting the provider", async () => {
    const before = w.seen.filter(r => r.method === "tools/call").length;
    await w.call("research_search_web", { objective: "Test", queries: ["example"], maxCostMicros: 10000 }, w.agent, "paid-1");
    expect(w.policy.requests.at(-1)!.action).toMatchObject({ effect: "external", areas: ["billing"] });
    expect(w.seen.filter(r => r.method === "tools/call")).toHaveLength(before);
  });

  it("leaves product permissions live even when a previous list is cached", async () => {
    expect((await w.grant("DELETE")).status).toBe(200);
    expect((await w.call("connections_linear_list_linear_issues")).isError).toBe(true);
  });

  it("respects a key's scopes and Messaging's agents-only rule", async () => {
    const names = await w.list(w.key);
    expect(names).toContain("drive_list_files");
    expect(names).not.toContain("drive_create_file");
    expect(names).not.toContain("drive_plan_bulk");
    expect(names).not.toContain("drive_plan_copy");
    expect(names).not.toContain("messaging_peek");
    expect(names).not.toContain("cards_list_cards");
    expect((await w.call("drive_list_files", {}, w.key)).isError).not.toBe(true);
    expect(w.seen.at(-1)).toMatchObject({ app: "drive", method: "tools/call", scope: "drive:read", permit: { purpose: "call", tool: "list_files" } });
  });

  it("reserves a delegated Drive write once at both the gateway and the product", async () => {
    const form = new URLSearchParams({ name: "Drive intent", org: "acme", days: "1", selection: "inherit", scope: "drive:write" });
    const minted = await w.submit("/mcp-keys", form);
    const key = /value="(amk_[A-Za-z0-9]+)"/.exec(await minted.text())?.[1];
    expect(key).toBeTruthy();
    const create = () => w.call("drive_create_folder", { name: "Quarterly" }, key!, "folder-042");
    const first = await create();
    expect(first.isError, JSON.stringify(first.content)).not.toBe(true);
    expect(first.structuredContent).toMatchObject({ name: "Quarterly", items: 0 });
    expect(w.deliveries).toHaveLength(1);
    expect(w.deliveries[0]).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining("already completed") }] } });
    expect((await create()).isError).toBe(true);
    expect(w.deliveries).toHaveLength(1);
    expect(w.database.raw.prepare("select name from folder where org_id = ?").all(w.acme.id)).toEqual([{ name: "Quarterly" }]);
    const rows = w.database.raw.prepare("select * from admetos_mcp_commands where org_id = ?").all(w.acme.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ completed_at: expect.any(Number), operation: expect.stringMatching(/^sha256:/) });
    expect(JSON.stringify(rows)).not.toMatch(/Quarterly|folder-042/);
    const status = await w.status("drive_create_folder", "folder-042", key!);
    expect(status.structuredContent?.operation).toMatchObject({
      state: "complete", productState: "complete", assessment: "acknowledged", retrySafe: false,
    });
    expect(JSON.stringify(status)).not.toMatch(/Quarterly|folder-042|sha256:/);
    expect(w.seen.at(-1)).toMatchObject({
      app: "drive", method: "org.admetos/commands/status", scope: "drive:write", permit: { purpose: "status", tool: "create_folder" },
    });
    expect(w.seen.at(-1)!.ttl).toBeLessThanOrEqual(60);
    expect(w.database.raw.prepare("select * from admetos_mcp_commands where org_id = ?").all(w.acme.id)).toEqual(rows);
    expect(w.deliveries).toHaveLength(1);
  });

  it("runs a stateless SDK client with a scoped key through the actual gateway", async () => {
    const methods: string[] = [];
    const client = createGatewayClient({
      url: MCP_ORIGIN + "/acme/all", client: { name: "resident", version: "1" },
      fetch: async (url, init) => {
        const request = new Request(url, init);
        methods.push(request.headers.get("mcp-method")!);
        return w.gateway.fetch(request);
      },
    });
    const signal = AbortSignal.timeout(10_000);
    const offered: string[] = [];
    for await (const page of client.pages(w.key, signal)) for (const tool of page.tools) offered.push(String(tool.name));
    expect(offered).toContain("drive_list_files");
    expect(offered).not.toContain("drive_create_file");
    const reply = await client.request({ id: 10, method: "tools/call", token: w.key, signal, params: { name: "drive_list_files", arguments: {} } });
    expect(reply.result?.isError).not.toBe(true);
    expect(reply.result?.resultType).toBe("complete");
    expect(reply.receipt).toBeTruthy();
    expect(reply.result?._meta).toMatchObject({ "com.admetos/receipt-id": reply.receipt });
    expect(methods).toEqual(["tools/list", "tools/call"]);
  });

  it("onboards an SDK product without new gateway handlers, including concurrent writes and a lost response", async () => {
    const { state, renewed, raw } = await w.onboard();
    const get = () => w.call("notes_get_note", { id: "one" }, renewed);
    expect(await w.list(renewed)).toContain("notes_get_note");
    expect((await get()).structuredContent).toMatchObject({ title: "First" });
    const rename = (title: string, key: string) => w.call("notes_rename_note", { id: "one", title, idempotencyKey: key }, renewed);
    // The wrapper alone can supply a native product key. Policy, signed
    // arguments, product and both reservation layers see the same value.
    const wrapped = () => w.call("notes_rename_note", { id: "one", title: "Next" }, renewed, "rename-1");
    const pair = await Promise.all([wrapped(), rename("Next", "rename-1")]);
    expect(pair.filter(r => !r.isError)).toHaveLength(1);
    expect(state.calls).toBe(1);
    expect((await rename("Different", "rename-1")).isError).toBe(true);
    expect(state.title).toBe("Next");
    expect((await rename("No receipt", "rename-2")).isError).toBe(true);
    expect((await rename("No receipt", "rename-2")).isError).toBe(true);
    expect(state.calls).toBe(2);
    expect(raw.prepare("select count(*) as n from admetos_mcp_commands where completed_at is null").get()).toEqual({ n: 1 });
    const status = async (key: string) => (await w.status("notes_rename_note", key, renewed)).structuredContent?.operation;
    expect(await status("rename-1")).toMatchObject({ assessment: "acknowledged", retrySafe: false });
    expect(await status("rename-2")).toMatchObject({ assessment: "unresolved", retrySafe: false });
    expect(await status("rename-3")).toMatchObject({ assessment: "no_record", retrySafe: false });
    state.loseReply = true;
    expect((await rename("Lost reply", "rename-3")).isError).toBe(true);
    const result = await status("rename-3");
    expect(result).toMatchObject({ state: "submitted", productState: "complete", assessment: "product_acknowledged", retrySafe: false });
    expect(JSON.stringify(result)).not.toMatch(/rename-3|Lost reply|sha256/);
    expect((await rename("Lost reply", "rename-3")).isError).toBe(true);
    expect(state.calls).toBe(3);
    expect(state.statusRequests).toBe(4);
    expect(raw.prepare("select count(*) as n from admetos_mcp_commands").get()).toEqual({ n: 3 });
    state.allowed = false;
    expect(await status("rename-3")).toMatchObject({ assessment: "unavailable", retrySafe: false });
    expect((await get()).isError).toBe(true);
    expect((await rename("Denied", "rename-4")).isError).toBe(true);
    expect(state.calls).toBe(3);
  }, 15_000);

  it("shows only workspace totals to people with the separate Billing scope and an admin role", async () => {
    const scope = "billing:summary";
    const form = new URLSearchParams({ name: "Finance", org: "acme", days: "1", selection: "inherit", scope });
    const extract = async (response: Response) => {
      const key = /value="(amk_[A-Za-z0-9]+)"/.exec(await response.text())?.[1];
      expect(key).toBeTruthy();
      return key!;
    };
    const owner = await extract(await w.submit("/mcp-keys", form));
    const member = await extract(await w.acme.member.browser.fetch("/mcp-keys", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: form.toString(),
    }));
    const { finance, acme } = w;
    const orgId = acme.id;
    const manager = await walletToken({ app: null, orgId, role: "owner", scope: "org:admin wallet:read" });
    await finance.fund(orgId, 200);
    await finance.fund(ORG_B, 800);
    for (const subject of [{ kind: "org" }, { kind: "app", app: "operate" }]) {
      expect((await finance.call("PUT", "/v1/budgets", manager, {
        subject, window: "day", limitCredits: subject.kind === "org" ? 100 : 20,
      })).status).toBe(200);
    }
    const before = finance.invariants(orgId);
    expect(await w.list(member)).not.toContain("billing_wallet_summary");
    expect((await w.call("billing_wallet_summary", {}, member)).isError).toBe(true);
    expect((await w.call("billing_wallet_summary", {}, w.key)).isError).toBe(true);
    expect((await w.call("billing_wallet_summary", {}, w.agent)).isError).toBe(true);
    expect((await w.list(owner)).filter(n => !n.startsWith("admetos_")).sort()).toEqual(["billing_org_budgets", "billing_wallet_summary"]);
    expect((await w.call("billing_wallet_summary", {}, owner)).structuredContent).toEqual({
      currency: "USD", balanceMicros: 200000, heldMicros: 0, availableMicros: 200000, availableCredits: 200,
    });
    expect((await w.call("billing_org_budgets", {}, owner)).structuredContent).toEqual({
      currency: "USD", budgets: [{ period: "day", limitMicros: 100000, perActionMicros: null, usedMicros: 0, heldMicros: 0 }],
    });
    expect(w.seen.at(-1)).toMatchObject({ app: "billing", method: "tools/call", scope, permit: { purpose: "call", tool: "org_budgets" } });
    expect((await w.call("billing_wallet_summary", { orgId: ORG_B }, owner)).isError).toBe(true);
    expect((await finance.call("GET", "/v1/wallet", owner)).status).toBe(401);
    const rest = await finance.app.request(billingManifest.mcp.url, {
      method: "POST", headers: { authorization: "Bearer " + manager, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(rest.status).toBe(401);
    expect(finance.invariants(orgId)).toEqual(before);
  });

  it("serves scoped Collab reads with live room access and recipient-only notification contents", async () => {
    const { rooms, raw } = w.collab;
    const owner = { orgId: w.acme.id, id: w.acme.owner.id, kind: "person" as const, role: "owner" as const };
    await rooms.createRoom(owner, { id: "design", permissions: { defaultAccess: "read", agentCeiling: "read" } });
    const thread = await rooms.createThread(owner, "design", { body: `A decision for @[Scout](${AGENT.id})` });
    const previous = Number((raw.prepare("select total_changes() as n").get() as { n: number }).n);
    const listed = await w.call("collab_list_threads", { room: "design" });
    expect(listed.structuredContent).toMatchObject({ room: "design", threads: [{ id: thread.id }] });
    expect(JSON.stringify(listed.structuredContent)).not.toContain("subscribers");
    const comments = await w.call("collab_list_comments", { room: "design", thread: thread.id });
    expect(comments.structuredContent).toMatchObject({ comments: [{ text: thread.comments[0]!.body }] });
    expect(w.seen.at(-1)?.scope).toBe("collab:read");
    const inbox = await w.call("collab_recent_notifications");
    expect(inbox.structuredContent).toMatchObject({ notifications: [{ room: "design", thread: thread.id, unread: true, mentioned: true }] });
    expect(w.seen.at(-1)?.scope).toBe("collab:inbox");
    const minted = await w.submit("/mcp-keys", new URLSearchParams({ org: "acme", scope: "collab:inbox", days: "1", selection: "inherit", name: "Notifications" }));
    const key = /value="(amk_[A-Za-z0-9]+)"/.exec(await minted.text())?.[1];
    expect(key).toBeTruthy();
    expect((await w.list(key!)).filter(n => n.startsWith("collab_"))).toEqual(["collab_recent_notifications"]);
    expect((await w.call("collab_list_threads", { room: "design" }, key!)).isError).toBe(true);
    expect((await w.call("collab_recent_notifications", {}, key!)).structuredContent).toEqual({ notifications: [] });
    expect(raw.prepare("select total_changes() as n").get()).toMatchObject({ n: previous });
    await rooms.updateRoom(owner, "design", { permissions: { defaultAccess: "read", agentCeiling: "none" } });
    expect((await w.call("collab_list_comments", { room: "design", thread: thread.id })).isError).toBe(true);
    expect((await w.call("collab_recent_notifications")).structuredContent).toEqual({ notifications: [] });
  });

  it("reuses only metadata across fresh exchanges of one key, with two opt-outs and live revocation", async () => {
    const form = new URLSearchParams({ name: "Compare", org: "acme", days: "1", selection: "inherit", scope: "drive:read" });
    form.append("scope", "messaging:read");
    const other = /value="(amk_[A-Za-z0-9]+)"/.exec(await (await w.submit("/mcp-keys", form)).text())?.[1];
    expect(other).toBeTruthy();
    const token = await w.directory().accessKeyToken!(other!, AbortSignal.timeout(5000));
    const keyId = String(decodeJwt(token.access_token).key);
    const burst = async (server: ReturnType<typeof createGateway>, token: string, n: number, reads: number) => {
      const before = { ...w.counts };
      const rows = await discoveryBurst(server, token, n);
      expect(w.counts.directory - before.directory).toBe(n);
      // Every request must redeem its own key. Product list exchange and
      // fetch are the only work that can be avoided here.
      expect(w.counts.exchanges - before.exchanges).toBe(n + reads);
      expect(w.counts.product - before.product).toBe(reads);
      return rows[0]!;
    };
    const server = w.fresh(true, "credential");
    const first = await burst(server, w.key, 4, 1);
    expect(first).toContain("drive_list_files");
    expect(await burst(server, w.key, 1, 0)).toEqual(first);
    expect(await burst(server, other!, 1, 1)).toEqual(first);
    expect(await burst(server, other!, 1, 0)).toEqual(first);
    expect(await burst(w.fresh(true, "token"), w.key, 2, 2)).toEqual(first);
    expect(await burst(w.fresh(true, "off"), w.key, 2, 2)).toEqual(first);
    const off = new URLSearchParams({ org: "acme", target: "key:" + keyId, preset: "off", revision: "0" });
    expect((await w.submit("/mcp-permissions", off)).status).toBe(200);
    expect(await burst(server, other!, 1, 0)).not.toContain("drive_list_files");
    expect(await burst(server, w.key, 1, 0)).toEqual(first);
    // The same credential must fail redemption immediately after revocation.
    await w.acme.owner.browser.post("/mcp-keys/revoke", { key: keyId });
    const before = { ...w.counts };
    const response = await server.fetch(new Request(MCP_ORIGIN + "/acme/all", {
      method: "POST", headers: { authorization: "Bearer " + other, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }));
    expect(response.status).toBe(401);
    expect(w.counts).toEqual({ ...before, exchanges: before.exchanges + 1 });
  }, 20_000);

  it("checks a whole read list against the live editor and never writes from its preview form", async () => {
    const path = "/mcp-permissions";
    const token = await w.directory().accessKeyToken!(w.key, AbortSignal.timeout(5000));
    const target = "key:" + String(decodeJwt(token.access_token).key);
    const html = await (await w.acme.owner.browser.fetch(path + "?org=acme&target=" + encodeURIComponent(target))).text();
    const seen = /name="seen\.drive" value="([^"]+)"/.exec(html)?.[1];
    expect(seen).toBeTruthy();
    const readList = "admetos.read-list/v1 person\ndrive_list_files drive:read\n";
    const form = (other: Record<string, string> = {}) => new URLSearchParams({
      org: "acme", target, revision: "0", intent: "read-list", readList, "seen.drive": seen!, ...other,
    });
    const before = await w.list(w.key);
    expect(before).toContain("drive_list_files");
    expect(before.length).toBeGreaterThan(11);
    for (const params of [
      form({ target: "workspace" }), form({ target: "me" }), form({ intent: "save" }),
      form({ graph: "on" }), form({ expiresAt: "none" }), form({ "seen.drive": "outdated" }),
      form({ readList: readList.replace("person", "agent") }),
      form({ readList: readList.replace("drive:read", "messaging:read") }),
      form({ readList: readList + "messaging_peek messaging:read" }),
      form({ readList: readList + "drive_create_folder drive:write" }),
      form({ readList: readList + "drive_do_not_echo drive:read" }),
      form({ readList: readList + "drive_list_files drive:read" }),
    ]) {
      const invalid = await w.submit(path, params);
      expect(invalid.status).toBe(400);
      expect(await invalid.text()).not.toContain("do_not_echo");
    }
    for (const field of ["readList", "intent", "seen.drive"]) {
      const duplicate = form();
      duplicate.append(field, duplicate.get(field)!);
      expect((await w.submit(path, duplicate)).status).toBe(400);
    }
    const missing = form();
    missing.delete("seen.drive");
    expect((await w.submit(path, missing)).status).toBe(400);
    expect((await w.submit(path, form({ revision: "1" }))).status).toBe(409);
    const review = await w.submit(path, form());
    expect(review.status).toBe(200);
    const body = await review.text();
    expect(body).toContain("Saving replaces the entire selection");
    expect(body).toContain("Workspace graph · Off → Off");
    expect(body).toContain("Not saved");
    expect(body).not.toContain('name="readList"');
    expect(await w.list(w.key)).toEqual(before);
    expect((await w.submit(path, form())).status).toBe(200);
  }, 20_000);

  it("closing access in Accounts stops both subjects without waiting for token or cache expiry", async () => {
    const before = w.seen.length;
    const form = new URLSearchParams({ org: "acme", target: "workspace", preset: "off", revision: "0" });
    expect((await w.submit("/mcp-permissions", form)).status).toBe(200);
    for (const token of [w.agent, w.key]) {
      expect(await w.list(token)).not.toContain("drive_list_files");
      expect((await w.call("drive_list_files", {}, token)).isError).toBe(true);
    }
    expect(w.seen).toHaveLength(before);
  });
});
it("checks the D1 command adapter against the product conformance fixture", async () => {
  const { d1, raw } = testD1();
  try {
    raw.exec(MCP_COMMANDS_SQL);
    const result = await verifyMcpCommands({ open: () => d1McpCommands(d1) });
    expect(result).toMatchObject({ ok: true, contenders: 8, completed: 1, unresolved: 2, observations: 11 });
    const order = await verifyMcpCommandOrder({ open: () => d1McpCommands(d1) });
    expect(order.ok).toBe(true);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_SQLITE_ORDER " + JSON.stringify(order));
  } finally { raw.close(); }
});
it("bounds product retention work and never expires unresolved operations", async () => {
  const { d1, raw } = testD1();
  raw.exec(MCP_COMMANDS_SQL);
  const now = 2_000_000_000_000;
  const add = raw.prepare("insert into admetos_mcp_commands values (?, ?, 'digest', 10, ?)");
  add.run("acme", "pending", null);
  add.run("other", "recent", now - 30 * 86_400_000);
  for (let i = 0; i < 1001; i++) add.run("other", "old-" + i, 20);
  expect(await pruneMcpCommands(d1, now)).toBe(1000);
  expect(await pruneMcpCommands(d1, now)).toBe(1);
  expect(await pruneMcpCommands(d1, now)).toBe(0);
  expect(raw.prepare("select operation from admetos_mcp_commands order by operation").all()).toEqual([
    { operation: "pending" }, { operation: "recent" },
  ]);
  raw.close();
});
// A burst uses the same token, same isolate and empty cache. Every
// directory read is live. Only subsequent metadata fetches may coalesce.
async function discoveryBurst(gateway: ReturnType<typeof createGateway>, token: string, size: number) {
  const client = createGatewayClient({
    url: MCP_ORIGIN + "/acme/all", client: { name: "burst", version: "1" },
    fetch: async (url, init) => gateway.fetch(new Request(url, init)),
  });
  const signal = AbortSignal.timeout(12_000);
  const rows = await Promise.all(Array.from({ length: size }, async (_, index) => {
    const reply = await client.request({ token, signal, id: index + 1, method: "tools/list" });
    expect(reply.status).toBe(200);
    expect(reply.error).toBeUndefined();
    expect(reply.result?.resultType).toBe("complete");
    const tools = reply.result?.tools as { name: string }[];
    return tools.map(t => t.name);
  }));
  for (const row of rows) expect(row).toEqual(rows[0]);
  return rows;
}

// Exercise the exact serialization emitted by registration and installation.
it("reuses only complete matching public declarations from real registrations", async () => {
  const { sqlite, acme } = await world(true);
  const rows = sqlite.prepare(`select i."appId", c.metadata, i.tools from "appInstallation" i join "oauthClient" c
    on c."softwareId" = i."appId" and c."applicationType" = 'web'
    where i."organizationId" = ? and i."mcpGrant" is not null order by i."appId"`).all(acme.id) as { appId: string; metadata: string; tools: string }[];
  expect(rows).toHaveLength(8);
  const cached = declarationReader();
  const ordinary = declarationReader(0);
  const reused: string[] = [];
  let total = 0;
  for (const row of rows) {
    const current = cached(row)!;
    const rebuilt = ordinary(row)!;
    expect(current).toEqual(rebuilt);
    expect(cached(row)).toEqual(rebuilt);
    total += current.tools.length;
    if (cached(row) === current) reused.push(row.appId);
    expect(cached({ ...row, tools: null })?.tools).toEqual([]);
    expect(cached(row)).toEqual(rebuilt);
  }
  expect(total).toBe(125);
  expect(reused).toEqual(["candor", "connections", "drive", "research"]);
  if (process.env.MCP_DECLARATION_BENCH === "1") {
    for (const group of [rows, rows.filter(r => r.appId === "connections"), rows.filter(r => r.appId === "drive")]) {
      const measure = (read: ReturnType<typeof declarationReader>) => {
        let count = 0;
        const start = performance.now();
        for (let i = 0; i < 20; i++) for (const row of group) count += read(row)!.tools.length;
        return { ms: (performance.now() - start) / 20, count };
      };
      const times = { before: [] as number[], after: [] as number[], paired: [] as number[] };
      for (let i = 0; i < 45; i++) {
        const [first, second] = i % 2 === 0 ? [measure(ordinary), measure(cached)] : [measure(cached), measure(ordinary)];
        const [a, b] = i % 2 === 0 ? [first, second] : [second, first];
        expect(a.count).toBe(b.count);
        if (i < 5) continue;
        times.before.push(a.ms);
        times.after.push(b.ms);
        times.paired.push(a.ms - b.ms);
      }
      const summarize = (a: number[]) => {
        const order = [...a].sort((x,y) => x-y);
        return { p50Ms: order[19], p95Ms: order[37] };
      };
      console.log("MCP_DECLARATIONS " + JSON.stringify({
        apps: group.length, group: group.length === 1 ? group[0]!.appId : "all", reused,
        before: summarize(times.before), after: summarize(times.after), paired: summarize(times.paired),
        faster: times.paired.filter(d => d > 0).length,
      }));
    }
  }
}, 30_000);

// Optional wall-clock samples. Keep service-count invariants in ordinary tests
// and timings out of CI thresholds. Each series stays under default limits.
if (process.env.MCP_BENCH === "1") it("measures the authorized local request path", async () => {
  const { fresh, counts, agent, key, policy } = await world(true);
  const scenarios = ["key-token", "key-credential"];
  if (!process.env.MCP_KEY_BENCH_ONLY) scenarios.unshift("core", "directory", "all-unbatched", "all-cold", "all-warm", "search", "read");
  let referenceNames: string[] | undefined;
  for (const scenario of scenarios) {
    const keyed = scenario.startsWith("key-");
    const all = keyed || scenario.startsWith("all-");
    const list = all || scenario === "core";
    const params = list ? {} : scenario === "read" ? { name: "drive_list_files", arguments: {} }
      : { name: "admetos_search", arguments: scenario === "directory" ? {} : { query: "list drive files", limit: 5 } };
    const samples: number[] = [];
    let accesses: Record<string, number> | undefined;
    let tools = 0;
    let resultBytes = 0;
    let server = fresh(true, scenario === "key-token" ? "token" : "credential");
    const client = createGatewayClient({
      url: MCP_ORIGIN + "/acme" + (all ? "/all" : ""), client: { name: "bench", version: "1" },
      fetch: async (url, init) => server.fetch(new Request(url, init)),
    });
    for (let i = 0; i < 45; i++) {
      if (scenario === "all-cold" || scenario === "all-unbatched") server = fresh(scenario === "all-cold");
      const previous = { ...counts, policy: policy.requests.length };
      const signal = AbortSignal.timeout(12_000);
      const t = performance.now();
      const r = await client.request({ token: keyed ? key : agent, signal, id: i + 1, method: list ? "tools/list" : "tools/call", params });
      const ms = performance.now() - t;
      expect(r.status).toBe(200);
      expect(r.result?.resultType).toBe("complete");
      expect(r.result?.isError).not.toBe(true);
      if (i < 5) continue;
      samples.push(ms);
      const delta = { directory: counts.directory - previous.directory, exchanges: counts.exchanges - previous.exchanges,
        product: counts.product - previous.product, policy: policy.requests.length - previous.policy };
      if (!accesses) {
        accesses = delta;
        resultBytes = new TextEncoder().encode(JSON.stringify(r.result)).length;
        tools = Array.isArray(r.result?.tools) ? r.result.tools.length : 0;
        if (keyed) expect(tools).toBe(MCP_CORE_TOOL_NAMES.length + 6);
        else if (all) {
          const names = (r.result!.tools as { name: string }[]).map(t => t.name);
          checkFixtureListing(names, "handlerAgent");
          referenceNames ??= names;
        }
      }
      if (all && !keyed) {
        const names = (r.result!.tools as { name: string }[]).map(t => t.name);
        expect(names).toEqual(referenceNames);
      }
      expect(delta).toEqual(accesses);
    }
    samples.sort((a, b) => a - b);
    console.log(JSON.stringify({ scenario, samples: samples.length, p50Ms: samples[19], p95Ms: samples[37],
      accesses, resultBytes, ...(tools ? { tools } : {}) }));
  }
  if (process.env.MCP_KEY_BENCH_ONLY) return;
  const elapsed: number[] = [];
  const clients = 8;
  for (let i = 0; i < 22; i++) {
    const server = fresh();
    const before = { ...counts, policy: policy.requests.length };
    const start = performance.now();
    const rows = await discoveryBurst(server, agent, clients);
    const ms = performance.now() - start;
    expect(rows[0]).toContain("drive_list_files");
    expect(counts.directory - before.directory).toBe(clients);
    expect(counts.exchanges - before.exchanges).toBe(2);
    expect(counts.product - before.product).toBe(7);
    expect(policy.requests.length - before.policy).toBe(0);
    if (i >= 2) elapsed.push(ms);
  }
  elapsed.sort((a, b) => a - b);
  console.log(JSON.stringify({ scenario: "burst", clients, samples: elapsed.length, p50Ms: elapsed[9], p95Ms: elapsed[18],
    accesses: { directory: clients, exchanges: 2, product: 7, policy: 0 } }));
}, 180_000);
it("answers a three-tool schema search with one live directory read and no call or policy evaluation", async () => {
  const w = await world();
  const sdk = createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "inspection", version: "1" },
    fetch: async (input, init) => w.gateway.fetch(new Request(input, init)) });
  const auth = { token: w.agent, signal: AbortSignal.timeout(15_000) };
  const previous = { ...w.counts };
  const result = await sdk.search({ ...auth, app: "drive", query: "file", includeSchemas: true });
  expect(result.hits).toHaveLength(3);
  expect(result.complete).toBe(true);
  expect(w.counts).toEqual({ directory: previous.directory + 1, product: previous.product + 1, exchanges: previous.exchanges + 1 });
  expect(w.policy.requests).toHaveLength(0);
  for (const [index, t] of result.hits.entries()) {
    expect(t.details).toBeDefined();
    const description = await sdk.request({ ...auth, method: "tools/call", id: index + 10,
      params: { name: "admetos_describe", arguments: { name: t.name } } });
    expect(description.result?.structuredContent).toMatchObject({ name: t.name, effect: t.effect, ...t.details });
  }
  expect(w.counts.directory).toBe(previous.directory + 4);
  expect(w.seen.every(q => q.method === "tools/list" && q.permit.purpose === "list")).toBe(true);
  expect(w.policy.requests).toHaveLength(0);
}, 30_000);
const exactReads = ["cards_list_cards", "drive_list_files", "candor_evidence_list",
  "connections_linear_list_linear_issues", "messaging_peek", "collab_recent_notifications"];

it("prepares a five-app list with minimum signed listing count and no policy or business calls", async () => {
  const w = await world();
  const selected = ([["candor", 4], ["collab", 3], ["connections", 1], ["drive", 6], ["messaging", 1]] as const)
    .flatMap(([app, limit]) => inventory.tools.filter(t => t.id === app && t.readList && t.audiences.includes("agent") &&
      (app !== "connections" || t.name === "connections_linear_list_linear_issues")).slice(0, limit));
  const names = selected.map(t => t.name);
  expect(names).toHaveLength(15);
  const list = ["admetos.read-list/v1 agent", ...selected.map(t => [t.name, ...t.scopes].join(" "))].join("\n");
  const client = () => {
    const gateway = w.fresh(true, "off");
    return createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "list", version: "1" },
      fetch: async (input, init) => gateway.fetch(new Request(input, init)) });
  };
  const auth = () => ({ token: w.agent, signal: AbortSignal.timeout(15_000) });
  const baseline = client();
  const start = { ...w.counts };
  for (let i = 0; i < names.length; i += 6) {
    expect((await baseline.prepareReads({ ...auth(), names: names.slice(i, i + 6) })).complete).toBe(true);
  }
  expect(w.counts.directory - start.directory).toBe(3);
  expect(w.listings).toHaveLength(7);
  const mid = { ...w.counts };
  const planned = await client().prepareReadList({ ...auth(), principal: "agent", list });
  expect(planned.complete).toBe(true);
  expect(planned.plan.productListings).toBe(5);
  expect(planned.checkedGroups).toBe(3);
  expect(planned.reads.every(r => r.state === "matches")).toBe(true);
  expect(planned.reads.map(t => t.name)).toEqual(names);
  expect(w.counts.directory - mid.directory).toBe(3);
  const narrow = w.listings.slice(7);
  expect(narrow).toHaveLength(5);
  for (const t of narrow) {
    const tools = selected.filter(s => s.id === t.app).map(s => s.name.slice(t.app.length + 1));
    expect(t.selected).toEqual(tools);
    expect([...t.names].sort()).toEqual(tools);
  }
  expect(w.seen.every(x => x.method === "tools/list" && x.permit.purpose === "list")).toBe(true);
  expect(w.policy.requests).toHaveLength(0);
  await w.grant("DELETE");
  const loss = await client().prepareReadList({ ...auth(), principal: "agent", list });
  expect(loss.complete).toBe(false);
  expect(loss.prepared).toBeUndefined();
  expect(loss.reads.find(t => t.name === "connections_linear_list_linear_issues")?.state).toBe("unavailable");
  expect(w.policy.requests).toHaveLength(0);
}, 40_000);

it("transfers only selected read metadata and cannot reuse a partial list as a complete catalog", async () => {
  const w = await world();
  const server = MCP_ORIGIN + "/acme";
  const sdk = createGatewayClient({ url: server, client: { name: "wire", version: "1" },
    fetch: async (input, init) => w.gateway.fetch(new Request(input, init)) });
  const auth = () => ({ token: w.agent, signal: AbortSignal.timeout(8000) });
  const names = exactReads.map(t => t.split("_")[0]!);
  const result = await sdk.checkReads({ ...auth(), names: exactReads });
  expect(result.complete).toBe(true);
  const partial = [...w.listings];
  expect(partial).toHaveLength(6);
  for (const t of partial) {
    const expected = exactReads.find(n => n.startsWith(t.app + "_"))!.slice(t.app.length + 1);
    expect(t.selected).toEqual([expected]);
    expect(t.names).toEqual([expected]);
  }
  for (const app of names) {
    const report = await sdk.request({ ...auth(), id: 1, method: "tools/call",
      params: { name: "admetos_search", arguments: { app, limit: 3 } } });
    expect(report.result?.isError).not.toBe(true);
  }
  const full = w.listings.slice(partial.length);
  expect(full.map(t => t.app)).toEqual(names);
  for (const t of full) {
    const prior = partial.find(r => r.app === t.app)!;
    expect(t.names).toContain(prior.names[0]);
    expect(t.selected.length).toBeGreaterThan(prior.selected.length);
    expect(prior.scopes.every(s => t.scopes.includes(s))).toBe(true);
  }
  const counts = (rows: typeof partial) => ({
    apps: rows.length, names: rows.reduce((n, r) => n + r.names.length, 0),
    selected: rows.reduce((n, r) => n + r.selected.length, 0),
    bytes: rows.reduce((n, r) => n + r.bytes, 0), scopes: rows.reduce((n, r) => n + r.scopes.length, 0),
  });
  const before = counts(full), after = counts(partial);
  expect(after.bytes).toBeLessThan(before.bytes);
  expect(after.scopes).toBeLessThan(before.scopes);
  const prior = w.listings.length;
  const again = await sdk.checkReads({ ...auth(), names: ["drive_get_file", "connections_linear_list_linear_issues"] });
  expect(again.complete).toBe(true);
  expect(w.listings.slice(prior).map(t => t.app)).toEqual(["connections"]);
  expect(w.policy.requests).toHaveLength(0);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_EXACT_SELECTION " + JSON.stringify({ before, after }));
}, 30_000);

it("conditions real signed reads on the inspected connection and current provider visibility", async () => {
  const w = await world();
  const server = MCP_ORIGIN + "/acme";
  const client = createGatewayClient({ url: server, client: { name: "host", version: "1" },
    fetch: async (input, init) => w.gateway.fetch(new Request(input, init)) });
  const auth = (token: string) => ({ token, signal: AbortSignal.timeout(12_000) });
  const names = ["cards_list_cards", "drive_list_files", "candor_evidence_list", "connections_linear_list_linear_issues", "messaging_peek"];
  const reads = names.map(name => ({ name }));
  const prepared = await client.prepareReads({ ...auth(w.agent), names });
  expect(prepared.complete).toBe(true);
  expect(w.seen).toHaveLength(5);
  expect(w.policy.requests).toHaveLength(0);
  const confirmed = await client.readPrepared({ ...auth(w.agent), prepared, reads });
  expect(confirmed.outcomes.map(r => r.state)).toEqual(names.map(() => "success"));
  expect(w.seen.filter(row => row.method === "tools/list")).toHaveLength(10);
  expect(w.seen.filter(row => row.method === "tools/call")).toHaveLength(5);
  for (const row of w.listings) {
    const expected = names.find(t => t.startsWith(row.app + "_"))!;
    expect(row.selected).toEqual([expected.slice(row.app.length + 1)]);
  }

  const workflow = workflows.find(t => t.id === "project-status")!;
  const review = () => client.prepareWorkflow({ ...auth(w.agent), workflow, approved: { server, reviewId: workflow.reviewId } });
  const active = await review();
  expect(active.state).toBe("review_input");
  expect(active.prepared?.complete).toBe(true);
  expect((await w.grant("DELETE")).status).toBe(200);
  const denied = await client.readPrepared({ ...auth(w.agent), prepared: active.prepared!, concurrency: 1,
    reads: workflow.steps.map(t => ({ name: t.name })) });
  expect(denied.outcomes.map(r => r.state)).toEqual(["tool_error", "not_sent"]);
  const missing = await review();
  expect(missing.state).toBe("blocked");
  expect(missing.prepared).toBeUndefined();
  expect(w.seen.filter(row => row.method === "tools/call")).toHaveLength(5);
  expect(w.policy.requests).toHaveLength(5);

  const single = await client.prepareReads({ ...auth(w.key), names: ["drive_list_files"] });
  const ask = (token: string) => client.readPrepared({ ...auth(token), prepared: single, reads: [{ name: "drive_list_files" }] });
  const other = await w.submit("/mcp-keys", new URLSearchParams({
    org: "acme", name: "Other client", days: "1", selection: "inherit", scope: "drive:read",
  }));
  const second = /value="(amk_[A-Za-z0-9]+)"/.exec(await other.text())?.[1];
  expect(second).toBeTruthy();
  expect((await ask(second!)).complete).toBe(false);
  expect((await ask(w.agent)).complete).toBe(false);
  expect(w.policy.requests).toHaveLength(5);
  expect((await ask(w.key)).complete).toBe(true);
  expect(w.policy.requests).toHaveLength(6);
  expect(w.deliveries).toHaveLength(0);
}, 30_000);

it("checks every reviewed workflow through signed handlers and blocks the next check on lost provider access", async () => {
  const w = await world();
  const server = MCP_ORIGIN + "/acme";
  // Force every verification through the handlers, including checks on
  // a repeated read in a second workflow.
  const gateway = w.fresh(true, "off");
  const client = createGatewayClient({ url: server, client: { name: "review", version: "1" },
    fetch: async (input, init) => gateway.fetch(new Request(input, init)) });
  const finance = workflows.find(t => t.id === "payment-review")!;
  const form = new URLSearchParams({ name: "Review only", org: "acme", days: "1", selection: "inherit" });
  for (const scope of finance.products.flatMap(p => p.scopes)) form.append("scope", scope);
  const issued = await w.submit("/mcp-keys", form);
  const owner = /value="(amk_[A-Za-z0-9]+)"/.exec(await issued.text())?.[1];
  expect(owner).toBeTruthy();
  const check = (workflow: typeof finance, token = w.agent) => client.checkWorkflow({
    token, workflow, signal: AbortSignal.timeout(5000), approved: { server, reviewId: workflow.reviewId },
  });
  const seen = new Set<string>();
  for (const workflow of workflows) {
    const index = w.seen.length;
    const offset = w.listings.length;
    const result = await check(workflow, workflow === finance ? owner! : w.agent);
    expect(result.state, workflow.id).toBe(workflow.id === "project-status" ? "review_input" : "matches");
    const names = w.seen.slice(index).map(r => r.app);
    expect(names.sort()).toEqual(workflow.products.map(p => p.app));
    for (const { app, scopes } of workflow.products) {
      const expected = workflow.steps.filter(t => t.name.startsWith(app + "_")).map(t => t.name.slice(app.length + 1)).sort();
      expect(w.listings.slice(offset).find(t => t.app === app)).toMatchObject({ selected: expected, names: expected, scopes });
    }
    for (const app of names) seen.add(app);
  }
  expect(seen.size).toBe(8);
  expect((await check(finance)).state).toBe("blocked");
  const warm = createGatewayClient({ url: server, client: { name: "cache", version: "1" },
    fetch: async (input, init) => w.gateway.fetch(new Request(input, init)) });
  const task = workflows.find(t => t.id === "file-discussion")!;
  const repeat = () => warm.checkWorkflow({ token: w.agent, signal: AbortSignal.timeout(5000),
    workflow: task, approved: { server, reviewId: task.reviewId } });
  const first = await repeat();
  expect(first.state).toBe("matches");
  const before = { ...w.counts };
  expect(await repeat()).toEqual(first);
  expect(w.counts).toEqual({ ...before, directory: before.directory + 1 });
  const project = workflows.find(t => t.id === "project-status")!;
  const linked = () => warm.checkWorkflow({ token: w.agent, signal: AbortSignal.timeout(5000),
    workflow: project, approved: { server, reviewId: project.reviewId } });
  expect((await linked()).state).toBe("review_input");
  const linkedCalls = w.seen.length;
  expect((await w.grant("DELETE")).status).toBe(200);
  expect(await linked()).toMatchObject({
    state: "blocked", reads: [{ state: "unavailable" }, { state: "matches" }],
  });
  expect(w.seen.slice(linkedCalls).map(r => r.app)).toEqual(["connections"]);
  expect((await w.grant("PUT")).status).toBe(200);
  expect((await linked()).state).toBe("review_input");
  expect(w.seen.every(q => q.method === "tools/list" && q.permit.purpose === "list")).toBe(true);
  expect(w.policy.requests).toHaveLength(0);
  expect(w.deliveries).toHaveLength(0);
}, 30_000);

it("checks six exact reads across independent services and loses a live grant without opening a record", async () => {
  const w = await world();
  const sdk = createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "inspection", version: "1" },
    fetch: async (input, init) => w.gateway.fetch(new Request(input, init)) });
  const check = (token = w.agent, names = exactReads) => sdk.checkReads({ token, signal: AbortSignal.timeout(15_000), names });
  const before = { ...w.counts };
  const first = await check();
  expect(first.reads.map(row => row.name)).toEqual(exactReads);
  expect(first.reads.map(row => row.state)).toEqual(exactReads.map(() => "listed"));
  expect(first.complete).toBe(true);
  expect(w.counts).toEqual({ directory: before.directory + 1, exchanges: before.exchanges + 1, product: before.product + 6 });
  expect(w.seen.every(q => q.method === "tools/list" && q.permit.purpose === "list")).toBe(true);
  for (const row of first.reads) {
    if (row.state !== "listed") throw Error("Missing expected schema");
    const description = await sdk.request({ token: w.agent, signal: AbortSignal.timeout(15_000),
      method: "tools/call", id: 2, params: { name: "admetos_describe", arguments: { name: row.name } } });
    expect(description.result?.structuredContent).toMatchObject({ name: row.name, effect: "read", ...row.details });
  }
  const denied = await check(w.key, ["messaging_peek", "drive_create_folder", "drive_list_files"]);
  expect(denied.reads.map(row => row.state)).toEqual(["unavailable", "unavailable", "listed"]);
  expect((await w.submit("/mcp-permissions", new URLSearchParams({
    org: "acme", revision: "0", target: "me", preset: "off",
  }))).status).toBe(200);
  const stopped = await check(w.key, ["drive_list_files"]);
  expect(stopped.reads).toEqual([{ name: "drive_list_files", state: "unavailable" }]);
  expect(stopped.complete).toBe(false);
  expect((await check()).reads).toEqual(first.reads);
  expect(w.seen.every(q => q.method === "tools/list")).toBe(true);
  expect(w.policy.requests).toHaveLength(0);
}, 30_000);

if (process.env.MCP_READ_CHECK_BENCH === "1") it("compares six exact read checks with six parallel descriptions", async () => {
  const encoder = new TextEncoder();
  for (const fixture of ["provider", "static"] as const) for (const cache of ["off", "credential"] as const) {
    const names = exactReads.map(n => fixture === "static" && n.startsWith("connections_") ? "research_get_task" : n);
    const freshLists = fixture === "provider" ? 1 : 0;
    const samples = { separate: [] as number[], grouped: [] as number[] };
    const pairs: number[] = [];
    const wire = { separate: 0, grouped: 0 };
    // Two independent caches per cohort. Alternate order. The separate
    // gateway sees at most 78 calls, below its normal rate limit.
    for (let cohort = 0; cohort < 4; cohort++) {
      const { fresh, agent: token, counts, policy } = await world(true);
      const servers = { separate: fresh(true, cache), grouped: fresh(true, cache) };
      const order = ["separate", "grouped"] as const;
      for (let round = 0; round < 13; round++) {
        let reference: unknown;
        for (const kind of ((cohort + round) % 2 ? [...order].reverse() : order)) {
          const grouped = kind === "grouped";
          const sdk = createGatewayClient({
            url: MCP_ORIGIN + "/acme", client: { name: "inspect", version: "1" },
            fetch: async (input, init) => {
              const res = await servers[kind].fetch(new Request(input, init));
              // Measure bodies only on the initial untimed pair.
              if (!cohort && !round) wire[kind] += encoder.encode(String(init?.body)).byteLength + (await res.clone().arrayBuffer()).byteLength;
              return res;
            },
          });
          const auth = { token, signal: AbortSignal.timeout(12_000) };
          const old = { ...counts };
          const start = performance.now();
          const result = grouped ? (await sdk.checkReads({ ...auth, names })).reads
            : await Promise.all(names.map((name, i) => sdk.request({ ...auth, id: i + 1, method: "tools/call",
              params: { name: "admetos_describe", arguments: { name } } })));
          const elapsed = performance.now() - start;
          const projected = result.map((row, i) => {
            if ("state" in row && row.state !== "listed") throw Error("Expected a complete read check");
            const value = "state" in row ? row : row.result?.structuredContent as Json;
            expect(value.name).toBe(names[i]);
            expect(value.effect).toBe("read");
            const data = ("details" in value ? value.details : value) as Json;
            expect(data.inputSchema).toBeDefined();
            return ["inputSchema", "outputSchema", "areas", "output", "returnsCredential", "requiredScopes", "principals", "personRoles"]
              .map(field => data[field]);
          });
          if (reference) expect(projected).toEqual(reference);
          reference = projected;
          const load = cache === "off" || !round;
          expect(counts.directory - old.directory).toBe(grouped ? 1 : 6);
          // Exact checks re-evaluate the live provider link even with
          // credential caching. The private service owns its schema TTL.
          expect(counts.exchanges - old.exchanges).toBe(load ? grouped ? 1 : 6 : freshLists);
          expect(counts.product - old.product).toBe(load ? 6 : freshLists);
          expect(policy.requests).toHaveLength(0);
          if (round >= 3) samples[kind].push(elapsed);
        }
        if (round >= 3) pairs.push(samples.separate.at(-1)! - samples.grouped.at(-1)!);
      }
    }
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_READ_CHECK_SAMPLE " + JSON.stringify({
      fixture, cache, unit: "ms", cohorts: 4, retainedPerCohort: 10, ...samples,
    }));
    for (const kind of ["separate", "grouped"] as const) {
      const values = samples[kind].sort((a, b) => a - b);
      console.log("MCP_READ_CHECK " + JSON.stringify({
        fixture, cache, kind, bodyBytes: wire[kind], samples: values.length, p50: values[19], p95: values[37],
        groupedFasterPairs: pairs.filter(t => t > 0).length,
      }));
    }
  }
}, 180_000);

if (process.env.MCP_DETAIL_BENCH === "1") it("compares one schema search to a search and parallel descriptions", async () => {
  const samples = { separate: [] as number[], included: [] as number[] };
  const sizes = { separate: 0, included: 0 };
  const encoder = new TextEncoder();
  // Two independent fixture workspaces. Each sends 115 calls, including
  // warm-ups. Keep the default 120-call per-principal limit active.
  for (let group = 0; group < 2; group++) {
    const { fresh, agent: token, counts, policy } = await world(true);
    const server = fresh();
    const sdk = createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "inspect", version: "1" },
      fetch: async (input, init) => server.fetch(new Request(input, init)) });
    let id = 0;
    for (let round = 0; round < 23; round++) {
      let reference: Record<string, unknown>[] | undefined;
      for (const kind of ((round + group) % 2 ? ["included", "separate"] : ["separate", "included"]) as (keyof typeof samples)[]) {
        const signal = AbortSignal.timeout(12_000);
        const call = async (name: string, args: Json) => {
          const seq = ++id;
          const result = await sdk.request({ token, signal, id: seq, method: "tools/call", params: { name, arguments: args } });
          if (!result.result || result.result.isError) throw Error(`${name} ${seq} returned ${result.status} without a usable result`);
          return result;
        };
        const before = { ...counts };
        const start = performance.now();
        const search = await call("admetos_search", { query: "file", app: "drive", limit: 3,
          ...(kind === "included" ? { includeSchemas: true } : {}) });
        const hits = (search.result?.structuredContent as { tools: { name: string; details?: Json; effect: string }[] }).tools;
        const extra = kind === "separate" ? await Promise.all(hits.map(t => call("admetos_describe", { name: t.name }))) : [];
        const elapsed = performance.now() - start;
        expect(hits).toHaveLength(3);
        const projected = hits.map(({ name, effect, details }, i) => {
          const d = details ?? extra[i]!.result!.structuredContent as Json;
          expect(d.inputSchema).toBeDefined();
          return { name, effect, inputSchema: d.inputSchema, outputSchema: d.outputSchema, areas: d.areas,
            output: d.output, returnsCredential: d.returnsCredential, scopes: d.requiredScopes, principals: d.principals,
            keyRequired: !!d.requiresIdempotencyKey };
        });
        if (reference) expect(projected).toEqual(reference);
        else reference = projected;
        if (round < 3) continue;
        samples[kind].push(elapsed);
        expect(counts.directory - before.directory).toBe(1 + extra.length);
        expect(counts.exchanges).toBe(before.exchanges);
        expect(counts.product).toBe(before.product);
        expect(policy.requests).toHaveLength(0);
        const size = [search, ...extra].reduce((n, r) => n + encoder.encode(JSON.stringify(r.result)).length, 0);
        sizes[kind] ||= size;
        expect(size).toBe(sizes[kind]);
      }
    }
  }
  for (const kind of ["separate", "included"] as const) {
    const values = samples[kind].sort((a, b) => a - b);
    console.log("MCP_DETAIL " + JSON.stringify({ kind, bytes: sizes[kind], samples: values.length, p50: values[19], p95: values[37] }));
  }
}, 120_000);

// Matched reads. Measure local scheduling separately from a controlled
// one-way wait at the host boundary. No service or network is contacted.
if (process.env.MCP_READ_BENCH === "1") it("compares sequential and concurrent reads of three live products", async () => {
  const reads = ["drive_list_files", "candor_evidence_list", "messaging_peek"].map(name => ({ name }));
  for (const delayMs of [0, 25]) {
    const samples: Record<1 | 3, number[]> = { 1: [], 3: [] };
    const pairs: number[] = [];
    for (let cohort = 0; cohort < 4; cohort++) {
      // 72 calls per principal including warmups, below the default limit.
      const { fresh, agent: token, counts, policy } = await world(true);
      const server = fresh();
      const client = createGatewayClient({
        url: MCP_ORIGIN + "/acme", client: { name: "read-benchmark", version: "1" },
        fetch: async (url, init) => {
          if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
          return server.fetch(new Request(url, init));
        },
      });
      for (let round = 0; round < 12; round++) {
        const order: Array<1 | 3> = (round + cohort) % 2 ? [3, 1] : [1, 3];
        const times = { 1: 0, 3: 0 };
        const outputs = [];
        for (const concurrency of order) {
          const before = { ...counts, policy: policy.requests.length };
          const signal = AbortSignal.timeout(15_000);
          const start = performance.now();
          const group = await client.readMany({ reads, token, signal, concurrency });
          const elapsed = performance.now() - start;
          expect(group.complete).toBe(true);
          outputs.push(group.outcomes.map(o => o.state === "success" ? [o.name, o.result.content, o.result.structuredContent] : o.state));
          if (round < 2) continue;
          expect([counts.directory - before.directory, counts.exchanges - before.exchanges,
            counts.product - before.product, policy.requests.length - before.policy]).toEqual([3, 3, 3, 3]);
          samples[concurrency].push(elapsed);
          times[concurrency] = elapsed;
        }
        expect(outputs[0]).toEqual(outputs[1]);
        if (round >= 2) pairs.push(times[1] - times[3]);
      }
    }
    const summary = (data: number[]) => {
      expect(data.length).toBe(40);
      data.sort((a, b) => a - b);
      return { n: data.length, p50Ms: data[19], p95Ms: data[37] };
    };
    console.log("MCP_READS", JSON.stringify({ delayMs, one: summary(samples[1]), three: summary(samples[3]),
      paired: summary(pairs), faster: pairs.filter(x => x > 0).length }));
  }
}, 150_000);
if (process.env.MCP_GUARDED_PROFILE === "1") it("profiles the serial issuer stages of a fresh guarded read", async () => {
  const name = "drive_list_files";
  for (const actor of ["key", "agent"] as const) {
    const w = await world(true, true);
    const sql = vi.spyOn(w.sqlite, "prepare");
    try {
      // Only statement counts are reported. Never retain values, query
      // text, request bodies or tokens in benchmark output.
      type Stage = "key" | "directory" | "list" | "call" | "whole";
      type Sample = { stage: Stage; elapsed: number; queries: number; bytes: number };
      const samples: Sample[] = [];
      const send: typeof fetch = async (input, init) => {
        const form = new URLSearchParams(String(init?.body ?? ""));
        const stage = new URL(String(input)).pathname === "/mcp/apps" ? "directory" :
          form.get("grant_type") === MCP_ACCESS_KEY_GRANT ? "key" : JSON.parse(form.get("admetos_mcp")!).purpose;
        const before = sql.mock.calls.length;
        const start = performance.now();
        const response = await w.accountsFetch(input, init);
        const body = await response.arrayBuffer();
        samples.push({ stage, elapsed: performance.now() - start, queries: sql.mock.calls.length - before, bytes: body.byteLength });
        return new Response(body, response);
      };
      const gateway = w.fresh(true, "off", send);
      const client = createGatewayClient({
        url: MCP_ORIGIN + "/acme", client: { name: "issuer-profile", version: "1" },
        fetch: async (input, init) => gateway.fetch(new Request(input, init)),
      });
      const auth = () => ({ token: w[actor], signal: AbortSignal.timeout(15_000) });
      const prepared = await client.prepareReads({ ...auth(), names: [name] });
      expect(prepared.complete).toBe(true);
      const expected = [...(actor === "key" ? ["key"] : []), "directory", "list", "call"];
      const measured: Sample[] = [];
      for (let trial = 0; trial < 48; trial++) {
        samples.length = 0;
        sql.mockClear();
        const start = performance.now();
        const result = await client.readPrepared({ ...auth(), prepared, reads: [{ name }] });
        const elapsed = performance.now() - start;
        expect(result.complete).toBe(true);
        expect(samples.map(s => s.stage)).toEqual(expected);
        if (trial >= 8) measured.push(...samples, {
          stage: "whole", elapsed, queries: sql.mock.calls.length, bytes: samples.reduce((n, row) => n + row.bytes, 0),
        });
      }
      for (const stage of [...expected, "whole"]) {
        const data = measured.filter(row => row.stage === stage);
        const times = data.map(row => row.elapsed).sort((a, b) => a - b);
        expect(times).toHaveLength(40);
        console.log("MCP_GUARDED_PROFILE " + JSON.stringify({ actor, stage, n: times.length, p50: times[19],
          p95: times[37], queries: [...new Set(data.map(row => row.queries))],
          meanBytes: data.reduce((n, row) => n + row.bytes, 0) / times.length }));
      }
    } finally { sql.mockRestore(); w.sqlite.close(); }
  }
}, 90_000);
it("admits a guarded read group across private signed products and stops every member on lost visibility", async () => {
  const w = await world(false, true);
  try {
    const gateways = [w.gateway, w.fresh()];
    let host = 0;
    const client = createGatewayClient({
      url: MCP_ORIGIN + "/acme", client: { name: "group-host", version: "1" },
      fetch: async (url, init) => gateways[host++ % 2]!.fetch(new Request(url, init)),
    });
    const auth = (token: string) => ({ token, signal: AbortSignal.timeout(15_000) });
    const names = ["cards_list_cards", "drive_list_files", "connections_linear_list_linear_issues"];
    const prepared = await client.prepareReads({ ...auth(w.agent), names });
    const reads = names.map(name => ({ name }));
    const run = () => client.readGroup({ ...auth(w.agent), prepared, reads });
    const reset = () => Object.assign(w.counts, { directory: 0, exchanges: 0, product: 0 });
    expect(prepared.complete).toBe(true);
    reset();
    const group = await run();
    expect(group).toMatchObject({ readGroup: 1, status: "returned", complete: true,
      outcomes: names.map(name => ({ name, receipt: expect.any(String), state: "success" })) });
    expect(host).toBe(2);
    expect(w.counts).toEqual({ directory: 1, exchanges: 4, product: 6 });
    expect(w.policy.requests).toHaveLength(3);
    const dispatched = w.seen.filter(t => t.method === "tools/call");
    expect(dispatched).toHaveLength(3);
    for (const row of dispatched) {
      expect(row.org).toBe(w.acme.id);
      expect(row.audience).toBe(appAudience(row.app));
      expect(row.permit).toMatchObject({ purpose: "call", effect: "read" });
      expect(row.ttl).toBeLessThanOrEqual(60);
    }
    expect(w.listings).toHaveLength(6);
    expect(JSON.stringify(group)).not.toContain("ifReadMatches");

    // The next group returns to the warm first gateway. A cached
    // inspection cannot restore a provider which just lost its grant.
    expect((await w.grant("DELETE")).status).toBe(200);
    reset();
    expect(await run()).toMatchObject({ complete: false, status: "refused", reason: "confirmation" });
    expect(host).toBe(3);
    expect(w.policy.requests).toHaveLength(3);
    expect(w.seen.filter(t => t.method === "tools/call")).toHaveLength(3);

    const local = [{ name: "drive_search_files", arguments: { query: "private-query" } }, { name: "drive_list_files" }];
    const checked = await client.prepareReads({ ...auth(w.key), names: local.map(row => row.name) });
    expect(checked.complete).toBe(true);
    reset();
    const result = await client.readGroup({ ...auth(w.key), reads: local, prepared: checked });
    expect(result).toMatchObject({ complete: true, status: "returned", outcomes: [
      { state: "success", name: "drive_search_files", untrustedOutput: { app: "drive", tool: "search_files" } },
      { state: "success", name: "drive_list_files" },
    ] });
    expect(w.counts).toEqual({ directory: 1, exchanges: 4, product: 3 });
    expect(w.listings.at(-1)?.selected).toEqual(["list_files", "search_files"]);
    expect(w.policy.requests).toHaveLength(5);
    expect(await client.readGroup({ ...auth(w.agent), reads: local, prepared: checked })).toMatchObject({
      status: "refused", complete: false, reason: "confirmation",
    });
    expect(w.policy.requests).toHaveLength(5);
    expect(w.seen.filter(t => t.method === "tools/call")).toHaveLength(5);
    expect(w.deliveries).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);
