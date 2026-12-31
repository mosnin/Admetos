import { MCP_ACCESS_KEY_CLIENT, MCP_READ_LIST_APPS, RECEIPT_ID_HEADER, isMcpPilotRead, mcpListCatalog } from "@admetos/contracts";
import { syntheticCatalogs, type Dimensions } from "./mcp-catalog-capacity.js";
import type { ReadNetworkIdentity } from "./mcp-read-network.js";
import type { AdapterExample } from "./mcp-adapter-fixture.js";
import { composeMcpServiceDeployment, stageMcpProduct, verifyMcpServiceDeployment, type McpServiceReview } from "@admetos/conformance";
import { productRoutes } from "@admetos/mcp/src/routes.js";
import { DEFAULT_GATEWAY_LIMITS } from "@admetos/mcp/src/limits.js";
import { memoryApprovals } from "@admetos/mcp/src/govern.js";
import { memoryWaitpoints } from "@admetos/mcp/src/waitpoint.js";
import { memoryOperations } from "@admetos/mcp/src/operations.js";
import { expect } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { McpDefinitionPolicy, mcpDeploymentRoutes, MCP_REVIEWED_ROUTES, MCP_AUDIENCE, MCP_ORIGIN, MCP_STATELESS_VERSION, McpPermit, mcpDigest, mcpDefinitionDigest, mcpScopesMatch, type ToolPolicyDeclaration } from "@admetos/contracts";
import { mintAgentReadToken, mintAgentToken } from "@admetos/sdk/auth";
import { ISSUER, manifest, org, person, register, setup } from "@admetos/accounts/test/helpers.js";
import { gatewayRequest } from "@admetos/accounts/src/mcp-gateway-binding.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import type { MetadataCache } from "@admetos/mcp/src/catalog.js";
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
import { connectedCatalog } from "./mcp-connected-fixture.js";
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

type Additional = (identity: ReadNetworkIdentity) => Promise<AdapterExample[]>;
export type InvocationFixture = { compact?: boolean; admin?: boolean; direct: string[]; expected?: { app: string; tool: string } };
type Mode = "standard" | "approvals" | InvocationFixture;
export async function world(benchmark = false, privateSubjects = false, mode: Mode = "standard", additional?: Additional | Dimensions) {
  const env = await setup({ keyRecheck: "compare", publicRecheck: "compare" });
  try { return await start(env, benchmark, privateSubjects, mode, additional); }
  catch (error) { env.sqlite.close(); throw error; }
}

async function start(env: Awaited<ReturnType<typeof setup>>, benchmark: boolean, privateSubjects: boolean, mode: Mode,
  additional?: Additional | Dimensions) {
  const counts = { directory: 0, exchanges: 0, product: 0 };
  const acme = await org(env, "acme");
  const jwks = createLocalJWKSet(await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
  const mcpIssuer = { issuer: ISSUER, jwks };
  const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const controlScopes = ["openid", "org:read", "agents:read", "agents:act"];
  let control = manifest({ id: "govern", firstParty: true, scopes: controlScopes });
  const extra: [unknown, { request(req: Request): Promise<Response> }][] = [];
  let registry = McpDefinitionPolicy.parse(definitions);
  let combinedReadLists: string[] = [];
  // Only generated counts can select the capacity fixture. The independent
  // product path below still requires one fixed read per service.
  const capacity = Array.isArray(additional) ? syntheticCatalogs(additional, {
    ...mcpIssuer, org: acme.id, agent: AGENT.id,
  }) : undefined;
  if (capacity) {
    for (const { catalog, handler } of capacity.products) {
      const { appId: id, auth, mcp } = catalog;
      const product = {
        ...manifest({ id, firstParty: true, scopes: auth.scopes, agentScopes: auth.agents?.scopes }) as object,
        name: "P-" + id.slice(-3), mcp,
      };
      extra.push([product, { request: req => handler.fetch(req) }]);
      registry.products.push({
        app: id, url: mcp.url, transport: "service",
        tools: await Promise.all(catalog.tools.map(async t => ({ name: t.declaration.name, digest: await mcpDefinitionDigest(t.wire) }))),
      });
    }
    registry = McpDefinitionPolicy.parse(registry);
  }
  if (typeof additional === "function") {
    const member = acme.member.id;
    const version = env.sqlite.prepare(
      'select version from "membershipVersion" where "organizationId"=? and "userId"=?',
    ).get(acme.id, member) as { version: number } | undefined;
    const instances = await additional(Object.freeze({
      issuer: ISSUER, orgId: acme.id, kind: "person" as const, subject: member,
      clientId: MCP_ACCESS_KEY_CLIENT, membershipVersion: version?.version ?? null, jwks,
    }));
    const reviews: McpServiceReview[] = [];
    const services = [];
    const occupied = [...registry.products.map(({ app, url }) => ({ app, url }))];
    for (const instance of instances) {
      const { catalog } = instance;
      const { appId: id, auth: { scopes }, mcp } = catalog;
      if (occupied.some(row => row.app === id || row.url === mcp.url)) {
        throw Error("A workspace rehearsal cannot replace an existing service");
      }
      const [read] = mcp.tools;
      if (id === "mcp" || catalog.tools.length !== 1 || mcp.tools.length !== 1 || !read || !isMcpPilotRead(read) ||
          read.output !== "untrusted" || read.readTicket !== "fixed-single-use" ||
          read.access?.principals.length !== 1 || read.access.principals[0] !== "person") {
        throw Error("Expected one guarded, untrusted person read per private service");
      }
      // Keep the existing Govern issuer registration. A user-facing read
      // has no authority to select the policy service or add agent scopes.
      if (id === "govern" && scopes.some(s => !controlScopes.includes(s))) throw Error("Unexpected Govern scope");
      const config = id === "govern" ? control : manifest({ id, firstParty: true, scopes });
      const product = { ...config as object, mcp };
      occupied.push({ app: id, url: mcp.url });
      const listing = catalog.tools.map(t => t.wire);
      const proposal = await stageMcpProduct(product, { transport: "service", registry, listing });
      if (!proposal.ok) throw Error(proposal.problems.join(", "));
      services.push({ app: id, firstParty: true, proposalId: proposal.report.proposalId });
      reviews.push({ manifest: product, listing });
      if (id === "govern") control = product;
      extra.push([product, { request: req => instance.fetch(req) }]);
    }
    // Derive synthetic review pins locally for this rehearsal only. Real
    // deployments need separate operator records and a conditional write.
    const format = services.length <= MCP_READ_LIST_APPS ? "admetos.mcp-service-pins/v1" : "admetos.mcp-service-pins/v2";
    const pins = { format, services, baseDigest: await mcpDigest(registry) };
    const combined = await composeMcpServiceDeployment(pins, { registry, reviews });
    if (!combined.ok) throw Error(combined.problems.join(", "));
    const { candidate, report } = combined;
    const check = await verifyMcpServiceDeployment(pins, {
      registry, reviews: [...reviews].reverse(), candidate, expect: report.proposalId,
    });
    if (!check.ok) throw Error("Could not reproduce the combined service review");
    registry = candidate;
    combinedReadLists = "readList" in report ? [report.readList] : report.readLists;
  }
  const govern = await register(env, control);
  const install = (appId: string) => installFirstPartyApp(env.auth, env.config, { org: "acme", appId }, { headers: env.operator });
  await install("govern");
  const finance = billing({ mcpIssuer });
  const collab = collabHarness(mcpIssuer);
  const exercise = typeof mode === "object" ? mode : undefined;
  const admin = exercise?.admin ? await person(env, "administrator@acme.example") : undefined;
  if (admin) await env.auth.api.addMember({ body: { userId: admin.id, organizationId: acme.id, role: "admin" } });
  const directoryLinks = exercise && await connectedCatalog(mcpIssuer, acme.id, acme.owner.id, AGENT.id, exercise);
  const links = directoryLinks ?? connections({ mcpIssuer });
  const vault = await cards({ mcpIssuer });
  const database = driveDb();
  const deliveries: Json[] = [];
  const listings: { app: string; names: string[]; selected: string[]; scopes: string[]; bytes: number }[] = [];
  const evidence = await candor({ mcpIssuer });
  const messages = messaging({ mcpIssuer });
  const paid = research({ verify: researchVerifier(mcpIssuer), fundedOrg: mode === "approvals" ? acme.id : undefined });
  const products: [unknown, { request(req: Request): Response | Promise<Response> }][] = [
    [billingManifest, finance.app],
    [collab.service.manifest, collab.app],
    [driveManifest, (await drive(database, mcpIssuer)).app],
    [cardsManifest, vault.app],
    [candorManifest, evidence.app],
    [researchManifest, paid.app],
    [connectionsManifest("https://connections.admetos.org"), links.app],
    [messagingManifest("https://messaging.admetos.org"), messages.app],
    ...extra,
  ];
  const handlers = new Map<string, (req: Request) => Promise<Response>>();
  const seen: { app: string; audience: unknown; org: unknown; method: string; receipt?: string | null; permit: McpPermit; scope: string; ttl: number }[] = [];
  for (const [definition, app] of products) {
    const { id, mcp } = definition as { id: string; mcp: { url: string; tools: ToolPolicyDeclaration[] } };
    const declared = new Map(mcp.tools.map(t => [t.name, t]));
    if (id !== "govern") {
      await register(env, definition);
      await install(id);
    }
    handlers.set(mcp.url, async (req) => {
      counts.product++;
      // Exclude test-only decoding and deep assertions from the timing loop.
      if (benchmark) return app.request(req);
      const claims = decodeJwt(req.headers.get("authorization")!.slice(7));
      const { method } = await req.clone().json() as { method: string };
      seen.push({ app: id, audience: claims.aud, org: (claims.org as Json).id, method,
        ...((additional || exercise) && { receipt: req.headers.get(RECEIPT_ID_HEADER) }), permit: McpPermit.parse(claims.admetos_mcp), scope: String(claims.scope), ttl: claims.exp! - claims.iat! });
      if (exercise && method !== "tools/list") {
        const call = seen.at(-1)!.permit;
        if (method !== "tools/call" || call.purpose !== "call" || call.effect !== "read" ||
            exercise.expected?.app !== id || exercise.expected.tool !== call.tool || req.headers.get("mcp-name") !== call.tool) {
          throw Error("Unplanned service call");
        }
        exercise.expected = undefined;
      }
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
        const selected = await mcpListCatalog(id, mcp.tools).open(claims.admetos_mcp_selection);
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
  const link = directoryLinks?.linear ?? await links.connected("linear", "org", user);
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
  const routes = mcpDeploymentRoutes(registry).filter(r => "binding" in r);
  expect(routes).toHaveLength(products.length);
  const service = Object.fromEntries(routes.map(r => [r.binding, { fetch: handlers.get(r.url) }]));
  const noAction = async (): Promise<never> => { throw Error("Discovery cannot run a domain action"); };
  const notes = notesCatalog("notes", "https://notes.example.com/mcp", { get: noAction, rename: noAction });
  const review = {
    app: notes.appId, url: notes.mcp.url, transport: "public",
    tools: await Promise.all(notes.tools.map(async t => ({ name: t.declaration.name, digest: await mcpDefinitionDigest(t.wire) }))),
  };
  const routing = productRoutes(MCP_REVIEWED_ROUTES, service, additional ? registry : {
    ...definitions, products: [...definitions.products.filter(p => p.transport === "service"), review],
  });
  const policy = memoryPolicy(exercise && {
    // A result is only allowed in the positive, single-read step.
    rule: ({ action }) => exercise.expected?.app === action.app && exercise.expected.tool === action.tool && action.effect === "read"
      ? undefined : { decision: "deny", reasons: [{ code: "policy.denied" }] },
  });
  const approvals = memoryApprovals(), waitpoints = memoryWaitpoints();
  const directory = (batchDiscovery = true, send = accountsFetch, resolve = false, grouped = false,
    directoryEncoding: "json" | "compact" = exercise?.compact ? "compact" : "json") => httpAccounts({
    directoryEncoding,
    groupService: grouped ? routing.readService : undefined,
    readService: resolve ? routing.readService : undefined,
    batchDiscovery, privateSubjects, issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!,
    fetch: send, requireAccessVersion: true, checkListing: routing.checkListing,
  });
  const fresh = (batchDiscovery = true, metadataCache: MetadataCache = "credential", send = accountsFetch, resolve = false, proofs?: ProofStore,
      grouped = false, ticketTools?: "standard" | "guarded", directoryEncoding?: "json" | "compact") => createGateway({
    proofs, ticketTools,
    // Only this local fixture traverses the entire menu in a single window.
    ...(exercise && { limits: { ...DEFAULT_GATEWAY_LIMITS, defaults: {
      ...DEFAULT_GATEWAY_LIMITS.defaults, call: { principal: 800, org: 2400 },
    } } }),
    origin: MCP_ORIGIN, issuer: ISSUER, verify: gatewayTokenVerifier(mcpIssuer),
    metadataCache, accounts: directory(batchDiscovery, send, resolve, grouped, directoryEncoding),
    fetch: async () => { throw new Error("unexpected network access"); },
    routes: routing,
    resolve: async (name) => { if (additional || name !== "notes.example.com") throw new Error("unexpected public DNS"); return ["93.184.216.34"]; },
    connect: async (url, init) => {
      const serve = handlers.get(url.href);
      if (!serve) throw new Error("unknown destination");
      return serve(new Request(url, init));
    },
    ...(mode === "approvals" ? { approvals, waitpoints } : {}),
    enterprise: true, policy, operations: memoryOperations(), log: () => undefined,
  });
  const gateway = fresh();
  const mintRead = async (readList: string, readInputs?: string, ttlSeconds?: number, oncePerTool?: true, issueTogether?: true) =>
    (await mintAgentReadToken({ issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!,
      orgId: acme.id, agent: AGENT, jwks, readList, readInputs, ttlSeconds, oncePerTool, issueTogether,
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
    const msg = await res.json() as { result: { tools?: { name: string }[]; isError?: boolean; _meta?: Json; structuredContent?: Json; content?: unknown[] }; error?: unknown };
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
  const close = () => {
    for (const store of [finance, collab, links, database, vault, evidence, paid, messages]) store.raw.close();
    env.sqlite.close();
  };
  return { close, capacity, admin, vault, links, combinedReadLists, mintRead, approvals, waitpoints, evidence, paid, gateway, fresh, rpc, directory, accountsFetch, publicIssuer, counts, sqlite: env.sqlite, acme, finance, collab, seen, listings, deliveries, database, agent, key: key!, submit, grant, list, call, policy, onboard, status };
}
