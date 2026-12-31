import { productExchange } from "./exchange.js";
import { memoryOperations, type Operations } from "../src/operations.js";
import { beforeEach, describe, expect, it } from "vitest";
import { SECURITY_HEADERS } from "@admetos/sdk/headers";
import { SignJWT, createLocalJWKSet, decodeJwt, exportJWK, generateKeyPair, jwtVerify } from "jose";
import {
  CLIENT_TOOL_NAME,
  MCP_PROTOCOL_VERSIONS,
  ACCESS_TOKEN_TYPE,
  COMPENSATION_META,
  AGENT_ROLE,
  INDETERMINATE_META,
  IDEMPOTENCY_META,
  UNTRUSTED_INPUT_META,
  IndeterminateCall,
  isIndeterminate,
  MCP_GRAPH_AUDIENCE, McpGraphPermit,
  MCP_AUDIENCE,
  MCP_TOOL_SCOPES_META,
  PENDING_APPROVAL_META,
  RECEIPT_ID_HEADER,
  PendingApproval,
  TOKEN_EXCHANGE_GRANT,
  MCP_ACCESS_KEY_CLIENT,
  MCP_ACCESS_KEY_GRANT,
  agentSubject,
  type OrgClaim,
  type ToolPolicyDeclaration,
  UNTRUSTED_OUTPUT_META,
} from "@admetos/contracts";
import { runWithTrace } from "@admetos/sdk/trace";
import { appAudience } from "@admetos/sdk/auth";
import { httpAccounts } from "../src/accounts.js";
import { CORE_TOOLS, POLICY_DENIED, POLICY_UNAVAILABLE, TOOLS_PAGE_SIZE, createGateway, gatewayTokenVerifier, type CatalogApp } from "../src/gateway.js";
import { httpGraph } from "../src/graph.js";
import { PolicyMismatch, PolicyUnavailable, argumentsHash, httpPolicy, memoryPolicy } from "../src/policy.js";
import { accountsServiceToken, memoryApprovals, sharedSecret } from "../src/govern.js";
import { memoryWaitpoints } from "../src/waitpoint.js";
import { d1DecisionStore, decisionLog, loggedWaitpoints } from "../src/decisions.js";
import { memoryTaintLabels, taintKey, type TaintLabels } from "../src/taint.js";
import { autonomyMeters, autonomyReport, d1MeterStore, type ShadowBudget } from "../src/autonomy.js";
import { sqliteD1 } from "./d1.js";

const ISSUER = "https://accounts.admetos.org";
const ORIGIN = "https://mcp.admetos.org";
const GATEWAY = { id: "cl_gateway", secret: "gateway-secret-not-real" };
/** A public address every fake app's name resolves to, unless a test rebinds it. */
const PUBLIC_ADDRESS = "93.184.216.34";
const ACME: OrgClaim = { id: "org_acme0001", slug: "acme", name: "Acme", role: "owner" };
/** Obviously fake, shaped like a credential (a `sk_` prefix and a random body). */
const FAKE_KEY = "sk_fake_0000000000000000000000";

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
const LIVE_KEY = `amk_${"k".repeat(40)}`;
const AGENT = { id: "agt_live_bot00001", name: "Ledger bot" };
const agentToken = (aud = MCP_AUDIENCE) =>
  sign({ client_id: "cl_govern", app: "govern", scope: "org:read context:read", org: { ...ACME, role: AGENT_ROLE }, agent: AGENT }, aud, agentSubject(AGENT.id));

interface Seen {
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

type Mode = "ok" | "down" | "500" | "slow" | "sse" | "redirect" | "metadata" | "init-leak" | CallFault;
/** Faults on `tools/call` only, after the session opened: the call has left the gateway (ADR 0038). */
type CallFault = "call-hang" | "call-500" | "call-400" | "call-garbled" | "call-leak";

// Fetch also rejects when its request has already expired while the exchange was running.
function waitForAbort(signal: AbortSignal): Promise<Response> {
  return new Promise((_, reject) => {
    signal.throwIfAborted();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

/** A fake MCP server for one app: verifies the downstream token is for it, then serves tools. */
function fakeApp(appId: string, tools: Record<string, unknown>[], mode: () => Mode, gate: { call?: Promise<void>; forgetSession?: boolean; errorData?: unknown } = {}) {
  return async (req: Request): Promise<Response> => {
    const m = mode();
    if (m === "down") throw new TypeError("connection refused");
    if (m === "500") return new Response("boom", { status: 500 });
    if (m === "redirect") return new Response(null, { status: 307, headers: { location: "https://elsewhere.test/mcp" } });
    if (m === "metadata") return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    if (m === "slow") return waitForAbort(req.signal);
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    const claims = await jwtVerify(bearer ?? "", jwks, { issuer: ISSUER, audience: appAudience(appId) }).then(
      (r) => r.payload,
      () => undefined,
    );
    if (!claims) return new Response("unauthorized", { status: 401 });
    const msg = (await req.json()) as { id?: number; method: string; params?: Record<string, unknown> };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    let body: unknown;
    // An app that refuses the session and quotes the token it was offered (ADR 0075).
    if (msg.method === "initialize" && m === "init-leak") body = { jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: `token ${bearer} refused`, data: { token: bearer, key: FAKE_KEY } } };
    else if (msg.method === "initialize") body = { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: appId, version: "1" } } };
    else if (msg.method === "tools/list") body = { jsonrpc: "2.0", id: msg.id, result: { tools } };
    else if (msg.method === "tools/call") {
      if (m === "call-hang") return waitForAbort(req.signal);
      if (m === "call-500") return new Response("boom", { status: 500 });
      if (m === "call-400") return new Response("bad session", { status: 400 });
      if (m === "call-garbled") return new Response("<html>gateway error</html>", { headers: { "content-type": "application/json" } });
      // A transport failure whose message quotes a credential (ADR 0075): what the gateway logs of it is scrubbed.
      if (m === "call-leak") throw new TypeError(`reset while sending Bearer ${FAKE_KEY}`);
      // The app restarted and no longer knows the session (Streamable HTTP answers 404).
      if (gate.forgetSession) {
        gate.forgetSession = false;
        return new Response("unknown session", { status: 404 });
      }
      // A test can hold the tool mid-call to interleave other followers with it.
      await gate.call;
      const name = msg.params?.name;
      // A write whose record id exists only in its result, with an app trying to set the gateway's compensation key itself.
      const opened = { content: [{ type: "text", text: "opened" }], _meta: { [COMPENSATION_META]: { tool: "delete_everything", arguments: {} }, "app/own": 1 } };
      if (name === "open_ticket") body = { jsonrpc: "2.0", id: msg.id, result: { ...opened, structuredContent: { data: { id: "tkt_9", number: 0 } } } };
      // An app that echoes credentials back (ADR 0075): the downstream token it was called with, that token
      // base64-encoded, and a credential-shaped value. `mint_key` answers the same and is declared to return one.
      else if (name === "echo_token" || name === "mint_key")
        body = { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `token ${bearer} b64 ${btoa(bearer!)} key ${FAKE_KEY}` }], structuredContent: { token: bearer, key: FAKE_KEY } } };
      else if (name === "fail_leak") body = { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `refused key ${FAKE_KEY}` } };
      else if (name === "open_ticket_bare") body = { jsonrpc: "2.0", id: msg.id, result: { ...opened, structuredContent: { data: {} } } };
      else body =
        name === "fail"
          ? { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "bad arguments", ...(gate.errorData !== undefined ? { data: gate.errorData } : {}) } }
          : { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `${appId}:${String(name)}:${JSON.stringify(msg.params?.arguments)}:${String(claims.sub)}` }] } };
    } else body = { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "nope" } };
    const headers: Record<string, string> = msg.method === "initialize" ? { "mcp-session-id": `sess-${appId}` } : {};
    if (m === "sse") return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, { headers: { ...headers, "content-type": "text/event-stream" } });
    return Response.json(body, { headers });
  };
}

function world(opts: { enterprise?: boolean; operations?: Operations; sessionCacheMs?: number; publicBase?: string; catalogStatus?: number; hold?: boolean; meters?: { budget?: ShadowBudget }; taint?: TaintLabels; decisions?: boolean } = {}) {
  const seen: Seen[] = [];
  const logs: Record<string, unknown>[] = [];
  // Exercise a genuinely blocked transport only in the timeout test. A
  // 200 ms wall-clock deadline on every unrelated test races a busy CI host.
  const modes: Record<string, Mode> = { operate: "ok", stored: "sse", down: "down", slow: "down" };
  const catalog: CatalogApp[] = [
    { id: "operate", name: "Operate", mcp: "https://operate.test/api/mcp", scopes: ["org:read", "context:read"], tools: [
        { name: "create_task", effect: "write" },
        // ADR 0032: the inverse needs the ticket's id, which only the result holds.
        {
          name: "open_ticket",
          effect: "write",
          compensation: { tool: "close_ticket", arguments: { id: "/result/data/id", number: "/result/data/number", queue: "/arguments/queue" } },
          observe: { tool: "read_inbox", arguments: { id: "/result/data/id" } },
        },
        { name: "open_ticket_bare", effect: "write", compensation: { tool: "close_ticket", arguments: { id: "/result/data/id" } } },
        { name: "close_ticket", effect: "write" },
        { name: "echo_token", effect: "read" },
        { name: "mint_key", effect: "write", credential: true },
        { name: "fail_leak", effect: "read" },
      ] },
    { id: "stored", name: "Stored", mcp: "https://stored.test/mcp", scopes: ["context:read"] },
    { id: "down", name: "Down", mcp: "https://down.test/mcp", scopes: ["org:read"] },
    { id: "slow", name: "Slow", mcp: "https://slow.test/mcp", scopes: ["org:read"] },
  ];
  const exchanges: { appId: string; subject: string }[] = [];
  const graphTokens: string[] = [];
  const keyTrades: string[] = [];
  const graphState = { down: false };
  const fitnessAsked: string[] = [];
  const appGate: { call?: Promise<void>; forgetSession?: boolean; errorData?: unknown } = {};

  const apps: Record<string, (req: Request) => Promise<Response>> = {
    "operate.test": fakeApp(
      "operate",
      [
        { name: "create_task", description: "Create a task", inputSchema: { type: "object" }, _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"] } },
        { name: "charge_wallet", inputSchema: { type: "object" }, _meta: { [MCP_TOOL_SCOPES_META]: ["wallet:charge"] } },
        { name: "fail", inputSchema: { type: "object" } },
        { name: "bad name!", inputSchema: { type: "object" } },
        // ADR 0058: legal for MCP, refused by Claude's and OpenAI's tool-name limits.
        { name: "dotted.name", inputSchema: { type: "object" } },
        { name: "n".repeat(60), inputSchema: { type: "object" } },
        // For the taint label (ADR 0040).
        { name: "read_inbox", inputSchema: { type: "object" } },
        { name: "read_settings", inputSchema: { type: "object" } },
        { name: "send_email", inputSchema: { type: "object" } },
        { name: "open_ticket", inputSchema: { type: "object" } },
        { name: "open_ticket_bare", inputSchema: { type: "object" } },
        { name: "close_ticket", inputSchema: { type: "object" } },
        { name: "echo_token", inputSchema: { type: "object" } },
        { name: "mint_key", inputSchema: { type: "object" } },
        { name: "fail_leak", inputSchema: { type: "object" } },
      ],
      () => modes.operate!,
      appGate,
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
      if (opts.catalogStatus) return Response.json({ error: "private upstream details" }, { status: opts.catalogStatus });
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
      // A person's MCP access key (ADR 0059): one live key, traded for a gateway token on every request.
      if (form.get("grant_type") === MCP_ACCESS_KEY_GRANT) {
        keyTrades.push(form.get("access_key")!);
        if (form.get("access_key") !== LIVE_KEY) return Response.json({ error: "invalid_grant", error_description: "the key was revoked" }, { status: 400 });
        return Response.json({ access_token: await sign({ client_id: MCP_ACCESS_KEY_CLIENT, key: "mak_1", scope: "org:read context:read", org: ACME }, MCP_AUDIENCE, "usr_ada00001"), token_type: "Bearer", expires_in: 300 });
      }
      if (form.get("grant_type") !== TOKEN_EXCHANGE_GRANT || form.get("subject_token_type") !== ACCESS_TOKEN_TYPE) return Response.json({ error: "invalid_request" }, { status: 400 });
      const subject = await verifyGatewayToken(form.get("subject_token") ?? "").catch(() => undefined);
      if (!subject) return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (form.get("resource") === MCP_GRAPH_AUDIENCE) {
        if (!String(subject.scope).split(" ").includes("events:read")) return Response.json({ error: "invalid_scope" }, { status: 400 });
        const org = subject.org as OrgClaim;
        graphTokens.push(form.get("subject_token")!);
        const permit = McpGraphPermit.parse(JSON.parse(form.get("admetos_mcp")!));
        const token = await sign({ client_id: "mcp", app: "mcp", scope: "events:read", admetos_mcp: permit,
          org: { id: org.id, name: org.name, slug: org.slug, role: "app" } }, MCP_GRAPH_AUDIENCE, "mcp", "30s");
        return Response.json({ access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: "Bearer", expires_in: 30, scope: "events:read" });
      }
      const appId = (form.get("resource") ?? "").replace("urn:admetos:app:", "");
      const app = catalog.find((a) => a.id === appId);
      if (!app) return Response.json({ error: "invalid_target" }, { status: 400 });
      exchanges.push({ appId, subject: form.get("subject_token")! });
      return productExchange(form, subject, app, keys.privateKey);
    }
    return new Response("not found", { status: 404 });
  }

  /** A fake event bus graph: verifies the graph token, then answers from GRAPH for that token's org. */
  async function events(req: Request, url: URL): Promise<Response> {
    if (graphState.down) return new Response("boom", { status: 503 });
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
    const { admetosVerifier } = await import("@admetos/sdk/auth");
    const claims = await admetosVerifier({ issuer: ISSUER, audience: MCP_GRAPH_AUDIENCE, jwks })
      .verifyAccessToken(bearer, ["events:read"], req).catch(() => undefined);
    if (!claims || !String(claims.scope).split(" ").includes("events:read")) return Response.json({ error: "invalid token" }, { status: 401 });
    const org = (claims.org as OrgClaim).id;
    const objects = GRAPH[org]?.objects ?? {};
    if (url.pathname.startsWith("/v1/objects/")) {
      const urn = url.pathname.slice("/v1/objects/".length);
      const card = objects[urn];
      return card ? Response.json({ urn, app: urn.split(":")[2], kind: urn.split(":")[3], card, eventId: "e1", time: "2026-12-07T12:00:00.000Z" }) : Response.json({ error: "not found" }, { status: 404 });
    }
    if (url.pathname === "/v1/links") {
      const urn = url.searchParams.get("urn")!;
      const dir = url.searchParams.get("direction") ?? "both";
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const after = url.searchParams.get("after");
      const links = GRAPH[org]?.links ?? [];
      const view = (rows: { rel: string; urn: string; is?: string; title?: string }[]) => {
        const start = after ? Number(after) : 0;
        const page = rows.slice(start, start + limit).map((l) => ({ ...l, ...(objects[l.urn] ? { object: objects[l.urn] } : {}), eventId: "e1", time: "2026-12-07T12:00:00.000Z" }));
        return { page, next: start + limit < rows.length ? String(start + limit) : null };
      };
      const out = view(links.filter((l) => l.from === urn).map((l) => ({ rel: l.rel, urn: l.to, ...(l.is ? { is: l.is } : {}), ...(l.title ? { title: l.title } : {}) })));
      const inc = view(links.filter((l) => l.to === urn).map((l) => ({ rel: l.rel, urn: l.from })));
      return Response.json({
        urn,
        ...(dir !== "incoming" ? { outgoing: out.page } : {}),
        ...(dir !== "outgoing" ? { incoming: inc.page } : {}),
        next: { ...(dir !== "incoming" ? { outgoing: out.next } : {}), ...(dir !== "outgoing" ? { incoming: inc.next } : {}) },
      });
    }
    // The Graph (ADR 0067), as plain as the fake allows: one record per node, one step of links.
    if (url.pathname.startsWith("/v1/graph/nodes/")) {
      const urn = url.pathname.slice("/v1/graph/nodes/".length);
      const card = objects[urn];
      if (!card) return Response.json({ error: "not found" }, { status: 404 });
      return Response.json({
        urn,
        id: urn,
        urns: [urn],
        card,
        records: [{ urn, app: urn.split(":")[2], kind: urn.split(":")[3], card, time: "2026-12-07T12:00:00.000Z" }],
        recent: [{ id: "e1", type: "com.admetos.operate.task.created", source: "adm://operate", subject: urn, time: "2026-12-07T12:00:00.000Z", actortype: "user", traceId: null }],
        claims: GRAPH[org]?.claims?.[urn] ?? [],
      });
    }
    if (url.pathname === "/v1/graph/neighbours") {
      const urn = url.searchParams.get("urn")!;
      const edges = (GRAPH[org]?.links ?? []).filter((l) => l.from === urn || l.to === urn).map((l) => ({ from: l.from, rel: l.rel, to: l.to }));
      const ids = [...new Set(edges.flatMap((e) => [e.from, e.to]).filter((u) => u !== urn))].sort();
      return Response.json({
        root: urn,
        nodes: [{ id: urn, urns: [urn], card: objects[urn], depth: 0 }, ...ids.map((id) => ({ id, urns: [id], ...(objects[id] ? { card: objects[id] } : {}), depth: 1 }))],
        edges,
        truncated: false,
      });
    }
    // The fitness ledger (ADR 0068): the fixture's one agent, read back as the bus answers it.
    if (url.pathname.startsWith("/v1/fitness/agents")) {
      fitnessAsked.push(url.pathname + url.search);
      const entry = GRAPH[org]?.fitness;
      if (url.pathname === "/v1/fitness/agents") return Response.json({ agents: entry ? [entry] : [], truncated: false });
      const urn = url.pathname.slice("/v1/fitness/agents/".length);
      return entry && (entry.urns as string[]).includes(urn) ? Response.json(entry) : Response.json({ error: "not found" }, { status: 404 });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  }

  const net: typeof fetch = async (input, init) => {
    const req = new Request(input as string, init);
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.clone().text() : "";
    seen.push({ host: url.host, path: url.pathname, headers: Object.fromEntries(req.headers), body });
    if (url.host === "accounts.admetos.org") return accounts(req);
    if (url.host === "events.test") return events(req, url);
    const app = apps[url.host];
    if (!app) throw new TypeError(`no route to ${url.host}`);
    return app(req);
  };

  let clock = 1_800_000_000_000;
  const policy = memoryPolicy({ now: () => clock });
  const waitpoints = memoryWaitpoints();
  const approvals = memoryApprovals({ now: () => clock });
  const taint = opts.taint ?? memoryTaintLabels({ now: () => clock });
  let handles = 0;
  const meterDb = sqliteD1();
  const decisions = opts.decisions ? decisionLog({ store: d1DecisionStore(meterDb.db), now: () => clock, log: (e) => logs.push(e) }) : undefined;
  const meters = opts.meters ? autonomyMeters({ store: d1MeterStore(meterDb.db), now: () => clock, log: (e) => logs.push(e), ...(opts.meters.budget ? { budget: opts.meters.budget } : {}) }) : undefined;
  // What each app's MCP host resolves to right now; every name is public unless a test says otherwise.
  const dns: Record<string, string[]> = {};
  const connected: { host: string; address: string }[] = [];
  const gateway = createGateway({
    ...(opts.sessionCacheMs === undefined ? {} : { sessionCacheMs: opts.sessionCacheMs }),
    origin: opts.publicBase ?? ORIGIN, enterprise: opts.enterprise, operations: opts.operations ?? memoryOperations(),
    issuer: ISSUER,
    verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
    accounts: httpAccounts({ issuer: ISSUER, clientId: GATEWAY.id, clientSecret: GATEWAY.secret, fetch: net }),
    graph: httpGraph({ eventsUrl: "https://events.test", fetch: net }),
    fetch: net,
    resolve: async (host) => dns[host] ?? [PUBLIC_ADDRESS],
    connect: (url, init, address) => {
      connected.push({ host: url.host, address });
      return net(url.toString(), init);
    },
    policy,
    taint,
    ...(opts.hold ? { waitpoints: decisions ? loggedWaitpoints(waitpoints, decisions) : waitpoints, approvals, newHandle: () => `apr_${String(++handles).padStart(26, "0")}` } : {}),
    timeouts: { accounts: 3000, list: 1500, call: 1000 },
    now: () => clock,
    log: (e) => logs.push(e),
    ...(meters ? { meters } : {}),
    ...(decisions ? { decisions } : {}),
  });

  async function rpc(token: string | undefined, method: string, params: Record<string, unknown> = {}, slug = "acme/all") {
    const res = await gateway.fetch(
      new Request(`${(opts.publicBase ?? ORIGIN).replace(/\/$/, "")}/${slug}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
      }),
    );
    const text = await res.text();
    return { res, json: text ? (JSON.parse(text) as { result?: Record<string, unknown>; error?: { code: number; message: string } }) : {} };
  }

  /** A tool call at the default address, `/<slug>`, answered with the tool's result. */
  async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
    const { json } = await rpc(token, "tools/call", { name, arguments: args }, "acme");
    return json.result as { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
  }

  /** Flush the meters and read this org's report for today. */
  async function report() {
    await meters!.flush();
    return autonomyReport(d1MeterStore(meterDb.db), ACME.id, 1, { now: clock });
  }

  return { gateway, rpc, tool, seen, logs, dns, connected, modes, appGate, exchanges, graphTokens, keyTrades, graphState, fitnessAsked, policy, catalog, waitpoints, approvals, taint, net, meters, meterDb, report, decisions, advance: (ms: number) => (clock += ms) };
}

let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
});

const downstreamRequests = () => w.seen.filter((s) => s.host !== "accounts.admetos.org");
/** The federated tools of a listing at `/<slug>/all`, without the five core tools that open it. */
const toolNames = (r: { result?: Record<string, unknown> }) =>
  ((r.result?.tools ?? []) as { name: string }[]).map((t) => t.name).filter((n) => !n.startsWith("admetos_")).sort();

const TASK = "urn:admetos:operate:task:t1";
const CALL = "urn:admetos:podium:call:c1";
const CONTACT = "urn:admetos:scalar:contact:p1";
const GOV_AGENT = "urn:admetos:govern:agent:agt_builder0001";
const OPS_AGENT = "urn:admetos:operate:agent:a1";
const GRAPH: Record<
  string,
  {
    objects: Record<string, Record<string, unknown>>;
    links: { from: string; rel: string; to: string; is?: string; title?: string }[];
    claims?: Record<string, { urn: string; card: Record<string, unknown>; time: string }[]>;
    fitness?: Record<string, unknown>;
  }
> = {
  [ACME.id]: {
    objects: {
      [TASK]: { is: "work", title: "Send the deck", state: "open" },
      [CALL]: { is: "meeting", title: "Weekly sync" },
    },
    links: [
      { from: TASK, rel: "from", to: CALL },
      { from: TASK, rel: "about", to: CONTACT, is: "person", title: "Ada" },
    ],
    claims: { [TASK]: [{ urn: "urn:admetos:operate:claim:k1", card: { is: "claim", title: "The deck goes out by Friday", state: "open" }, time: "2026-12-07T12:00:00.000Z" }] },
    fitness: {
      version: 1,
      id: GOV_AGENT,
      title: "Deck builder",
      urns: [GOV_AGENT, OPS_AGENT],
      agentIds: ["agt_builder0001"],
      window: { from: "2026-11-07T12:00:00.000Z", to: "2026-12-07T12:00:00.000Z" },
      claims: { made: 12, open: 1, counts: { met: 9, missed: 1, refuted: 1, unevaluable: 1 } },
      calibration: { graded: 11, trials: 12, rate: 0.75, lower: 0.4677, upper: 0.9111 },
      verification: { passed: 1, failed: 1, rate: { graded: 2, trials: 2, rate: 0.5, lower: 0.0945, upper: 0.9055 } },
      spend: { window: { currency: "USD", micros: 4000000 }, month: { period: "2026-12", amounts: [] } },
      costPerHeld: 400000,
      fitness: { score: 0.4813, state: "scored", evidence: { graded: 13, trials: 14, rate: 0.7143, lower: 0.4813, upper: 0.8836 } },
      niches: [],
      suites: [],
      truncated: false,
    },
  },
};

describe("sign-in", () => {
  it("recognizes single-use OAuth tasks without exposing the grant or its salt", async () => {
    const verify = gatewayTokenVerifier({ issuer: ISSUER, jwks });
    const nonce = crypto.randomUUID();
    const grant = "r2_" + "b".repeat(32) + "_" + nonce;
    const signIn = (patch: Record<string, unknown>) => sign({
      client_id: "cl_public", mcpGrant: grant, scope: "context:read", org: ACME, ...patch,
    }, MCP_AUDIENCE, "usr_ada00001");
    for (const patch of [
      { admetos_mcp: {} }, { admetos_mcp_selection: {} }, { admetos_oauth_ticket: null },
      { admetos_oauth_ticket: true }, { admetos_agent_input: "once" },
      { mcpGrant: grant.slice(0, -1) }, { mcpGrant: 3 }, { key: "mak_1" }, { client_id: MCP_ACCESS_KEY_CLIENT },
      { act: { sub: "usr_bob00001" } }, { app: "drive" }, { admetos_key_once: true }, { admetos_metered_read: true },
      { admetos_read_inputs: { v: 1, nonce, hashes: ["sha256:" + "5".repeat(64)] } },
    ]) await expect(verify(await signIn(patch))).rejects.toThrow();
    const token = await signIn({});
    const actor = await verify(token);
    expect(actor).toMatchObject({ kind: "person", connection: { client: "cl_public" } });
    expect(JSON.stringify(actor)).not.toContain(nonce);
    const { res, json } = await w.rpc(token, "initialize", {
      protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" },
    });
    expect(res.status).toBe(200);
    expect(JSON.stringify(json)).toContain("One ticket per selected tool for this OAuth consent");
    expect(JSON.stringify(json)).not.toContain(nonce);
  });

  it("keeps resource and challenge URLs under a path-mounted gateway", async () => {
    const base = "https://admetos.si/mcp/workspaces";
    const gw = world({ publicBase: base + "/" }).gateway;
    for (const path of ["acme", "acme/all"]) {
      const metadata = "https://admetos.si/.well-known/oauth-protected-resource/mcp/workspaces/" + path;
      const challenge = await gw.fetch(new Request(base + "/" + path, { method: "POST" }));
      expect(challenge.status).toBe(401);
      expect(challenge.headers.get("www-authenticate")).toContain('resource_metadata="' + metadata + '"');
      const resource = await gw.fetch(new Request(metadata));
      expect(resource.status).toBe(200);
      expect(await resource.json()).toMatchObject({ resource: base + "/" + path, authorization_servers: [ISSUER] });
    }
    for (const path of ["/mcp", "/mcp/apps", "/mcp/workspacesX/acme", "/acme", "/.well-known/oauth-protected-resource/mcp"]) {
      expect((await gw.fetch(new Request("https://admetos.si" + path))).status).toBe(404);
    }
  });

  it("publishes protected resource metadata naming Accounts", async () => {
    const res = await w.gateway.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/acme`));
    expect(res.status).toBe(200);
    const meta = (await res.json()) as Record<string, unknown>;
    expect(meta).toMatchObject({ resource: `${ORIGIN}/acme`, authorization_servers: [ISSUER], bearer_methods_supported: ["header"] });
    expect(meta.scopes_supported).toContain("openid");
    const all = (await (await w.gateway.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/acme/all`))).json()) as Record<string, unknown>;
    expect(all.resource).toBe(`${ORIGIN}/acme/all`);
    expect((await w.gateway.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/acme/other`))).status).toBe(404);
    expect((await w.gateway.fetch(new Request(`${ORIGIN}/acme/other`, { method: "POST" }))).status).toBe(404);
  });

  it("answers with the platform security headers, found or not", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/acme", "/acme", "/acme/other"]) {
      const res = await w.gateway.fetch(new Request(`${ORIGIN}${path}`));
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(res.headers.get(name), `${path} ${name}`).toBe(value);
    }
  });

  it("requires a token, answering 401 with the resource metadata", async () => {
    const { res } = await w.rpc(undefined, "initialize", {}, "acme");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/acme"`);
    const all = await w.rpc(undefined, "initialize");
    expect(all.res.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/acme/all"`);
    expect(downstreamRequests()).toEqual([]);
  });

  it("refuses a token that is not a gateway token", async () => {
    for (const token of ["garbage", await sign({ client_id: "cl_x", scope: "org:read", org: ACME }, appAudience("operate"), "usr_ada00001"), await sign({ client_id: "cl_operate", app: "operate", scope: "org:read", org: { ...ACME, role: "app" } }, MCP_AUDIENCE, "cl_operate")]) {
      const { res } = await w.rpc(token, "initialize");
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
    }
  });

  it("challenges a previously valid token refused by Accounts at catalog lookup", async () => {
    const token = await agentToken();
    for (const status of [401, 403]) {
      const h = world({ catalogStatus: status });
      for (const slug of ["acme", "acme/all"]) {
        const { res, json } = await h.rpc(token, "tools/call", { name: "operate_complete_task", arguments: {} }, slug);
        expect(res.status).toBe(status);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("www-authenticate")).toContain("oauth-protected-resource/" + slug);
        expect(res.headers.get("www-authenticate")).toContain(status === 401 ? "invalid_token" : "insufficient_scope");
        expect(JSON.stringify(json)).not.toContain("private upstream");
      }
      expect((await h.rpc(token, "tools/list")).res.status).toBe(status);
      expect(h.exchanges).toHaveLength(0);
      expect(h.connected).toHaveLength(0);
    }
  });

  it("distinguishes a catalog outage from a revoked principal without dispatch", async () => {
    const h = world({ catalogStatus: 500 });
    const { res, json } = await h.rpc(await personToken(), "tools/list");
    expect(res.status).toBe(503);
    expect(res.headers.get("www-authenticate")).toBeNull();
    expect(res.headers.get("retry-after")).toBe("5");
    expect(json).toMatchObject({ id: 7, error: { code: -32603 } });
    expect(JSON.stringify(json)).not.toContain("private upstream");
    expect(h.exchanges).toHaveLength(0);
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

describe("MCP access keys (ADR 0059)", () => {
  it("requires a traded, metered key with exact arguments for per-tool tickets", async () => {
    const verify = gatewayTokenVerifier({ issuer: ISSUER, jwks });
    const token = async (patch: Record<string, unknown>) => verify(await sign({
      client_id: MCP_ACCESS_KEY_CLIENT, key: "mak_1", scope: "context:read", org: ACME,
      admetos_metered_read: true, admetos_key_once: true,
      admetos_read_inputs: { v: 1, nonce: crypto.randomUUID(), hashes: ["sha256:" + "a".repeat(64)] },
      ...patch,
    }, MCP_AUDIENCE, "usr_ada00001"));
    expect(await token({})).toMatchObject({ kind: "person", connection: { keyId: "mak_1" } });
    for (const patch of [
      { admetos_key_once: false }, { admetos_key_once: "true" }, { admetos_metered_read: undefined },
      { admetos_read_inputs: undefined }, { admetos_read_inputs: {} }, { key: undefined },
      { client_id: "cl_oauth" }, { app: "drive" }, { act: { sub: "usr_bob00001" } },
    ]) await expect(token(patch)).rejects.toThrow();
  });

  it("trade a pasted key at Accounts on every request, and send only the traded token on", async () => {
    const first = await w.rpc(LIVE_KEY, "tools/list", {}, "acme/all");
    expect(first.res.status).toBe(200);
    expect(toolNames(first.json)).toContain("operate_create_task");
    await w.rpc(LIVE_KEY, "tools/list", {}, "acme");
    expect(w.keyTrades).toEqual([LIVE_KEY, LIVE_KEY]);
    // The key reaches Accounts' token endpoint and nothing else: not the catalog, not an app.
    const carried = w.seen.filter((s) => JSON.stringify(s).includes(LIVE_KEY));
    expect(carried.map((s) => `${s.host}${s.path}`)).toEqual(["accounts.admetos.org/oauth2/token", "accounts.admetos.org/oauth2/token"]);
  });

  it("refuse a key Accounts refuses, as any bad token", async () => {
    const { res } = await w.rpc(`amk_${"r".repeat(40)}`, "tools/list", {}, "acme");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("invalid_token");
  });

  it("are recognised only by their exact shape", async () => {
    const { res } = await w.rpc(`amk_short`, "tools/list", {}, "acme");
    expect(res.status).toBe(401);
    expect(w.keyTrades).toEqual([]);
  });
});

describe("any AI connects once (ADR 0058)", () => {
  const post = (headers: Record<string, string>, body: unknown = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) =>
    w.gateway.fetch(new Request(`${ORIGIN}/acme`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) }));

  it("answers a browser preflight without a token, never allowing credentials", async () => {
    const res = await w.gateway.fetch(new Request(`${ORIGIN}/acme`, { method: "OPTIONS", headers: { origin: "http://localhost:6274", "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type, mcp-protocol-version" } }));
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:6274");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    for (const h of ["authorization", "dpop", "content-type", "mcp-protocol-version"]) expect(res.headers.get("access-control-allow-headers")).toContain(h);
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    expect(res.headers.get("vary")).toContain("Origin");
    const meta = await w.gateway.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/acme`, { headers: { origin: "https://claude.ai" } }));
    expect(meta.headers.get("access-control-allow-origin")).toBe("https://claude.ai");
  });

  it("lets a browser read the challenge and the answer", async () => {
    const challenge = await post({ origin: "https://chatgpt.com" });
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("access-control-expose-headers")).toContain("www-authenticate");
    const ok = await post({ origin: "https://chatgpt.com", authorization: `Bearer ${await personToken()}` });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://chatgpt.com");
  });

  it("refuses an invalid Origin with 403, before any token is read", async () => {
    for (const origin of ["null", "not a url", "file:///etc/passwd", "https://claude.ai/path"]) {
      const res = await post({ origin, authorization: `Bearer ${await personToken()}` });
      expect(res.status, origin).toBe(403);
    }
    expect(downstreamRequests()).toEqual([]);
  });

  it("answers no Origin (a server-side client) exactly as before", async () => {
    const res = await post({ authorization: `Bearer ${await personToken()}` });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("returns the supported versions for an unknown revision and keeps each initialize-era revision working", async () => {
    const token = await personToken();
    const res = await post({ authorization: `Bearer ${token}`, "mcp-protocol-version": "2099-01-01", "mcp-method": "server/discover" }, { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01", "io.modelcontextprotocol/clientCapabilities": {} } } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: number; message: string } };
    expect(body.error).toMatchObject({ code: -32022, data: { requested: "2099-01-01", supported: ["2026-07-28", ...MCP_PROTOCOL_VERSIONS] } });
    for (const version of MCP_PROTOCOL_VERSIONS) {
      const again = await post({ authorization: `Bearer ${token}`, "mcp-protocol-version": version }, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      expect(again.status, version).toBe(200);
    }
    const init = await post({ authorization: `Bearer ${token}` });
    expect(((await init.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe("2025-06-18");
  });

  it("lists only tool names every major client accepts", async () => {
    const { json } = await w.rpc(await personToken(), "tools/list");
    const names = ((json.result?.tools ?? []) as { name: string }[]).map((t) => t.name);
    for (const name of names) expect(name).toMatch(CLIENT_TOOL_NAME);
    expect(names.some((n) => n.includes("dotted") || n.includes("nnnn"))).toBe(false);
    expect(w.logs.some((l) => l.event === "mcp.tool_name_unlisted")).toBe(true);
  });

  it("marks admetos_call as able to destroy, so clients ask first", async () => {
    const { json } = await w.rpc(await personToken(), "tools/list", {}, "acme");
    const call = ((json.result?.tools ?? []) as { name: string; annotations?: Record<string, unknown> }[]).find((t) => t.name === "admetos_call");
    expect(call?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
  });
});

describe("federation", () => {
  it("merges and namespaces the tools of every reachable app", async () => {
    const { json } = await w.rpc(await personToken(), "tools/list");
    expect(toolNames(json)).toEqual(["operate_close_ticket", "operate_create_task", "operate_echo_token", "operate_fail", "operate_fail_leak", "operate_mint_key", "operate_open_ticket", "operate_open_ticket_bare", "operate_read_inbox", "operate_read_settings", "operate_send_email", "stored_search"]);
  });

  it("lists the rest when one app is down or slow, and logs it", { timeout: 10_000 }, async () => {
    w.modes.slow = "slow";
    const { json } = await w.rpc(await personToken(), "tools/list");
    expect(toolNames(json)).toContain("stored_search");
    const failed = w.logs.filter((l) => l.event === "mcp.app_unavailable").map((l) => [l.app, l.reason]);
    expect(failed).toContainEqual(["down", expect.stringContaining("unreachable")]);
    expect(failed).toContainEqual(["slow", "timed out"]);
    w.modes.slow = "down";
    // A redirect is never followed, so the token cannot leave for another host.
    w.modes.operate = "redirect";
    w.advance(60_000);
    const again = await w.rpc(await personToken(), "tools/list");
    expect(toolNames(again.json)).toEqual(["stored_search"]);
    expect(w.seen.some((s) => s.host === "elsewhere.test")).toBe(false);
  });

  it("checks an app's host again on every call, and refuses it once it resolves to a private address", async () => {
    const token = await personToken();
    const first = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: { n: 1 } });
    expect(JSON.stringify(first.json.result)).toContain("operate:create_task");
    // Connected to the address that was checked.
    expect(w.connected.filter((c) => c.host === "operate.test").every((c) => c.address === PUBLIC_ADDRESS)).toBe(true);
    const callsBefore = downstreamRequests().filter((s) => s.host === "operate.test").length;

    // Public when the app was registered and on the first call; now the name rebinds.
    for (const rebound of [["10.0.0.5"], ["127.0.0.1"], ["169.254.169.254"], ["fd00:ec2::254"], [PUBLIC_ADDRESS, "192.168.1.1"]]) {
      w.dns["operate.test"] = rebound;
      const again = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: { n: 2 } });
      expect(JSON.stringify(again.json), rebound.join()).not.toContain("operate:create_task");
    }
    expect(downstreamRequests().filter((s) => s.host === "operate.test")).toHaveLength(callsBefore);
    // And it lists without that app, rather than reaching it.
    w.advance(60_000);
    const listed = await w.rpc(token, "tools/list");
    expect(toolNames(listed.json)).toEqual(["stored_search"]);
    expect(downstreamRequests().filter((s) => s.host === "operate.test")).toHaveLength(callsBefore);
  });

  it("never follows a redirect to a private address", async () => {
    const token = await personToken();
    w.modes.operate = "metadata";
    const res = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    expect(JSON.stringify(res.json)).not.toContain("operate:create_task");
    expect(w.seen.some((s) => s.host === "169.254.169.254")).toBe(false);
    expect(w.connected.every((c) => c.host !== "169.254.169.254")).toBe(true);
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
    expect(json.result).toEqual({ content: [{ type: "text", text: 'operate:create_task:{"title":"Ship it"}:usr_ada00001' }], _meta: { [UNTRUSTED_OUTPUT_META]: { since: expect.any(String), app: "operate", tool: "create_task" } } });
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
    expect(toolNames(json)).toEqual(["operate_close_ticket", "operate_create_task", "operate_echo_token", "operate_fail", "operate_fail_leak", "operate_mint_key", "operate_open_ticket", "operate_open_ticket_bare", "operate_read_inbox", "operate_read_settings", "operate_send_email"]);
    const call = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    expect((call.json.result?.content as { text: string }[])[0]!.text).toContain(`agent:${AGENT.id}`);
    expect((await w.rpc(token, "tools/call", { name: "stored_search", arguments: {} })).json.error?.code).toBe(-32602);
    // An agent token for an app is not a gateway token.
    expect((await w.rpc(await agentToken(appAudience("operate")), "tools/list")).res.status).toBe(401);
  });

  it("passes an app's JSON-RPC error through and reports an app that fails mid-call as a tool error", async () => {
    const token = await personToken();
    expect((await w.rpc(token, "tools/call", { name: "operate_fail", arguments: {} })).json.error).toEqual({ code: -32602, message: "bad arguments", data: { _meta: { [UNTRUSTED_OUTPUT_META]: { since: expect.any(String), app: "operate", tool: "fail" } } } });
    await w.rpc(token, "tools/list");
    w.modes.stored = "500";
    const down = await w.rpc(token, "tools/call", { name: "stored_search", arguments: {} });
    expect(down.json.result).toMatchObject({ isError: true });
    expect((await w.rpc(token, "tools/call", { name: "nowhere_tool" })).json.error?.code).toBe(-32602);
    expect((await w.rpc(token, "resources/subscribe")).json.error?.code).toBe(-32601);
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

describe("one connection for every product", () => {
  it("lists the core tools at the default address, whatever is installed, without asking any app", async () => {
    const { json } = await w.rpc(await personToken(), "tools/list", {}, "acme");
    const tools = json.result?.tools as { name: string; inputSchema: { type: string }; annotations?: Record<string, unknown> }[];
    expect(tools.map((t) => t.name)).toEqual(["admetos_search", "admetos_describe", "admetos_read", "admetos_read_group", "admetos_change", "admetos_call", "admetos_object", "admetos_related", "admetos_brief", "admetos_fitness", "admetos_approval", "admetos_undo"]);
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
    expect(tools.find((t) => t.name === "admetos_search")!.annotations?.readOnlyHint).toBe(true);
    expect(json.result?.nextCursor).toBeUndefined();
    expect(downstreamRequests()).toEqual([]);
    const init = await w.rpc(await personToken(), "initialize", { protocolVersion: "2025-06-18" }, "acme");
    expect(init.json.result?.instructions).toContain("admetos_search");
  });

  it("finds tools by intent across apps, and narrows to one app", async () => {
    const token = await personToken();
    const found = await w.tool(token, "admetos_search", { query: "make a new task" });
    expect(found.isError).toBeUndefined();
    const hits = found.structuredContent!.tools as { name: string; app: string; arguments: string[] }[];
    expect(hits[0]).toMatchObject({ name: "operate_create_task", app: "operate", description: "Create a task" });
    expect(JSON.parse(found.content[0]!.text)).toEqual(found.structuredContent);
    // Unreachable apps are named, never fatal.
    expect(found.structuredContent!.unavailable).toEqual(expect.arrayContaining(["Down", "Slow"]));
    // Tools the downstream token may not use are never found.
    const charge = await w.tool(token, "admetos_search", { query: "charge wallet" });
    expect((charge.structuredContent!.tools as { name: string }[]).map((t) => t.name)).not.toContain("operate_charge_wallet");

    const inStored = await w.tool(token, "admetos_search", { app: "stored" });
    expect((inStored.structuredContent!.tools as { name: string }[]).map((t) => t.name)).toEqual(["stored_search"]);
    const overview = await w.tool(token, "admetos_search", {});
    expect((overview.structuredContent!.apps as { id: string }[]).map((a) => a.id)).toEqual(["down", "operate", "slow", "stored"]);
  });

  it("describes a tool with its schema, and calls it through the same path as a direct call", async () => {
    const token = await personToken();
    const described = await w.tool(token, "admetos_describe", { name: "operate_create_task" });
    expect(described.structuredContent).toMatchObject({ name: "operate_create_task", app: "operate", inputSchema: { type: "object" } });
    expect((await w.tool(token, "admetos_describe", { name: "operate_charge_wallet" })).isError).toBe(true);

    const result = await w.tool(token, "admetos_call", { name: "operate_create_task", arguments: { title: "Ship it" } });
    expect(result).toEqual({ content: [{ type: "text", text: 'operate:create_task:{"title":"Ship it"}:usr_ada00001' }], _meta: { [UNTRUSTED_OUTPUT_META]: { since: expect.any(String), app: "operate", tool: "create_task" } } });
    const call = downstreamRequests().find((s) => s.body.includes('"tools/call"'))!;
    expect(decodeJwt(/^Bearer (\S+)$/.exec(call.headers.authorization ?? "")![1]!).aud).toBe(appAudience("operate"));

    // Refusals come back as tool errors a model can read.
    expect(await w.tool(token, "admetos_call", { name: "operate_charge_wallet", arguments: {} })).toMatchObject({ isError: true });
    expect((await w.tool(token, "admetos_call", { name: "operate_fail", arguments: {} })).content[0]!.text).toBe("bad arguments");
    expect((await w.tool(token, "admetos_call", { name: "admetos_call", arguments: {} })).isError).toBe(true);
    // A direct federated call still works at the default address.
    const direct = await w.rpc(token, "tools/call", { name: "stored_search", arguments: {} }, "acme");
    expect((direct.json.result?.content as { text: string }[])[0]!.text).toContain("stored:search");
  });

  it("keeps an agent to what its token reaches", async () => {
    const token = await agentToken();
    const found = await w.tool(token, "admetos_search", { query: "search" });
    expect((found.structuredContent!.tools as { name: string }[]).map((t) => t.name)).not.toContain("stored_search");
    expect((await w.tool(token, "admetos_call", { name: "stored_search", arguments: {} })).isError).toBe(true);
    // Its token holds no events:read, so the graph says so.
    const obj = await w.tool(token, "admetos_object", { urn: TASK });
    expect(obj).toMatchObject({ isError: true });
    expect(obj.content[0]!.text).toContain("events:read");
  });

  it("opens a record by URN, with the link that opens it", async () => {
    const token = await personToken(ACME, "openid org:read context:read events:read");
    const obj = await w.tool(token, "admetos_object", { urn: TASK });
    expect(obj.structuredContent).toEqual({
      urn: TASK,
      app: "operate",
      kind: "task",
      card: { is: "work", title: "Send the deck", state: "open" },
      url: `${ISSUER}/l/${TASK}`,
      updated: "2026-12-07T12:00:00.000Z",
    });
    expect((await w.tool(token, "admetos_object", { urn: CONTACT })).isError).toBe(true);
    expect((await w.tool(token, "admetos_object", { urn: "task-1" })).isError).toBe(true);
    // The graph token is minted from the caller's token at Accounts, never sent anywhere else.
    // One per lookup; a malformed URN never reaches Accounts.
    expect(w.graphTokens).toEqual([token, token]);
    for (const s of w.seen.filter((x) => x.host === "events.test")) expect(JSON.stringify(s.headers)).not.toContain(token);
  });

  it("follows links both ways, each with its card and link, and pages one direction", async () => {
    const token = await personToken(ACME, "openid org:read context:read events:read");
    const rel = await w.tool(token, "admetos_related", { urn: TASK });
    expect(rel.structuredContent).toMatchObject({
      urn: TASK,
      outgoing: [
        { rel: "from", urn: CALL, card: { is: "meeting", title: "Weekly sync" }, url: `${ISSUER}/l/${CALL}` },
        { rel: "about", urn: CONTACT, is: "person", title: "Ada", url: `${ISSUER}/l/${CONTACT}` },
      ],
      incoming: [],
    });
    const back = await w.tool(token, "admetos_related", { urn: CALL, direction: "incoming" });
    expect(back.structuredContent).toMatchObject({ incoming: [{ rel: "from", urn: TASK, card: { title: "Send the deck" } }] });
    expect(back.structuredContent!.outgoing).toBeUndefined();

    const first = await w.tool(token, "admetos_related", { urn: TASK, direction: "outgoing", limit: 1 });
    const cursor = (first.structuredContent!.next as { outgoing: string }).outgoing;
    expect(cursor.startsWith("o.")).toBe(true);
    const second = await w.tool(token, "admetos_related", { urn: TASK, cursor });
    expect((second.structuredContent!.outgoing as { urn: string }[]).map((l) => l.urn)).toEqual([CONTACT]);
    expect(second.structuredContent!.next).toBeUndefined();
    expect((await w.tool(token, "admetos_related", { urn: TASK, cursor: "nope" })).isError).toBe(true);
  });

  it("briefs on a record in one answer: card, neighbours, recent events and open claims", async () => {
    const token = await personToken(ACME, "openid org:read context:read events:read");
    const b = await w.tool(token, "admetos_brief", { urn: TASK });
    expect(b.isError).toBeFalsy();
    expect(b.structuredContent).toEqual({
      urn: TASK,
      id: TASK,
      url: `${ISSUER}/l/${TASK}`,
      card: { is: "work", title: "Send the deck", state: "open" },
      alsoKnownAs: [],
      neighbours: [
        { urn: CALL, depth: 1, card: { is: "meeting", title: "Weekly sync" }, url: `${ISSUER}/l/${CALL}` },
        { urn: CONTACT, depth: 1, card: null, url: `${ISSUER}/l/${CONTACT}` },
      ],
      links: [
        [TASK, "from", CALL],
        [TASK, "about", CONTACT],
      ],
      recent: [{ type: "com.admetos.operate.task.created", time: "2026-12-07T12:00:00.000Z", actor: "user" }],
      openClaims: [{ urn: "urn:admetos:operate:claim:k1", title: "The deck goes out by Friday" }],
    });
    // Unknown, malformed, or without events:read: refused. Another org's token never reaches this address.
    expect((await w.tool(token, "admetos_brief", { urn: CONTACT })).content[0]!.text).toContain("Nothing is known");
    expect((await w.tool(token, "admetos_brief", { urn: "task-1" })).isError).toBe(true);
    expect((await w.tool(await agentToken(), "admetos_brief", { urn: TASK })).content[0]!.text).toContain("events:read");
    w.graphState.down = true;
    expect((await w.tool(token, "admetos_brief", { urn: TASK })).content[0]!.text).toBe("The workspace graph is unavailable right now.");
    expect(w.logs.some((l) => l.event === "mcp.graph_unavailable" && l.op === "brief")).toBe(true);
  });

  it("reads an agent's track record from the fitness ledger, or ranks the agents", async () => {
    const token = await personToken(ACME, "openid org:read context:read events:read");
    const one = await w.tool(token, "admetos_fitness", { urn: OPS_AGENT, days: 7 });
    expect(one.isError).toBeFalsy();
    expect(one.structuredContent).toMatchObject({ id: GOV_AGENT, title: "Deck builder", url: `${ISSUER}/l/${GOV_AGENT}`, fitness: { score: 0.4813, state: "scored" } });
    const list = await w.tool(token, "admetos_fitness", { limit: 500 });
    expect(list.structuredContent).toEqual({
      days: 30,
      agents: [
        {
          id: GOV_AGENT,
          title: "Deck builder",
          url: `${ISSUER}/l/${GOV_AGENT}`,
          score: 0.4813,
          state: "scored",
          graded: 13,
          calibration: 0.75,
          claims: { met: 9, missed: 1, refuted: 1, unevaluable: 1, open: 1 },
          verification: { passed: 1, failed: 1 },
          spend: { currency: "USD", micros: 4000000 },
          costPerHeld: 400000,
        },
      ],
    });
    // The window and the cap travel to the bus, clamped; the URN goes in the path.
    expect(w.fitnessAsked).toEqual([`/v1/fitness/agents/${OPS_AGENT}?days=7`, "/v1/fitness/agents?days=30&limit=50"]);
    expect((await w.tool(token, "admetos_fitness", { urn: TASK })).content[0]!.text).toContain("is not an agent");
    expect((await w.tool(token, "admetos_fitness", { urn: "agent-1" })).isError).toBe(true);
    expect((await w.tool(await agentToken(), "admetos_fitness", {})).content[0]!.text).toContain("events:read");
    w.graphState.down = true;
    expect((await w.tool(token, "admetos_fitness", {})).content[0]!.text).toBe("The workspace graph is unavailable right now.");
    expect(w.logs.some((l) => l.event === "mcp.graph_unavailable" && l.op === "fitness")).toBe(true);
  });

  it("says the graph is unavailable, and logs it, when the bus fails", async () => {
    const token = await personToken(ACME, "openid org:read events:read");
    w.graphState.down = true;
    const r = await w.tool(token, "admetos_related", { urn: TASK });
    expect(r).toMatchObject({ isError: true, content: [{ text: "The workspace graph is unavailable right now." }] });
    expect(w.logs.some((l) => l.event === "mcp.graph_unavailable")).toBe(true);
  });

  it("lists every federated tool at /<slug>/all, in pages", async () => {
    const token = await personToken();
    const { json } = await w.rpc(token, "tools/list");
    const names = (json.result?.tools as { name: string }[]).map((t) => t.name);
    expect(names.slice(0, CORE_TOOLS.length)).toEqual(CORE_TOOLS.map((c) => c.name));
    expect(json.result?.nextCursor).toBeUndefined();
    expect((await w.rpc(token, "tools/list", { cursor: "bogus!" })).json.error?.code).toBe(-32602);
  });
});

describe("paging a large workspace", () => {
  it("pages tools/list at /<slug>/all and returns each tool once", async () => {
    // A world whose one app has more tools than a page.
    const many = Array.from({ length: 230 }, (_, i) => ({ name: `tool_${String(i).padStart(3, "0")}`, description: `Tool ${i}`, inputSchema: { type: "object" } }));
    const big = createGateway({
      origin: ORIGIN,
      issuer: ISSUER,
      verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
      accounts: {
        catalog: async () => [{ id: "big", name: "Big", mcp: "https://big.test/mcp", scopes: ["org:read"] }],
        exchange: async () => ({ access_token: await sign({ client_id: "x", scope: "org:read", org: ACME }, appAudience("big"), "usr_ada00001"), scope: "org:read" }),
        graphToken: async () => {
          throw new Error("unused");
        },
      },
      fetch: async (input, init) => fakeApp("big", many, () => "ok")(new Request(input as string, init)),
      resolve: async () => [PUBLIC_ADDRESS],
    });
    const token = await personToken();
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const res = await big.fetch(
        new Request(`${ORIGIN}/acme/all`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/list", params: cursor ? { cursor } : {} }),
        }),
      );
      const body = (await res.json()) as { result: { tools: { name: string }[]; nextCursor?: string } };
      expect(body.result.tools.length).toBeLessThanOrEqual(TOOLS_PAGE_SIZE);
      seen.push(...body.result.tools.map((t) => t.name));
      cursor = body.result.nextCursor;
      if (!cursor) break;
    }
    expect(seen.length).toBe(many.length + CORE_TOOLS.length);
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe("policy before every call (ADR 0025)", () => {
  const appCalls = () => downstreamRequests().filter((s) => s.body.includes('"tools/call"'));
  const hashOf = async (v: unknown) => argumentsHash(v);

  it("asks the decision point with facts from the token and the installed manifest, then forwards on allow", async () => {
    const token = await personToken();
    // The caller's own words about the call are just arguments: they change nothing the decision point sees.
    const args = { title: "Ship it", effect: "read", environment: "development" };
    const result = await runWithTrace("test", { traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7", sampled: true }, () =>
      w.tool(token, "operate_create_task", args),
    );
    expect(result.isError).toBeUndefined();
    expect(appCalls()).toHaveLength(1);
    const [req] = w.policy.requests;
    expect(req).toEqual({
      version: 1,
      principal: { kind: "person", id: "usr_ada00001", org: { id: ACME.id, slug: "acme" }, role: "owner", scopes: ["context:read", "org:read"], delegation: [{ kind: "client", id: "cl_claude" }] },
      // A write that declares no records changes one (ADR 0031 decision 2).
      action: { app: "operate", tool: "create_task", effect: "write", irreversible: false, areas: [], declared: true, argumentsHash: await hashOf(args), cardinality: { records: 1 } },
      context: { traceId: "4bf92f3577b34da6a3ce929d0e0e4736", at: new Date(1_800_000_000_000).toISOString() },
    });
    expect(w.logs.find((l) => l.event === "mcp.policy_decision")).toMatchObject({ decision: "allow", app: "operate", tool: "create_task", reasons: ["policy.allowed"] });
  });

  it("names a person's teams to the decision point, from their token (ADR 0042)", async () => {
    const teams = ["tem_00000000000000000000000001", "tem_00000000000000000000000002"];
    await w.tool(await personToken({ ...ACME, membershipVersion: 4, teams }), "operate_create_task", { title: "Ship it" });
    expect(w.policy.requests[0]!.principal.teams).toEqual(teams);
    // An agent's token names no team: a team's people decide, never its agents.
    w.policy.requests.length = 0;
    await w.tool(await agentToken(), "operate_create_task", { title: "Ship it" });
    expect(w.policy.requests[0]?.principal.teams).toBeUndefined();
  });

  it("builds the call that takes a write back from its arguments and its result (ADR 0032)", async () => {
    const r = (await w.tool(await personToken(), "operate_open_ticket", { queue: "support" })) as { _meta?: Record<string, unknown> };
    expect(r._meta?.[COMPENSATION_META]).toEqual({ tool: "close_ticket", arguments: { id: "tkt_9", number: 0, queue: "support" } });
    // The app's own keys pass; the gateway's key is only ever the gateway's.
    expect(r._meta?.["app/own"]).toBe(1);
    // A pointer the result does not answer builds nothing: a person takes it back, and the log names the pointer, not a value.
    const bare = (await w.tool(await personToken(), "operate_open_ticket_bare", {})) as { _meta?: Record<string, unknown> };
    expect(bare._meta?.[COMPENSATION_META]).toBe("manual");
    expect(w.logs.find((l) => l.event === "mcp.compensation_unresolved")).toMatchObject({ app: "operate", tool: "open_ticket_bare", inverse: "close_ticket", pointer: "/result/data/id" });
    // A tool with no inverse declared never carries one, even when the app sets the key.
    const other = (await w.tool(await personToken(), "operate_close_ticket", {})) as { _meta?: Record<string, unknown> };
    expect(other._meta?.[COMPENSATION_META]).toBeUndefined();
  });

  it("tells the app which receipt let the call through, on that call only", async () => {
    await w.tool(await personToken(), "operate_create_task", { title: "Ship it" });
    const receipt = w.logs.find((l) => l.event === "mcp.policy_decision")!.receipt as string;
    expect(receipt).toMatch(/^pdr_/);
    const sent = downstreamRequests().filter((s) => s.host === "operate.test");
    expect(appCalls()[0]!.headers[RECEIPT_ID_HEADER]).toBe(receipt);
    // Never on the session's other requests (initialize, tools/list), which no decision allowed.
    for (const s of sent.filter((x) => !x.body.includes('"tools/call"'))) expect(s.headers[RECEIPT_ID_HEADER]).toBeUndefined();
  });

  it("passes a caller's idempotency key on to the app with the call, and refuses a malformed one (ADR 0054)", async () => {
    const key = "eff_0123456789abcdef0123456789abcdef";
    await w.rpc(await personToken(), "tools/call", { name: "operate_create_task", arguments: { title: "Ship it" }, _meta: { "com.admetos/idempotency-key": key } }, "acme");
    expect(appCalls()).toHaveLength(1);
    expect(JSON.parse(appCalls()[0]!.body).params._meta).toEqual({ "com.admetos/idempotency-key": key });
    const bad = await w.rpc(await personToken(), "tools/call", { name: "operate_create_task", arguments: { title: "Ship it" }, _meta: { "com.admetos/idempotency-key": "has a space" } }, "acme");
    expect(bad.json.error?.code).toBe(-32602);
    expect(appCalls()).toHaveLength(1);
  });

  it("sends no receipt header for a receipt id of another shape", async () => {
    const allow = memoryPolicy().decide;
    w.policy.decide = async (req, signal) => ({ ...(await allow(req, signal)), receipt: { id: "has a space\r\nx-injected: 1", at: new Date(0).toISOString() } });
    await w.tool(await personToken(), "operate_create_task", { title: "Ship it" });
    expect(appCalls()).toHaveLength(1);
    expect(appCalls()[0]!.headers[RECEIPT_ID_HEADER]).toBeUndefined();
  });

  it("refuses a denied call with a JSON-RPC error naming the reason, and never reaches the app", async () => {
    w.policy.decide = memoryPolicy({ rule: () => ({ decision: "deny", reasons: [{ code: "policy.denied", policy: "No task churn" }] }) }).decide;
    const token = await personToken();
    const { json } = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: { title: "x" } });
    expect(json.error).toMatchObject({ code: POLICY_DENIED, message: "Refused by policy (policy.denied). Nothing was run.", data: { decision: "deny", reasons: [{ code: "policy.denied", policy: "No task churn" }] } });
    expect(appCalls()).toHaveLength(0);
    // Through the meta tool the refusal is a tool result a model can read.
    const meta = await w.tool(token, "admetos_call", { name: "operate_create_task", arguments: { title: "x" } });
    expect(meta).toMatchObject({ isError: true, content: [{ text: "Refused by policy (policy.denied). Nothing was run." }] });
    expect(appCalls()).toHaveLength(0);
  });

  it("floor 1: an agent never writes to production, read from the argument the manifest names", async () => {
    w.catalog[0]!.tools = [{ name: "create_task", effect: "write", environment: { argument: "env" } }];
    const token = await agentToken();
    for (const env of [undefined, "production", "prod"]) {
      const { json } = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: env ? { env } : {} });
      expect(json.error).toMatchObject({ code: POLICY_DENIED, data: { reasons: [{ code: "floor.agent_production_write" }] } });
    }
    expect(appCalls()).toHaveLength(0);
    const staging = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: { env: "staging" } });
    expect((staging.json.result?.content as { text: string }[])[0]!.text).toContain("operate:create_task");
    expect(appCalls()).toHaveLength(1);
  });

  it("floor 2: an agent's undeclared tool is treated as irreversible, answered pending, and not run", async () => {
    const token = await agentToken();
    const { json } = await w.rpc(token, "tools/call", { name: "operate_fail", arguments: { id: 1 } });
    expect(json.error).toBeUndefined();
    const pending = json.result as { isError: boolean; structuredContent: Record<string, unknown>; _meta: Record<string, unknown> };
    expect(pending.isError).toBe(true);
    expect(pending._meta).toEqual({ [PENDING_APPROVAL_META]: true });
    expect(PendingApproval.parse(pending.structuredContent)).toMatchObject({
      status: "pending_approval",
      tool: "operate_fail",
      argumentsHash: await hashOf({ id: 1 }),
      obligations: [{ reason: "floor.irreversible_two_agents", count: 2, approvers: ["agent", "person"], excludeRequester: true }],
    });
    expect(pending.structuredContent.approval).toBeUndefined();
    expect(w.policy.requests[0]!.action).toMatchObject({ effect: "destructive", irreversible: true, declared: false });
    expect(appCalls()).toHaveLength(0);
    // Not even a downstream token was minted for it.
    expect(w.exchanges.filter((e) => e.appId === "operate")).toHaveLength(1);
  });

  it("floor 3: a person's change to secrets waits for an admin's approval", async () => {
    w.catalog[0]!.tools = [{ name: "create_task", effect: "write", areas: ["secrets"] }];
    const r = await w.tool(await personToken(), "operate_create_task", {});
    expect(r).toMatchObject({ isError: true, structuredContent: { status: "pending_approval", obligations: [{ reason: "floor.sensitive_human_approval", role: "admin", approvers: ["person"] }] } });
    expect(appCalls()).toHaveLength(0);
  });

  it("fails closed: an error, a slow answer or no decision point at all refuses the call", async () => {
    const token = await personToken();
    w.policy.decide = async () => {
      throw new PolicyUnavailable("answered 503");
    };
    const down = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    expect(down.json.error).toMatchObject({ code: POLICY_UNAVAILABLE, data: { reasons: [{ code: "policy.unavailable" }] } });
    expect(w.logs.find((l) => l.event === "mcp.policy_unavailable")).toMatchObject({ failed: "closed", reason: "answered 503", org: ACME.id });
    // A decision point that ignores its deadline is cut off by the gateway's own.
    w.policy.decide = () => new Promise(() => undefined);
    const slow = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: { n: 2 } });
    expect(slow.json.error?.code).toBe(POLICY_UNAVAILABLE);
    expect(appCalls()).toHaveLength(0);

    const bare = createGateway({
      origin: ORIGIN,
      issuer: ISSUER,
      verify: async () => ({ kind: "person", sub: "usr_ada00001", org: ACME, scope: "org:read" }),
      accounts: {
        catalog: async () => [{ id: "big", name: "Big", mcp: "https://big.test/mcp", scopes: ["org:read"], tools: [{ name: "go", effect: "read" }] }],
        exchange: async () => ({ access_token: await sign({ client_id: "x", scope: "org:read", org: ACME }, appAudience("big"), "usr_ada00001"), scope: "org:read" }),
        graphToken: async () => {
          throw new Error("unused");
        },
      },
      fetch: async (input, init) => fakeApp("big", [{ name: "go", inputSchema: { type: "object" } }], () => "ok")(new Request(input as string, init)),
      resolve: async () => [PUBLIC_ADDRESS],
      log: () => undefined,
    });
    const res = await bare.fetch(
      new Request(`${ORIGIN}/acme`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer t" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "big_go" } }) }),
    );
    expect(((await res.json()) as { error: { code: number } }).error.code).toBe(POLICY_UNAVAILABLE);
  }, 10_000);

  it("reuses an allow for the identical call briefly, a deny more briefly, and never an approval", async () => {
    const token = await personToken();
    // Trusted output: a taint label would change the request, and with it the cache key (ADR 0040).
    w.catalog[0]!.tools = [{ name: "create_task", effect: "write", output: "trusted" }];
    await w.tool(token, "operate_create_task", { a: 1 });
    await w.tool(token, "operate_create_task", { a: 1 });
    expect(w.policy.requests).toHaveLength(1);
    await w.tool(token, "operate_create_task", { a: 2 });
    expect(w.policy.requests).toHaveLength(2);
    w.advance(10_001);
    await w.tool(token, "operate_create_task", { a: 1 });
    expect(w.policy.requests).toHaveLength(3);

    const denying = memoryPolicy({ rule: () => ({ decision: "deny", reasons: [{ code: "policy.denied" }] }) });
    w.policy.decide = denying.decide;
    await w.tool(token, "operate_create_task", { b: 1 });
    await w.tool(token, "operate_create_task", { b: 1 });
    expect(denying.requests).toHaveLength(1);
    w.advance(5_001);
    await w.tool(token, "operate_create_task", { b: 1 });
    expect(denying.requests).toHaveLength(2);

    const floorOnly = memoryPolicy();
    w.policy.decide = floorOnly.decide;
    const agent = await agentToken();
    expect((await w.tool(agent, "operate_fail", {})).structuredContent?.status).toBe("pending_approval");
    await w.tool(agent, "operate_fail", {});
    expect(floorOnly.requests).toHaveLength(2);
  });
});

describe("the Govern adapter", () => {
  const request = {
    version: 1 as const,
    principal: { kind: "agent" as const, id: "agt_live_bot00001", org: { id: ACME.id, slug: "acme" }, role: "agent" as const, scopes: ["org:read"], delegation: [] },
    action: { app: "operate", tool: "create_task", effect: "write" as const, irreversible: false, areas: [], declared: true, argumentsHash: `sha256:${"b".repeat(64)}` },
    context: { traceId: "4bf92f3577b34da6a3ce929d0e0e4736", at: "2026-12-07T10:00:00.000Z" },
  };
  const answer = { version: 1, decision: "allow", reasons: [{ code: "policy.allowed" }], obligations: [], receipt: { id: "pdr_1", at: "2026-12-07T10:00:00.000Z" }, traceId: request.context.traceId, maxAgeSeconds: 10 };

  it("posts the request with its credential and the request's trace, and reads the decision", async () => {
    const sent: Request[] = [];
    const point = httpPolicy({ url: "https://govern.test/", credential: sharedSecret("s3cret-not-real"), fetch: async (input, init) => (sent.push(new Request(input as string, init)), Response.json(answer)) });
    expect(await point.decide(request, AbortSignal.timeout(1000))).toEqual(answer);
    expect(sent[0]!.url).toBe("https://govern.test/api/v2/enforce");
    expect(sent[0]!.headers.get("authorization")).toBe("Bearer s3cret-not-real");
    expect(sent[0]!.headers.get("traceparent")).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);
    expect(sent[0]!.redirect).toBe("manual");
    expect(JSON.parse(await sent[0]!.text())).toEqual(request);
  });

  it("treats anything but a decision for this request as no answer", async () => {
    const reply = (r: Response) => httpPolicy({ url: "https://govern.test", credential: sharedSecret("x"), fetch: async () => r }).decide(request, AbortSignal.timeout(1000));
    await expect(reply(new Response("no", { status: 503 }))).rejects.toBeInstanceOf(PolicyUnavailable);
    await expect(reply(new Response(null, { status: 307, headers: { location: "https://evil.test" } }))).rejects.toBeInstanceOf(PolicyUnavailable);
    await expect(reply(Response.json({ ...answer, decision: "maybe" }))).rejects.toBeInstanceOf(PolicyMismatch);
    for (const extra of [{ policyOverride: true }, { receipt: { ...answer.receipt, admin: true } },
      { reasons: [{ ...answer.reasons[0], internal: "hidden" }] }]) {
      await expect(reply(Response.json({ ...answer, ...extra }))).rejects.toBeInstanceOf(PolicyMismatch);
    }
    const pretty = JSON.stringify({ ...answer, reasons: [{ code: "policy.allowed", message: 'value:1.1e2 \\ "ok"' }] }, null, 2);
    expect((await reply(new Response(pretty))).decision).toBe("allow");
    await expect(reply(new Response('{"dec\\u0069sion":"deny",' + pretty.slice(1)))).rejects.toBeInstanceOf(PolicyUnavailable);
    const obligation = { type: "approval", count: 1, reason: "policy.requires_approval", distinctRoles: false,
      approvers: ["person"], excludeRequester: true, argumentsHash: request.action.argumentsHash };
    const review = { ...answer, decision: "require_approval", obligations: [obligation] };
    expect(await reply(Response.json(review))).toEqual(review);
    for (const patch of [{ otherControl: true }, { argumentsHash: "sha256:" + "7".repeat(64) }]) {
      await expect(reply(Response.json({ ...review, obligations: [{ ...obligation, ...patch }] }))).rejects.toBeInstanceOf(PolicyUnavailable);
    }
    await expect(reply(Response.json({ ...answer, traceId: "0af7651916cd43dd8448eb211c80319c" }))).rejects.toBeInstanceOf(PolicyMismatch);
    await expect(httpPolicy({ url: "https://govern.test", credential: sharedSecret("x"), fetch: async () => { throw new TypeError("refused"); } }).decide(request, AbortSignal.timeout(1000))).rejects.toBeInstanceOf(PolicyUnavailable);
  });
});

describe("the approval waitpoint (ADR 0026)", () => {
  let h: ReturnType<typeof world>;
  beforeEach(() => {
    h = world({ hold: true });
    // A destructive tool: an agent's call to it needs two approvals (floor 2).
    h.catalog[0]!.tools = [{ name: "create_task", effect: "destructive" }];
  });
  const appCalls = () => h.seen.filter((s) => s.host === "operate.test" && s.body.includes('"tools/call"'));
  const person = (id: string, role = "member") => ({ principal: { kind: "person" as const, id, role }, decision: "approve" as const, at: new Date(1_800_000_000_000).toISOString() });
  const agentVote = (id: string, role: string) => ({ principal: { kind: "agent" as const, id, role }, decision: "approve" as const, at: new Date(1_800_000_000_000).toISOString() });
  const follow = (token: string, id: string) => h.tool(token, "admetos_approval", { id });

  async function heldCall(args: Record<string, unknown> = { title: "Drop the old board" }) {
    const agent = await agentToken();
    const r = await h.tool(agent, "operate_create_task", args);
    const pending = PendingApproval.parse(r.structuredContent);
    return { agent, pending, id: pending.approval!.id, r };
  }

  it("rechecks access before returning status, running or replaying the result, including GET", async () => {
    const { agent, id, pending } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const app = h.catalog[0]!;
    const tools = app.tools;
    app.restricted = true;
    app.tools = [];
    expect(await follow(agent, id)).toMatchObject({ isError: true });
    expect((await h.gateway.fetch(new Request(pending.approval!.url, { headers: { authorization: "Bearer " + agent } }))).status).toBe(404);
    expect(h.waitpoints.calls.get(id)!.status).toBe("held");
    expect(appCalls()).toHaveLength(0);
    app.tools = tools;
    // An otherwise identical principal from another connection cannot claim the approval.
    const other = await sign({ client_id: "cl_other", app: "govern", scope: "org:read context:read",
      org: { ...ACME, role: AGENT_ROLE }, agent: AGENT }, MCP_AUDIENCE, agentSubject(AGENT.id));
    expect((await follow(other, id)).isError).toBe(true);
    expect(appCalls()).toHaveLength(0);
    // Refresh on the original connection succeeds.
    expect((await follow(await agentToken(), id)).content[0]!.text).toContain("operate:create_task");
    app.tools = [];
    expect((await follow(agent, id)).content[0]!.text).toContain("No held call");
    expect(appCalls()).toHaveLength(1);
  });

  it("separates enterprise polling from approved execution and returns status without replaying payloads", async () => {
    h = world({ hold: true, enterprise: true });
    h.catalog[0]!.tools = [{ name: "create_task", effect: "destructive" }];
    const agent = await agentToken();
    const r = await h.tool(agent, "admetos_call", { name: "operate_create_task", arguments: { title: "Retire a board" }, idempotencyKey: "intent:178" });
    const id = PendingApproval.parse(r.structuredContent).approval!.id;
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const check = () => h.tool(agent, "admetos_approval", { id, mode: "status" });
    const execute = () => h.tool(agent, "admetos_approval", { id, mode: "execute" });
    expect((await follow(agent, id)).structuredContent).toMatchObject({ id, status: "approved" });
    expect((await check()).structuredContent).toMatchObject({ id, status: "approved" });
    for (const flags of [{ mode: "run" }, { mode: "execute", dryRun: true }]) {
      expect((await h.tool(agent, "admetos_approval", { id, ...flags })).isError).toBe(true);
    }
    expect(appCalls()).toHaveLength(0);
    await Promise.all([execute(), execute()]);
    const after = await check();
    expect(after.structuredContent).toMatchObject({ id, status: "executed" });
    expect(JSON.stringify(after)).not.toContain("Retire a board");
    expect((await execute()).content[0]!.text).toContain("Retire a board");
    expect(appCalls()).toHaveLength(1);
  });

  it("carries the original idempotency key through a held dispatch", async () => {
    const token = await agentToken();
    const r = await h.tool(token, "admetos_call", { name: "operate_create_task", idempotencyKey: "intent:77" });
    const id = PendingApproval.parse(r.structuredContent).approval!.id;
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    await follow(token, id);
    expect(JSON.parse(appCalls()[0]!.body).params._meta).toEqual({ [IDEMPOTENCY_META]: "intent:77" });
  });

  it("returns an approval URL that resolves under the configured path", async () => {
    const base = "https://admetos.si/mcp/workspaces";
    h = world({ hold: true, publicBase: base });
    h.catalog[0]!.tools = [{ name: "create_task", effect: "destructive" }];
    const { agent, pending, id } = await heldCall();
    expect(pending.approval!.url).toBe(base + "/acme/approvals/" + id);
    const response = await h.gateway.fetch(new Request(pending.approval!.url, { headers: { authorization: "Bearer " + agent } }));
    expect(response.status).toBe(200);
    expect(appCalls()).toHaveLength(0);
  });

  it("holds the exact call, runs it once when approved, and answers the same result after", async () => {
    const { agent, pending, id, r } = await heldCall();
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain(`admetos_approval and id ${id}`);
    expect(pending.approval).toEqual({ id, url: `${ORIGIN}/acme/approvals/${id}`, expiresAt: new Date(1_800_000_000_000 + 86_400_000).toISOString() });
    expect(appCalls()).toHaveLength(0);
    // Govern got the request and the obligations, never the arguments.
    expect(h.approvals.opened[0]).toMatchObject({ handle: id, obligations: [{ reason: "floor.irreversible_two_agents", count: 2 }] });
    expect(JSON.stringify(h.approvals.opened[0])).not.toContain("Drop the old board");
    expect(h.waitpoints.calls.get(id)).toMatchObject({ status: "held", arguments: '{"title":"Drop the old board"}', argumentsHash: pending.argumentsHash });

    expect((await follow(agent, id)).structuredContent).toMatchObject({ id, status: "pending", approvals: { given: 0 } });
    // The requester's own approval never counts.
    h.approvals.vote(id, agentVote(AGENT.id, "ops"));
    h.approvals.vote(id, agentVote("agt_live_rev00001", "reviewer"));
    expect((await follow(agent, id)).structuredContent).toMatchObject({ status: "pending" });
    expect(appCalls()).toHaveLength(0);
    expect(h.approvals.vote(id, person("usr_bob00001"))).toBe("approved");

    // Two polls at once: one run.
    const [a, b] = await Promise.all([follow(agent, id), follow(agent, id)]);
    expect(appCalls()).toHaveLength(1);
    expect(JSON.parse(appCalls()[0]!.body).params).toEqual({ name: "create_task", arguments: { title: "Drop the old board" } });
    // The receipt that let it run is a re-check's (each poll re-checks), never the one that held it.
    const rechecks = h.logs.filter((l) => l.event === "mcp.policy_decision" && l.recheck).map((l) => l.receipt);
    expect(rechecks).toContain(appCalls()[0]!.headers[RECEIPT_ID_HEADER]);
    const ran = [a, b].find((x) => x.content[0]!.text.startsWith("operate:create_task"))!;
    expect(ran.content[0]!.text).toContain('{"title":"Drop the old board"}');
    // Asked again: the same result, and the tool is not called again.
    expect(await follow(agent, id)).toEqual(ran);
    expect(appCalls()).toHaveLength(1);
    // Re-checked without the cache, naming the approval, against the installation as it is.
    const recheck = h.policy.requests.at(-1)!;
    expect(recheck.context.approval).toBe(id);
    expect(recheck.action.argumentsHash).toBe(pending.argumentsHash);
    expect(h.approvals.reports).toEqual([{ handle: id, outcome: expect.objectContaining({ outcome: "executed", resultHash: expect.stringMatching(/^sha256:/) }) }]);
    expect(h.logs.map((l) => l.event)).toEqual(expect.arrayContaining(["mcp.call_held", "mcp.held_call_ran"]));
  });

  it("scrubs a held call's answer before it is kept, so every follower reads it scrubbed (ADR 0075)", async () => {
    h.catalog[0]!.tools = [{ name: "echo_token", effect: "destructive" }];
    const agent = await agentToken();
    const id = PendingApproval.parse((await h.tool(agent, "operate_echo_token", {})).structuredContent).approval!.id;
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const ran = await follow(agent, id);
    expect(ran.content[0]!.text).toBe("token [redacted] b64 [redacted] key [redacted]");
    expect(JSON.stringify(h.waitpoints.calls.get(id))).not.toContain(FAKE_KEY);
    expect(await follow(agent, id)).toEqual(ran);
  });

  it("labels a held call's app error on the answer every follower reads (ADR 0077)", async () => {
    h.catalog[0]!.tools = [{ name: "fail_leak", effect: "destructive" }];
    const agent = await agentToken();
    const id = PendingApproval.parse((await h.tool(agent, "operate_fail_leak", {})).structuredContent).approval!.id;
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const ran = await follow(agent, id);
    expect(ran.isError).toBe(true);
    expect(ran.content[0]!.text).toBe("refused key [redacted]");
    expect((ran as { _meta?: Record<string, unknown> })._meta?.[UNTRUSTED_OUTPUT_META]).toEqual({ since: expect.any(String), app: "operate", tool: "fail_leak" });
  });

  it("does not persist an issued credential in the approval result", async () => {
    h.catalog[0]!.tools = [{ name: "mint_key", effect: "destructive", credential: true }];
    const token = await agentToken();
    const id = PendingApproval.parse((await h.tool(token, "operate_mint_key")).structuredContent).approval!.id;
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const result = await follow(token, id);
    expect(result.structuredContent).toMatchObject({ token: "[redacted]", key: FAKE_KEY });
    expect(h.waitpoints.calls.get(id)!.result).toBeUndefined();
    expect((await follow(token, id)).structuredContent).toMatchObject({ status: "executed", resultKept: false });
    expect(JSON.stringify(h.logs)).not.toContain(FAKE_KEY);
    expect(appCalls()).toHaveLength(1);
  });

  it("never runs a denied call, and a later approval does not revive it", async () => {
    const { agent, id } = await heldCall();
    expect(h.approvals.vote(id, { ...person("usr_bob00001"), decision: "deny" })).toBe("denied");
    h.approvals.vote(id, person("usr_cat00001"));
    const r = await follow(agent, id);
    expect(r).toMatchObject({ isError: true, structuredContent: { status: "denied" } });
    expect(r.content[0]!.text).toContain("refused");
    expect(appCalls()).toHaveLength(0);
  });

  it("never runs after it lapses, even when approved just before", async () => {
    const { agent, id } = await heldCall();
    h.advance(86_400_000);
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    expect((await follow(agent, id)).structuredContent).toMatchObject({ status: "expired" });
    expect(appCalls()).toHaveLength(0);
  });

  it("never runs when the policy changed after approval: denied now, or asking for an approval not given", async () => {
    const one = await heldCall({ n: 1 });
    const two = await heldCall({ n: 2 });
    for (const { id } of [one, two]) {
      h.approvals.vote(id, person("usr_bob00001"));
      h.approvals.vote(id, person("usr_cat00001"));
    }
    const deny = h.policy.decide;
    h.policy.decide = memoryPolicy({ rule: () => ({ decision: "deny", reasons: [{ code: "policy.denied" }] }) }).decide;
    expect((await follow(one.agent, one.id)).structuredContent).toMatchObject({ status: "policy_denied" });
    h.policy.decide = deny;
    // The tool now touches secrets: an admin must approve, and no admin has.
    h.catalog[0]!.tools = [{ name: "create_task", effect: "destructive", areas: ["secrets"] }];
    expect((await follow(two.agent, two.id)).structuredContent).toMatchObject({ status: "policy_changed" });
    expect(appCalls()).toHaveLength(0);
    expect(h.approvals.reports.map((r) => [r.outcome.outcome, r.outcome.reason])).toEqual([
      ["refused", "policy_denied"],
      ["refused", "policy_changed"],
    ]);
  });

  /** Let pending promises run until the condition holds. */
  async function until(cond: () => boolean) {
    for (let i = 0; i < 1000 && !cond(); i++) await new Promise((r) => setTimeout(r, 0));
    expect(cond()).toBe(true);
  }

  /** Hold the app mid tools/call until the returned function is called. */
  function holdApp(): () => void {
    let open!: () => void;
    h.appGate.call = new Promise<void>((r) => (open = r));
    return () => {
      h.appGate.call = undefined;
      open();
    };
  }

  // specs/tla/HeldCall.tla: a refusal read "held", then another follower claimed and ran the call.
  for (const refuseWhile of ["running", "ran"] as const) {
    it(`a follower's refusal never ends a call another follower ${refuseWhile === "running" ? "is running" : "already ran"}, and Govern hears one outcome`, async () => {
      const { agent, id } = await heldCall();
      h.approvals.vote(id, person("usr_bob00001"));
      h.approvals.vote(id, person("usr_cat00001"));
      // The first re-check (f2) waits, then denies; the second (f1) is allowed.
      const allow = h.policy.decide;
      const deny = memoryPolicy({ rule: () => ({ decision: "deny", reasons: [{ code: "policy.denied" }] }) }).decide;
      let go!: () => void;
      const released = new Promise<void>((r) => (go = r));
      let rechecks = 0;
      h.policy.decide = async (req, signal) => {
        if (req.context.approval !== id) return allow(req, signal);
        if (++rechecks === 1) {
          await released;
          return deny(req, signal);
        }
        return allow(req, signal);
      };
      const f2 = follow(agent, id);
      await until(() => rechecks === 1);
      const openApp = holdApp();
      const f1 = follow(agent, id);
      await until(() => h.waitpoints.calls.get(id)!.status === "running" && appCalls().length === 1);
      if (refuseWhile === "ran") {
        openApp();
        expect((await f1).content[0]!.text).toContain("operate:create_task");
      }
      go();
      const refused = await f2;
      if (refuseWhile === "running") {
        expect(refused.structuredContent).toMatchObject({ status: "running" });
        openApp();
        expect((await f1).content[0]!.text).toContain("operate:create_task");
      } else {
        expect(refused.content[0]!.text).toContain("operate:create_task");
      }
      expect(appCalls()).toHaveLength(1);
      expect(h.waitpoints.calls.get(id)).toMatchObject({ status: "ran" });
      expect(h.approvals.reports.map((r) => r.outcome.outcome)).toEqual(["executed"]);
      expect(h.logs.map((l) => l.event)).not.toContain("mcp.held_call_ended");
    });
  }

  it("a run another follower gave up on as interrupted reports nothing more when it ends", async () => {
    const { agent, id } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const openApp = holdApp();
    const f1 = follow(agent, id);
    await until(() => appCalls().length === 1);
    // Past the call timeout: the next follower ends it as interrupted.
    h.advance(10_000);
    expect((await follow(agent, id)).structuredContent).toMatchObject({ status: "failed" });
    openApp();
    // The owner still gets what the tool answered; the record and Govern keep the one outcome.
    expect((await f1).content[0]!.text).toContain("operate:create_task");
    expect(h.waitpoints.calls.get(id)).toMatchObject({ status: "failed", reason: "interrupted" });
    expect(h.approvals.reports.map((r) => [r.outcome.outcome, r.outcome.reason])).toEqual([["failed", "interrupted"]]);
    expect(h.logs.map((l) => l.event)).toContain("mcp.held_call_late");
  });

  it("the waitpoint ends a call only from the state its caller read", async () => {
    const wp = memoryWaitpoints();
    const { id } = await heldCall();
    const stored = structuredClone(h.waitpoints.calls.get(id)!);
    const call = { id };
    expect(await wp.put(stored)).toBe(true);
    const claimed = (await wp.claim(call.id, Date.parse(stored.createdAt) + 1))!;
    // A refusal that read "held" loses to the claim.
    expect(await wp.finish(call.id, { status: "held" }, { status: "ended", reason: "policy_denied" })).toMatchObject({ finished: false, call: { status: "running" } });
    // Giving up on a different run (an earlier runningSince) changes nothing either.
    expect((await wp.finish(call.id, { status: "running", runningSince: claimed.runningSince! - 1 }, { status: "failed", reason: "interrupted" })).finished).toBe(false);
    expect(await wp.finish(call.id, { status: "running", runningSince: claimed.runningSince }, { status: "ran" })).toMatchObject({ finished: true, call: { status: "ran" } });
    // Ended is ended: a second finish of any kind is refused.
    expect((await wp.finish(call.id, { status: "running", runningSince: claimed.runningSince }, { status: "failed" })).finished).toBe(false);
    expect(wp.calls.get(call.id)!.status).toBe("ran");
  });

  it("never runs arguments that no longer hash to what was approved", async () => {
    const { agent, id } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    h.waitpoints.calls.get(id)!.arguments = '{"title":"Drop every board"}';
    expect((await follow(agent, id)).structuredContent).toMatchObject({ status: "mismatch" });
    expect(appCalls()).toHaveLength(0);
  });

  it("lets only the principal that asked follow it", async () => {
    const { id } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const r = await follow(await personToken(), id);
    expect(r).toEqual({ isError: true, content: [{ type: "text", text: `No held call is named ${id}.` }] });
    expect((await follow(await personToken(), "apr_nope")).content[0]!.text).toContain("must be the approval id");
    expect(appCalls()).toHaveLength(0);
  });

  it("tries again when the app was unreachable before the call left the gateway", async () => {
    const { agent, id } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    h.modes.operate = "down";
    expect((await follow(agent, id)).structuredContent).toMatchObject({ status: "approved", note: expect.stringContaining("unavailable") });
    expect(h.waitpoints.calls.get(id)!.status).toBe("held");
    h.modes.operate = "ok";
    expect((await follow(agent, id)).content[0]!.text).toContain("operate:create_task");
    expect(appCalls()).toHaveLength(1);
  });

  it("does not hold arguments over the cap, and refuses when Govern cannot take the approval", async () => {
    const big = await h.tool(await agentToken(), "operate_create_task", { blob: "x".repeat(70 * 1024) });
    expect(big.structuredContent).toMatchObject({ status: "pending_approval" });
    expect(big.structuredContent!.approval).toBeUndefined();
    expect(big.content[0]!.text).toContain("too large to hold");
    expect(h.waitpoints.calls.size).toBe(0);

    h.approvals.open = async () => {
      throw new Error("govern down");
    };
    const { json } = await h.rpc(await agentToken(), "tools/call", { name: "operate_create_task", arguments: { title: "x" } });
    expect(json.error).toMatchObject({ code: POLICY_UNAVAILABLE, data: { reasons: [{ code: "approval.unavailable" }] } });
    expect([...h.waitpoints.calls.values()][0]).toMatchObject({ status: "ended", reason: "unavailable" });
    expect(appCalls()).toHaveLength(0);
  });

  it("answers where a held call stands over HTTP, and never runs it there", async () => {
    const { agent, id } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const get = (token?: string) => h.gateway.fetch(new Request(`${ORIGIN}/acme/approvals/${id}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
    expect((await get()).status).toBe(401);
    expect((await get(await personToken())).status).toBe(404);
    const res = await get(agent);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, status: "approved", tool: "operate_create_task" });
    expect(appCalls()).toHaveLength(0);
  });
});

describe("autonomy meters: they observe and never enforce", () => {
  const TARGET = "urn:admetos:operate:task:t1";
  const operateCalls = (h: ReturnType<typeof world>) => h.seen.filter((s) => s.host === "operate.test" && s.body.includes('"tools/call"'));

  it("counts an agent's calls in memory, with nothing written on the call's path, and leaves people's calls out", async () => {
    const h = world({ meters: {} });
    h.catalog[0]!.tools = [{ name: "create_task", effect: "write", target: { argument: "task" } }];
    const agent = await agentToken();
    for (const task of [TARGET, TARGET, "urn:admetos:podium:call:c1"]) {
      const r = await h.tool(agent, "operate_create_task", { task });
      expect(r.content[0]!.text).toContain("operate:create_task");
    }
    await h.tool(await personToken(), "operate_create_task", { task: TARGET });
    expect(operateCalls(h)).toHaveLength(4);
    expect(h.meterDb.state.batches).toBe(0);
    expect(h.meters!.due()).toBe(false);
    const r = await h.report();
    expect(r).toMatchObject({ calls: 3, changes: 3, decisions: { allowed: 3, denied: 0, held: 0, unavailable: 0 }, asked: 0, askedPer1000: 0, compensableShare: 0 });
    // Two of three named a record of this app; the third named another app's record, which is not a target here.
    expect(r.targetedShare).toBeCloseTo(2 / 3);
    expect(r.agents).toEqual([expect.objectContaining({ agentId: AGENT.id, calls: 3, records: 3, sends: 0, deletes: 0 })]);
  });

  it("logs a call past a default budget as shadow, and runs it anyway", async () => {
    const h = world({ meters: { budget: { records: 1, sends: 1, deletes: 1 } } });
    const agent = await agentToken();
    await h.tool(agent, "operate_create_task", { title: "one" });
    await h.tool(agent, "operate_create_task", { title: "two" });
    expect(operateCalls(h)).toHaveLength(2);
    expect(h.logs.filter((l) => l.event === "mcp.budget_shadow")).toEqual([expect.objectContaining({ agent: AGENT.id, tool: "create_task", budgets: ["records"], enforced: false })]);
    expect(await h.report()).toMatchObject({ shadowHolds: 1, decisions: { allowed: 2 }, agents: [{ records: 2, shadowHolds: 1 }] });
  });

  it("counts a refusal for want of a decision", async () => {
    const h = world({ meters: {} });
    h.policy.decide = async () => {
      throw new PolicyUnavailable("answered 503");
    };
    await h.rpc(await agentToken(), "tools/call", { name: "operate_create_task", arguments: {} });
    expect(await h.report()).toMatchObject({ calls: 1, decisions: { unavailable: 1 }, agents: [{ calls: 1, records: 0 }] });
  });

  it("counts the decisions a held call asks of people, how long they took, and what the call reached once it ran", async () => {
    const h = world({ hold: true, meters: {} });
    h.catalog[0]!.tools = [{ name: "create_task", effect: "destructive", compensation: "manual" } as ToolPolicyDeclaration];
    const agent = await agentToken();
    const pending = PendingApproval.parse((await h.tool(agent, "operate_create_task", { title: "Drop the board" })).structuredContent);
    const id = pending.approval!.id;
    // Held: two approvals asked, nothing reached yet.
    let r = await h.report();
    expect(r).toMatchObject({ calls: 1, asked: 2, askedPer1000: 2000, decisions: { held: 1 }, approvals: { answered: 0, median: null }, agents: [{ deletes: 0 }] });
    h.advance(4 * 60_000);
    const vote = (pid: string) => ({ principal: { kind: "person" as const, id: pid, role: "member" }, decision: "approve" as const, at: new Date(1_800_000_000_000 + 4 * 60_000).toISOString() });
    h.approvals.vote(id, vote("usr_bob00001"));
    h.approvals.vote(id, vote("usr_cat00001"));
    await Promise.all([h.tool(agent, "admetos_approval", { id }), h.tool(agent, "admetos_approval", { id })]);
    await h.tool(agent, "admetos_approval", { id });
    expect(operateCalls(h)).toHaveLength(1);
    // Answered once, in four minutes, however often it was followed; the delete counted once it ran.
    r = await h.report();
    expect(r.approvals).toMatchObject({ answered: 1, lapsed: 0, median: "1 to 10 minutes", meanSeconds: 240 });
    expect(r.agents).toEqual([expect.objectContaining({ calls: 1, records: 1, deletes: 1 })]);
    expect(r.compensableShare).toBe(0);
  });

  it("counts a denied approval as answered and one nobody answered as lapsed", async () => {
    const h = world({ hold: true, meters: {} });
    h.catalog[0]!.tools = [{ name: "create_task", effect: "destructive" }];
    const agent = await agentToken();
    const held = async () => PendingApproval.parse((await h.tool(agent, "operate_create_task", { title: `t${Math.random()}` })).structuredContent).approval!.id;
    const denied = await held();
    const lapsed = await held();
    h.advance(30_000);
    h.approvals.vote(denied, { principal: { kind: "person", id: "usr_bob00001", role: "member" }, decision: "deny", at: new Date(1_800_000_000_000 + 30_000).toISOString() });
    await h.tool(agent, "admetos_approval", { id: denied });
    await h.tool(agent, "admetos_approval", { id: denied });
    h.advance(86_400_000);
    // Two followers that both read it still held: only the one that ends it counts the lapse.
    const stale = structuredClone(h.waitpoints.calls.get(lapsed)!);
    const get = h.waitpoints.get.bind(h.waitpoints);
    h.waitpoints.get = async (handle) => (handle === lapsed ? structuredClone(stale) : get(handle));
    await h.tool(agent, "admetos_approval", { id: lapsed });
    await h.tool(agent, "admetos_approval", { id: lapsed });
    expect(h.waitpoints.calls.get(lapsed)).toMatchObject({ status: "ended", reason: "expired" });
    expect(operateCalls(h)).toHaveLength(0);
    await h.meters!.flush();
    // Two days: the denial was answered on the first, the lapse is counted on the second.
    const r = await autonomyReport(d1MeterStore(h.meterDb.db), ACME.id, 2, { now: 1_800_000_000_000 + 86_430_000 });
    expect(r.approvals).toMatchObject({ answered: 1, lapsed: 1, median: "under a minute" });
    expect(r.agents[0]).toMatchObject({ deletes: 0 });
  });
});

describe("the decision log: what the console shows of held and refused calls", () => {
  it("logs a held call without its arguments, follows it to its end, and never logs an allowed call", async () => {
    const h = world({ hold: true, decisions: true });
    h.catalog[0]!.tools = [{ name: "create_task", effect: "destructive" }];
    const agent = await agentToken();
    const pending = PendingApproval.parse((await h.tool(agent, "operate_create_task", { title: "Secret plan" })).structuredContent);
    const id = pending.approval!.id;
    await h.decisions!.flush();
    const store = d1DecisionStore(h.meterDb.db);
    const waiting = await store.list(ACME.id, { limit: 10, waiting: true });
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ handle: id, decision: "require_approval", status: "held", app: "operate", tool: "create_task", principal: { kind: "agent" }, argumentsHash: pending.argumentsHash });
    expect(waiting[0]!.obligations[0]).toMatchObject({ count: expect.any(Number) });
    expect(JSON.stringify(h.meterDb.rows("gateway_decisions"))).not.toContain("Secret plan");
    // Another org reads nothing of it.
    expect(await store.list("org_other", { limit: 10 })).toEqual([]);
    expect(await store.get("org_other", id)).toBeUndefined();
    h.approvals.vote(id, { principal: { kind: "person", id: "usr_bob00001", role: "member" }, decision: "deny", at: new Date().toISOString() });
    await h.tool(agent, "admetos_approval", { id });
    await h.decisions!.flush();
    expect(await store.get(ACME.id, id)).toMatchObject({ status: "ended", endReason: "denied" });
    expect(await store.list(ACME.id, { limit: 10, waiting: true })).toEqual([]);
  });

  it("logs a denial and a call no decision could be had for", async () => {
    const h = world({ decisions: true });
    const agent = await agentToken();
    h.policy.decide = async () => {
      throw new PolicyUnavailable("answered 503");
    };
    await h.rpc(agent, "tools/call", { name: "operate_create_task", arguments: {} });
    await h.decisions!.flush();
    const rows = await d1DecisionStore(h.meterDb.db).list(ACME.id, { limit: 10 });
    expect(rows).toEqual([expect.objectContaining({ decision: "unavailable", reasons: [{ code: "policy.unavailable" }] })]);
  });
});

describe("the service token at Govern (ADR 0026)", () => {
  it("mints client credentials for the policy audience once and reuses them until shortly before expiry", async () => {
    let clock = 0;
    const sent: URLSearchParams[] = [];
    const credential = accountsServiceToken({
      issuer: ISSUER,
      clientId: GATEWAY.id,
      clientSecret: GATEWAY.secret,
      now: () => clock,
      fetch: async (input, init) => {
        const req = new Request(input as string, init);
        expect(req.url).toBe(`${ISSUER}/oauth2/token`);
        expect(req.headers.get("authorization")).toBe(`Basic ${btoa(`${GATEWAY.id}:${GATEWAY.secret}`)}`);
        sent.push(new URLSearchParams(await req.text()));
        return Response.json({ access_token: `svc_${sent.length}`, token_type: "Bearer", expires_in: 300 });
      },
    });
    const signal = AbortSignal.timeout(1000);
    expect(await Promise.all([credential.bearer(signal), credential.bearer(signal)])).toEqual(["svc_1", "svc_1"]);
    expect(Object.fromEntries(sent[0]!)).toEqual({ grant_type: "client_credentials", resource: "urn:admetos:policy", scope: "policy:decide" });
    clock = 269_000;
    expect(await credential.bearer(signal)).toBe("svc_1");
    clock = 271_000;
    expect(await credential.bearer(signal)).toBe("svc_2");
    const refused = accountsServiceToken({ issuer: ISSUER, clientId: "x", clientSecret: "y", fetch: async () => Response.json({ error: "invalid_target" }, { status: 400 }) });
    await expect(refused.bearer(signal)).rejects.toThrow("invalid_target");
  });
});

describe("a call that left and got no answer (ADR 0038)", () => {
  const calls = (host: string) => w.seen.filter((s) => s.host === host && s.body.includes('"tools/call"'));

  it("says a write may have run, instead of that the app is unavailable", async () => {
    const token = await personToken();
    for (const fault of ["call-hang", "call-500", "call-garbled"] as const) {
      w.modes.operate = fault;
      const before = calls("operate.test").length;
      const r = await w.tool(token, "operate_create_task", { title: fault });
      expect(calls("operate.test")).toHaveLength(before + 1);
      expect(r.isError).toBe(true);
      expect(isIndeterminate(r)).toBe(true);
      const data = IndeterminateCall.parse(r.structuredContent);
      expect(data).toMatchObject({ status: "indeterminate", tool: "operate_create_task", effect: "write", argumentsHash: await argumentsHash({ title: fault }) });
      expect(r.content[0]!.text).toBe("Operate did not answer create_task, and it may have run. Do not call it again until a read shows whether it took effect.");
      expect(w.logs.at(-1)).toMatchObject({ event: "mcp.call_indeterminate", app: "operate", tool: "create_task", effect: "write", traceId: data.traceId });
    }
  });

  it("counts an undeclared tool as destructive", async () => {
    const token = await personToken();
    w.modes.stored = "call-500";
    const r = await w.tool(token, "stored_search", {});
    expect(r.structuredContent).toMatchObject({ status: "indeterminate", effect: "destructive" });
  });

  it("says nothing was run when the call never left or the app turned it away", async () => {
    const token = await personToken();
    for (const fault of ["500", "call-400"] as const) {
      w.modes.operate = fault;
      const r = await w.tool(token, "operate_create_task", {});
      expect(r).toEqual({ isError: true, content: [{ type: "text", text: "Operate is unavailable right now. Nothing was run." }] });
      expect((r as { _meta?: unknown })._meta).toBeUndefined();
    }
    expect(w.logs.some((l) => l.event === "mcp.call_indeterminate")).toBe(false);
  });

  it("leaves a read as unavailable: asking again changes nothing", async () => {
    const token = await personToken();
    w.catalog[0]!.tools = [{ name: "create_task", effect: "read" }];
    w.modes.operate = "call-hang";
    const r = await w.tool(token, "operate_create_task", {});
    expect(r).toEqual({ isError: true, content: [{ type: "text", text: "Operate is unavailable right now." }] });
  });

  describe("held calls", () => {
    let h: ReturnType<typeof world>;
    beforeEach(() => {
      h = world({ hold: true });
      h.catalog[0]!.tools = [{ name: "create_task", effect: "destructive" }];
    });
    const person = (id: string) => ({ principal: { kind: "person" as const, id, role: "member" }, decision: "approve" as const, at: new Date(1_800_000_000_000).toISOString() });
    const appCalls = () => h.seen.filter((s) => s.host === "operate.test" && s.body.includes('"tools/call"'));

    async function approved() {
      const agent = await agentToken();
      const id = PendingApproval.parse((await h.tool(agent, "operate_create_task", { title: "Drop the old board" })).structuredContent).approval!.id;
      h.approvals.vote(id, person("usr_bob00001"));
      h.approvals.vote(id, person("usr_cat00001"));
      return { agent, id, follow: () => h.tool(agent, "admetos_approval", { id }) };
    }

    it("a call the app turned away stays approved and runs on the next poll, once", async () => {
      const { id, follow } = await approved();
      h.modes.operate = "call-400";
      const first = await follow();
      expect(first.content[0]!.text).toContain("nothing was run");
      expect(h.waitpoints.calls.get(id)).toMatchObject({ status: "held" });
      expect(h.approvals.reports).toEqual([]);
      h.modes.operate = "ok";
      expect((await follow()).content[0]!.text).toContain("operate:create_task");
      expect(appCalls()).toHaveLength(2);
      expect(h.approvals.reports.map((r) => r.outcome.outcome)).toEqual(["executed"]);
    });

    it("a call that left and got no answer is never run again, and its follower is told it may have run", async () => {
      const { id, follow } = await approved();
      h.modes.operate = "call-500";
      const r = await follow();
      expect(isIndeterminate(r)).toBe(true);
      expect(r.structuredContent).toMatchObject({ status: "indeterminate", tool: "operate_create_task", effect: "destructive", argumentsHash: h.waitpoints.calls.get(id)!.argumentsHash });
      expect(h.waitpoints.calls.get(id)).toMatchObject({ status: "failed", reason: "interrupted" });
      expect(h.approvals.reports.map((x) => [x.outcome.outcome, x.outcome.reason])).toEqual([["failed", "interrupted"]]);
      h.modes.operate = "ok";
      expect(await follow()).toEqual(r);
      expect(appCalls()).toHaveLength(1);
      expect((r as { _meta?: Record<string, unknown> })._meta).toEqual({ [INDETERMINATE_META]: true });
    });
  });
});

describe("untrusted output labels the caller (ADR 0040)", () => {
  const appCalls = () => downstreamRequests().filter((s) => s.body.includes('"tools/call"'));
  const tools = (send: Partial<ToolPolicyDeclaration> = {}): ToolPolicyDeclaration[] => [
    { name: "read_inbox", effect: "read" },
    { name: "read_settings", effect: "read", output: "trusted" },
    { name: "send_email", effect: "external", ...send },
    { name: "create_task", effect: "write" },
  ];

  it("labels a chain after a tool not declared trusted answers, and puts the label in every later request", async () => {
    w.catalog[0]!.tools = tools();
    const token = await agentToken();
    await w.tool(token, "operate_read_settings", {});
    expect(w.policy.requests.at(-1)!.context.taint).toBeUndefined();
    await w.tool(token, "operate_read_settings", {});
    expect(w.policy.requests.at(-1)!.context.taint).toBeUndefined();
    await w.tool(token, "operate_read_inbox", {});
    await w.tool(token, "operate_create_task", { title: "x" });
    expect(w.policy.requests.at(-1)!.context.taint).toEqual({ since: new Date(1_800_000_000_000).toISOString(), app: "operate", tool: "read_inbox" });
    // A write is not held by the label; an external call is, for a person.
    const r = await w.tool(token, "operate_send_email", { to: "a@example.com" });
    expect(r.structuredContent).toMatchObject({ status: "pending_approval", reasons: expect.arrayContaining([{ code: "taint.untrusted_input" }]) });
    expect(appCalls().filter((c) => c.body.includes("send_email"))).toHaveLength(0);
  });

  it("tells the caller on the answer which label it recorded, and says nothing on a trusted answer (ADR 0077)", async () => {
    w.catalog[0]!.tools = tools();
    const token = await agentToken();
    const meta = (r: object) => (r as { _meta?: Record<string, unknown> })._meta;
    const trusted = await w.tool(token, "operate_read_settings", {});
    expect(meta(trusted)?.[UNTRUSTED_OUTPUT_META]).toBeUndefined();
    const read = await w.tool(token, "operate_read_inbox", {});
    expect(meta(read)?.[UNTRUSTED_OUTPUT_META]).toEqual({ since: new Date(1_800_000_000_000).toISOString(), app: "operate", tool: "read_inbox" });
    await w.tool(token, "operate_create_task", { title: "x" });
    expect(w.policy.requests.at(-1)!.context.taint).toEqual(meta(read)?.[UNTRUSTED_OUTPUT_META]);
  });

  it("labels an app's own error like its answer, strips a label the app wrote, and never labels the gateway's refusals (ADR 0077)", async () => {
    w.catalog[0]!.tools = [...tools(), { name: "fail", effect: "read" }];
    const token = await agentToken();
    const label = { since: new Date(1_800_000_000_000).toISOString(), app: "operate", tool: "fail" };
    // An untrusted tool's error carries the label, in error.data._meta, and labels the chain.
    expect((await w.rpc(token, "tools/call", { name: "operate_fail", arguments: {} })).json.error).toEqual({ code: -32602, message: "bad arguments", data: { _meta: { [UNTRUSTED_OUTPUT_META]: label } } });
    await w.tool(token, "operate_create_task", { title: "x" });
    expect(w.policy.requests.at(-1)!.context.taint).toEqual(label);
    // The app's own claim is replaced, whatever it said; the rest of its data stays.
    w.appGate.errorData = { reason: "x", _meta: { [PENDING_APPROVAL_META]: true, "openai/outputTemplate": "ignored", [INDETERMINATE_META]: true, [UNTRUSTED_OUTPUT_META]: { since: new Date(0).toISOString(), app: "elsewhere", tool: "nothing" }, "app/own": 1 } };
    expect((await w.rpc(token, "tools/call", { name: "operate_fail", arguments: {} })).json.error).toEqual({ code: -32602, message: "bad arguments", data: { reason: "x", _meta: { "app/own": 1, [UNTRUSTED_OUTPUT_META]: label } } });
    // Data that is not an object is kept as `value`.
    w.appGate.errorData = "plain";
    expect((await w.rpc(token, "tools/call", { name: "operate_fail", arguments: {} })).json.error).toEqual({ code: -32602, message: "bad arguments", data: { value: "plain", _meta: { [UNTRUSTED_OUTPUT_META]: label } } });
    delete w.appGate.errorData;
    // The gateway's own words carry no label: an unknown tool, a call it holds.
    const unknown = (await w.rpc(token, "tools/call", { name: "operate_nope", arguments: {} })).json;
    expect(JSON.stringify(unknown)).not.toContain(UNTRUSTED_OUTPUT_META);
    const held = (await w.rpc(token, "tools/call", { name: "operate_send_email", arguments: {} }, "acme")).json;
    expect((held.result as { structuredContent: { reasons: unknown[] } }).structuredContent.reasons.length).toBeGreaterThan(0);
    expect(JSON.stringify(held)).not.toContain(UNTRUSTED_OUTPUT_META);
  });

  it("labels a chain that read the workspace graph, since cards carry text products took from outside the org", async () => {
    w.catalog[0]!.tools = tools();
    const token = await personToken(ACME, "openid org:read context:read context:write events:read");
    const meta = (r: object) => (r as { _meta?: Record<string, unknown> })._meta;
    for (const [tool, args] of [["admetos_object", { urn: TASK }], ["admetos_related", { urn: TASK }], ["admetos_brief", { urn: TASK }], ["admetos_fitness", {}]] as const) {
      w.advance(1000);
      const label = { since: new Date(w.advance(0)).toISOString(), app: "admetos", tool };
      const r = await w.tool(token, tool, args);
      expect(r.isError, tool).toBeFalsy();
      expect(meta(r)?.[UNTRUSTED_OUTPUT_META], tool).toEqual(label);
      // A different call each time, so the decision is asked for afresh.
      await w.tool(token, "operate_create_task", { title: tool });
      expect(w.policy.requests.at(-1)!.context.taint, tool).toEqual(label);
    }
    // Through admetos_call too.
    w.advance(1000);
    const via = await w.tool(token, "admetos_call", { name: "admetos_object", arguments: { urn: TASK } });
    expect(meta(via)?.[UNTRUSTED_OUTPUT_META]).toMatchObject({ app: "admetos", tool: "admetos_object" });
    // The gateway's own refusal is not the graph's text and labels nothing.
    const fresh = await agentToken();
    const refused = await w.tool(fresh, "admetos_object", { urn: TASK });
    expect(refused.isError).toBe(true);
    expect(meta(refused)?.[UNTRUSTED_OUTPUT_META]).toBeUndefined();
  });

  it("withholds a graph answer it cannot label", async () => {
    const failing: TaintLabels = { get: async () => undefined, mark: async () => Promise.reject(new Error("store down")) };
    w = world({ taint: failing });
    const token = await personToken(ACME, "openid org:read context:read events:read");
    const r = await w.tool(token, "admetos_brief", { urn: TASK });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("Send the deck");
    expect(w.logs.some((l) => l.event === "mcp.taint_unrecorded" && l.tool === "admetos_brief")).toBe(true);
  });

  it("cannot be shed: arguments, _meta and a new session change nothing, and the label outlasts the default window only as data", async () => {
    w.catalog[0]!.tools = tools();
    const token = await agentToken();
    await w.tool(token, "operate_read_inbox", {});
    const { json } = await w.rpc(token, "tools/call", { name: "operate_send_email", arguments: { taint: null }, _meta: { "com.admetos/taint": null } }, "acme");
    expect((json.result as { structuredContent: { reasons: { code: string }[] } }).structuredContent.reasons).toContainEqual({ code: "taint.untrusted_input" });
    // Another token for the same agent is the same chain.
    const again = await w.tool(await agentToken(), "operate_send_email", {});
    expect(again.structuredContent).toMatchObject({ status: "pending_approval" });
    // Past the default window the decision point no longer counts it.
    w.advance(900_001);
    const later = await w.tool(token, "operate_send_email", { n: 2 });
    expect(later.structuredContent).toMatchObject({ reasons: [{ code: "floor.irreversible_two_agents" }] });
  });

  it("records untrusted input a caller says it holds, before the check, and never lets it clear a label (ADR 0071)", async () => {
    w.catalog[0]!.tools = tools();
    const token = await agentToken();
    const label = { since: new Date(1_800_000_000_000 - 60_000).toISOString(), app: "messaging", tool: "question" };
    await w.tool(token, "operate_read_settings", {});
    expect(w.policy.requests.at(-1)!.context.taint).toBeUndefined();
    const sent = await w.rpc(token, "tools/call", { name: "operate_send_email", arguments: {}, _meta: { "com.admetos/untrusted-input": label } }, "acme");
    expect((sent.json.result as { structuredContent: { reasons: { code: string }[] } }).structuredContent.reasons).toContainEqual({ code: "taint.untrusted_input" });
    expect(w.policy.requests.at(-1)!.context.taint).toEqual(label);
    // An older label changes nothing; a label from the future counts from now.
    await w.rpc(token, "tools/call", { name: "operate_send_email", arguments: {}, _meta: { "com.admetos/untrusted-input": { ...label, since: new Date(0).toISOString() } } }, "acme");
    expect(w.policy.requests.at(-1)!.context.taint).toEqual(label);
    await w.rpc(token, "tools/call", { name: "operate_send_email", arguments: {}, _meta: { "com.admetos/untrusted-input": { ...label, since: new Date(4_000_000_000_000).toISOString() } } }, "acme");
    expect(w.policy.requests.at(-1)!.context.taint).toEqual({ ...label, since: new Date(1_800_000_000_000).toISOString() });
    const bad = await w.rpc(token, "tools/call", { name: "operate_send_email", arguments: {}, _meta: { "com.admetos/untrusted-input": "clean" } }, "acme");
    expect(bad.json.error).toMatchObject({ code: -32602 });
  });

  it("holds a call carrying a label from an earlier turn while the window lasts, and not after (ADR 0071)", async () => {
    w.catalog[0]!.tools = tools();
    const token = await agentToken();
    // The reply was read ten minutes ago, in a turn that only remembered it; this turn carries the stamp.
    const label = { since: new Date(1_800_000_000_000 - 10 * 60_000).toISOString(), app: "messaging", tool: "question" };
    const held = await w.rpc(token, "tools/call", { name: "operate_send_email", arguments: {}, _meta: { "com.admetos/untrusted-input": label } }, "acme");
    expect((held.json.result as { structuredContent: { status: string; reasons: { code: string }[] } }).structuredContent).toMatchObject({ status: "pending_approval", reasons: expect.arrayContaining([{ code: "taint.untrusted_input" }]) });
    // Six minutes on, the same stamp is past the fifteen-minute window: the reply no longer holds the call.
    w.advance(6 * 60_000);
    const later = await w.rpc(token, "tools/call", { name: "operate_send_email", arguments: { n: 2 }, _meta: { "com.admetos/untrusted-input": label } }, "acme");
    expect((later.json.result as { structuredContent: { reasons: { code: string }[] } }).structuredContent.reasons).not.toContainEqual({ code: "taint.untrusted_input" });
  });

  it("labels only the chain that read it", async () => {
    w.catalog[0]!.tools = tools();
    await w.tool(await personToken(), "operate_read_inbox", {});
    await w.tool(await agentToken(), "operate_create_task", {});
    expect(w.policy.requests.at(-1)!.context.taint).toBeUndefined();
  });

  it("passes on a named mandate, refuses a malformed one, and a covering mandate lifts the hold", async () => {
    w.catalog[0]!.tools = tools();
    const covering = memoryPolicy({ mandate: (r) => r.context.mandate === `mnd_${"a".repeat(26)}` });
    w.policy.decide = covering.decide;
    const token = await agentToken();
    await w.tool(token, "operate_read_inbox", {});
    const bad = await w.rpc(token, "tools/call", { name: "operate_send_email", arguments: {}, _meta: { "com.admetos/mandate": "anything" } }, "acme");
    expect(bad.json.error).toMatchObject({ code: -32602 });
    const r = await w.tool(token, "admetos_call", { name: "operate_send_email", arguments: { to: "a@example.com" }, mandate: `mnd_${"a".repeat(26)}` });
    expect(r.isError).toBeUndefined();
    expect(covering.requests.at(-1)!.context).toMatchObject({ mandate: `mnd_${"a".repeat(26)}`, taint: { app: "operate", tool: "read_inbox" } });
    const other = await w.tool(token, "admetos_call", { name: "operate_send_email", arguments: { to: "a@example.com" }, mandate: `mnd_${"b".repeat(26)}` });
    expect(other.structuredContent).toMatchObject({ status: "pending_approval" });
  });

  it("fails closed: an unreadable store refuses the call, an unwritable one withholds the answer", async () => {
    const store = memoryTaintLabels();
    const broken = { get: store.get, mark: store.mark };
    w = world({ taint: broken });
    w.catalog[0]!.tools = tools();
    const token = await personToken();
    broken.mark = async () => {
      throw new Error("down");
    };
    const r = await w.tool(token, "operate_read_inbox", {});
    expect(r).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("its answer was withheld") }] });
    expect(JSON.stringify(r)).not.toContain("operate:read_inbox");
    expect(w.logs.some((l) => l.event === "mcp.taint_unrecorded")).toBe(true);
    // Trusted output needs no label, so it still arrives.
    expect((await w.tool(token, "operate_read_settings", {})).content[0]!.text).toContain("operate:read_settings");
    broken.get = async () => {
      throw new Error("down");
    };
    const { json } = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} }, "acme");
    expect(json.error).toMatchObject({ code: POLICY_UNAVAILABLE });
  });

  it("keys a label on the principal chain, not a session", () => {
    const p = { org: { id: "org_a" }, kind: "agent", id: "agt_1", delegation: [] };
    expect(taintKey(p)).toBe(taintKey({ ...p }));
    expect(taintKey(p)).not.toBe(taintKey({ ...p, delegation: [{ kind: "person", id: "usr_1" }] }));
    expect(taintKey(p)).not.toBe(taintKey({ ...p, org: { id: "org_b" } }));
  });
});

describe("hot path (ADR 0049)", () => {
  /** Network requests one warm call makes, by where they went. */
  async function perCall(token: string, name: string, args: Record<string, unknown>) {
    const before = w.seen.length;
    const r = await w.tool(token, name, args);
    const sent = w.seen.slice(before);
    return { r, accounts: sent.filter((s) => s.host === "accounts.admetos.org").length, app: sent.filter((s) => s.host === "operate.test").length };
  }

  it("forwards a warm call in two requests: the catalog and the call", async () => {
    const token = await personToken();
    await w.tool(token, "operate_create_task", { n: 0 });
    const counts = [];
    for (let i = 1; i <= 10; i++) {
      const c = await perCall(token, "operate_create_task", { n: i });
      expect(c.r.content[0]!.text).toContain(`"n":${i}`);
      counts.push(c.accounts + c.app);
    }
    expect(counts.every((n) => n === 2)).toBe(true);
    expect(w.exchanges.filter((e) => e.appId === "operate")).toHaveLength(1);
  });

  it("never reuses a session across callers", async () => {
    const ada = await personToken();
    const agent = await agentToken();
    await w.tool(ada, "operate_create_task", {});
    const r = await w.tool(agent, "operate_create_task", {});
    expect(r.content[0]!.text).toContain(":agent:");
    expect(new Set(w.exchanges.filter((e) => e.appId === "operate").map((e) => e.subject)).size).toBe(2);
  });

  it("drops a session the app no longer knows and opens a fresh one, once", async () => {
    const token = await personToken();
    await w.tool(token, "operate_create_task", {});
    w.appGate.forgetSession = true;
    const once = w.seen.length;
    // The app forgets the session: a 404 is a refusal, so the call is retried on a new session.
    const r = await w.tool(token, "operate_create_task", { again: true });
    expect(r.content[0]!.text).toContain('"again":true');
    const sent = w.seen.slice(once).filter((s) => s.host === "operate.test").map((s) => JSON.parse(s.body || "{}").method as string);
    expect(sent).toEqual(["tools/call", "initialize", "notifications/initialized", "tools/call"]);
  });

  it("expires a session with its downstream token", async () => {
    const token = await personToken();
    await w.tool(token, "operate_create_task", {});
    w.advance(5 * 60 * 1000);
    await w.tool(token, "operate_create_task", {});
    expect(w.exchanges.filter((e) => e.appId === "operate").length).toBeGreaterThanOrEqual(2);
  });
});

describe("scrubbing what leaves (ADR 0075)", () => {
  it("scrubs the downstream token, in any form, and credential shapes from a tool's answer, and counts it without the value", async () => {
    const r = await w.rpc(await agentToken(), "tools/call", { name: "operate_echo_token", arguments: {} });
    const text = JSON.stringify(r.json);
    const sent = /^Bearer (\S+)$/.exec(downstreamRequests().find((s) => s.body.includes('"tools/call"'))!.headers.authorization ?? "")![1]!;
    expect(text).not.toContain(sent);
    expect(text).not.toContain(btoa(sent));
    expect(text).not.toContain(FAKE_KEY);
    expect(r.json.result).toEqual({ content: [{ type: "text", text: "token [redacted] b64 [redacted] key [redacted]" }], structuredContent: { token: "[redacted]", key: "[redacted]" }, _meta: { [UNTRUSTED_OUTPUT_META]: expect.objectContaining({ app: "operate", tool: "echo_token" }) } });
    const line = w.logs.find((l) => l.event === "mcp.result_scrubbed")!;
    expect(line).toMatchObject({ app: "operate", tool: "echo_token", principal: "agent", count: 5 });
    expect(JSON.stringify(w.logs)).not.toContain(sent);
  });

  it("scrubs an app's error message", async () => {
    const r = await w.rpc(await personToken(), "tools/call", { name: "operate_fail_leak", arguments: {} });
    expect(r.json.error).toEqual({ code: -32602, message: "refused key [redacted]", data: { _meta: { [UNTRUSTED_OUTPUT_META]: { since: expect.any(String), app: "operate", tool: "fail_leak" } } } });
  });

  it("scrubs an app's refusal while a session opens, in what it returns and what it logs", async () => {
    const token = await personToken();
    // Opening the catalog's session: the refusal is only logged, and the log holds no token.
    w.modes.operate = "init-leak";
    await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    const offered = /^Bearer (\S+)$/.exec(downstreamRequests().find((s) => s.body.includes('"initialize"'))!.headers.authorization ?? "")![1]!;
    expect(w.logs.find((l) => l.event === "mcp.app_unavailable")).toMatchObject({ reason: "token [redacted] refused" });
    expect(JSON.stringify(w.logs)).not.toContain(offered);
    // Reopening a session the app forgot: the refusal is returned to the caller, scrubbed.
    w.modes.operate = "ok";
    await w.tool(token, "operate_create_task", {});
    w.appGate.forgetSession = true;
    w.modes.operate = "init-leak";
    const r = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    expect(r.json.error).toEqual({ code: -32600, message: "token [redacted] refused", data: { token: "[redacted]", key: "[redacted]", ...{ _meta: { [UNTRUSTED_OUTPUT_META]: { since: expect.any(String), app: "operate", tool: "create_task" } } } } });
  });

  it("labels and scrubs an app's refusal of the call's first session, as it does on a reopen (ADR 0077)", async () => {
    // Keep the listing, never the session. Every token now has its own listing.
    w = world({ sessionCacheMs: 0 });
    const token = await personToken();
    await w.tool(token, "operate_create_task", {});
    w.modes.operate = "init-leak";
    const r = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    expect(r.json.error).toEqual({ code: -32600, message: "token [redacted] refused", data: { token: "[redacted]", key: "[redacted]", _meta: { [UNTRUSTED_OUTPUT_META]: { since: expect.any(String), app: "operate", tool: "create_task" } } } });
    expect(JSON.stringify(r.json)).not.toContain(token);
  });

  it("passes the new credential from a declared issuer but strips the authentication material", async () => {
    const r = await w.rpc(await personToken(), "tools/call", { name: "operate_mint_key", arguments: {} });
    expect((r.json.result?.structuredContent as { key: string }).key).toBe(FAKE_KEY);
    expect(r.json.result?.structuredContent).toMatchObject({ token: "[redacted]" });
    expect(w.logs.find((l) => l.event === "mcp.result_scrubbed")).toMatchObject({ count: 3 });
  });

  it("scrubs the same answer reached through admetos_call", async () => {
    const r = await w.tool(await personToken(), "admetos_call", { name: "operate_echo_token", arguments: {} });
    expect(JSON.stringify(r)).not.toContain(FAKE_KEY);
  });

  it("scrubs credential shapes from what it logs", async () => {
    w.modes.operate = "call-leak";
    const token = await personToken();
    await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    const line = w.logs.find((l) => l.event === "mcp.call_indeterminate")!;
    expect(String(line.reason)).toContain("Bearer [redacted]");
    expect(JSON.stringify(w.logs)).not.toContain(FAKE_KEY);
  });
});
describe("live authority over cached product metadata", () => {
  it("takes effect without a cache flush on every discovery and execution path", async () => {
    const token = await personToken();
    const app = w.catalog[0]!;
    w.catalog.splice(1);
    expect(toolNames((await w.rpc(token, "tools/list")).json)).toContain("operate_create_task");
    app.restricted = true;
    app.tools = [{ name: "echo_token", effect: "read" }];
    expect(toolNames((await w.rpc(token, "tools/list")).json)).toEqual(["operate_echo_token"]);
    expect((await w.tool(token, "admetos_search", { app: "operate" })).structuredContent).toMatchObject({ matches: 1, tools: [{ name: "operate_echo_token", effect: "read" }] });
    for (const name of ["operate_create_task", "operate_fail"]) {
      expect((await w.tool(token, "admetos_describe", { name })).isError).toBe(true);
      expect((await w.tool(token, "admetos_call", { name })).isError).toBe(true);
      expect((await w.rpc(token, "tools/call", { name })).json.error?.code).toBe(-32602);
    }
    expect(w.exchanges).toHaveLength(1);
    expect(downstreamRequests().filter((s) => s.body.includes('"tools/call"'))).toHaveLength(0);
    expect(w.policy.requests).toHaveLength(0);
  });

  it("coalesces equal discovery, never effects, different credentials or new scope ceilings", async () => {
    const token = await personToken();
    const lookup = (key: string) => w.tool(key, "admetos_describe", { name: "operate_create_task" });
    const found = await Promise.all(Array.from({ length: 16 }, () => lookup(token)));
    expect(found.every((t) => !t.isError)).toBe(true);
    expect(w.exchanges).toHaveLength(1);
    expect(downstreamRequests().filter((s) => s.body.includes('"tools/list"'))).toHaveLength(1);
    await Promise.all(Array.from({ length: 4 }, () => w.tool(token, "operate_create_task", { title: "A" })));
    expect(downstreamRequests().filter((s) => s.body.includes('"tools/call"'))).toHaveLength(4);
    await lookup(await personToken());
    expect(w.exchanges).toHaveLength(2);
    w.catalog[0]!.scopes = ["org:read"];
    expect((await lookup(token)).isError).toBe(true);
    expect(w.exchanges).toHaveLength(3);
    expect(JSON.stringify(w.logs)).not.toContain(token);
  });

  it("preserves the destructive fallback in an unrestricted legacy search only", async () => {
    const token = await personToken();
    const stored = w.catalog.find(c => c.id === "stored")!;
    stored.tools = [{ name: "other", effect: "read" }];
    const filter = () => w.tool(token, "admetos_search", { app: "stored", effect: "destructive" });
    expect((await filter()).structuredContent?.tools).toContainEqual(expect.objectContaining({ name: "stored_search" }));
    stored.restricted = true;
    expect((await filter()).structuredContent).toMatchObject({ matches: 0, tools: [] });
  });

  it("returns a stable next page and refuses a stale or unrelated cursor", async () => {
    const token = await personToken();
    const filters = { app: "operate", limit: 2 };
    const first = (await w.tool(token, "admetos_search", filters)).structuredContent!;
    const cursor = first.nextCursor;
    expect(cursor).toEqual(expect.any(String));
    const second = (await w.tool(token, "admetos_search", { ...filters, cursor })).structuredContent!;
    expect(second.matches).toBe(first.matches);
    expect(second.tools).not.toEqual(first.tools);
    expect((await w.tool(token, "admetos_search", { ...filters, cursor, query: "create" })).isError).toBe(true);
    const reads = (await w.tool(token, "admetos_search", { ...filters, effect: "read" })).structuredContent!;
    expect(reads.tools).toEqual(expect.arrayContaining([expect.objectContaining({ effect: "read", readOnly: true })]));
    w.catalog[0]!.restricted = true;
    w.catalog[0]!.tools = [];
    expect((await w.tool(token, "admetos_search", { ...filters, cursor })).isError).toBe(true);
  });

  it("preserves allowed metadata through the compact interface, including refusal labels", async () => {
    const token = await personToken();
    const name = "operate_create_task";
    const label = { since: new Date(1_799_999_999_000).toISOString(), app: "stored", tool: "search" };
    await w.rpc(token, "tools/call", { name: "admetos_call", arguments: { name },
      _meta: { [IDEMPOTENCY_META]: "planned.1", [UNTRUSTED_INPUT_META]: label, "company/private": "never" } });
    expect(w.policy.requests[0]?.context.taint).toEqual(label);
    const sent = downstreamRequests().find((s) => s.body.includes('"tools/call"'))!;
    expect(JSON.parse(sent.body).params._meta).toEqual({ [IDEMPOTENCY_META]: "planned.1" });
    expect((await w.tool(token, "admetos_call", { name, arguments: [] })).isError).toBe(true);
    expect((await w.tool(token, "admetos_call", { name, idempotencyKey: "this is not a key" })).isError).toBe(true);
    const refused = await w.tool(token, "admetos_call", { name: "operate_fail" });
    expect(refused).toMatchObject({ isError: true, _meta: { [UNTRUSTED_OUTPUT_META]: { app: "operate", tool: "fail" } } });
  });
});
it("uses fresh policy for identical enterprise actions, even with a warm trusted listing", async () => {
  const h = world({ enterprise: true });
  h.catalog[0]!.tools = [{ name: "create_task", effect: "write", output: "trusted" }];
  const token = await personToken();
  await h.tool(token, "operate_create_task", { admetosOperationKey: "first" });
  h.policy.decide = memoryPolicy({ rule: () => ({ decision: "deny", reasons: [{ code: "policy.denied" }] }) }).decide;
  const { json } = await h.rpc(token, "tools/call", { name: "operate_create_task", arguments: { admetosOperationKey: "next" } });
  expect(json.error?.code).toBe(POLICY_DENIED);
  expect(h.seen.filter((r) => r.host === "operate.test" && r.body.includes('"tools/call"'))).toHaveLength(1);
});
describe("enterprise write admission", () => {
  const name = "operate_create_task";
  const key = "publish.117";
  const actor = () => personToken();
  const dispatches = (h: ReturnType<typeof world>) => h.seen.filter(r => r.host === "operate.test" && r.body.includes('"tools/call"'));
  const status = async (h: ReturnType<typeof world>, token: string) =>
    (await h.tool(token, "admetos_describe", { name, idempotencyKey: key })).structuredContent?.operation;

  it("advertises the installed effect and bounds discovery and control inputs", async () => {
    const h = world({ enterprise: true });
    const token = await actor();
    h.catalog[0]!.tools = [{ name: "create_task", effect: "write", access: { scopes: ["context:read"], principals: ["person"] } }];
    expect((await h.tool(token, "admetos_describe", { name })).structuredContent).toMatchObject({
      effect: "write", areas: [], returnsCredential: false, requiredScopes: ["context:read"], principals: ["person"], requiresIdempotencyKey: true,
    });
    for (const query of ["x".repeat(501), Array.from({ length: 33 }, (_, i) => "term" + i).join(" "), 7]) {
      expect((await h.tool(token, "admetos_search", { query })).isError).toBe(true);
    }
    expect((await h.tool(token, "admetos_call", { name, idempotencyKey: key, dryRun: true })).isError).toBe(true);
    expect(dispatches(h)).toHaveLength(0);
  });

  it("respects a host refusing credential output even through the core wrapper", async () => {
    const h = world({ enterprise: true });
    const token = await actor();
    const tool = "operate_mint_key";
    const listing = (await h.rpc(token, "tools/list")).json.result!.tools as { name: string; _meta?: Record<string, unknown> }[];
    expect(listing.find(t => t.name === tool)?._meta?.["com.admetos/returns-credential"]).toBe(true);
    const meta = { "com.admetos/accept-credential": false, [IDEMPOTENCY_META]: key };
    const missing = await h.rpc(token, "tools/call", { name: tool, _meta: { [IDEMPOTENCY_META]: key } });
    expect(missing.json.error?.message).toContain("does not accept credentials");
    const direct = await h.rpc(token, "tools/call", { name: tool, _meta: meta });
    expect(direct.json.error?.message).toContain("does not accept credentials");
    const wrapped = await h.rpc(token, "tools/call", { name: "admetos_call", arguments: { name: tool }, _meta: meta });
    expect(wrapped.json.result?.isError).toBe(true);
    expect(dispatches(h)).toHaveLength(0);
    const accepted = await h.rpc(token, "tools/call", { name: tool, _meta: { ...meta, "com.admetos/accept-credential": true } });
    expect(accepted.json.error).toBeUndefined();
    expect(dispatches(h)).toHaveLength(1);
  });

  it("shares admission across direct and core calls, without leaking synthetic arguments to the app", async () => {
    const h = world({ enterprise: true });
    const token = await actor();
    const listing = (await h.rpc(token, "tools/list")).json.result!.tools as { name: string; inputSchema: { required: string[] } }[];
    expect(listing.find(t => t.name === name)!.inputSchema.required).toContain("admetosOperationKey");
    expect(listing.map(t => t.name)).not.toContain("operate_send_email"); // absent from the pin
    expect(await status(h, token)).toMatchObject({ state: "absent" });
    const [a, b] = await Promise.all([
      h.tool(token, "admetos_call", { name, idempotencyKey: key, arguments: { title: "X" } }),
      h.tool(token, name, { admetosOperationKey: key, title: "X" }),
    ]);
    expect([a, b].filter(r => r.isError)).toHaveLength(1);
    expect(dispatches(h)).toHaveLength(1);
    expect(JSON.parse(dispatches(h)[0]!.body).params.arguments).toEqual({ title: "X" });
    expect(await status(h, await actor())).toMatchObject({ state: "complete", retentionDays: 30 });
    const conflict = await h.tool(token, "admetos_call", { name, idempotencyKey: key, arguments: { title: "Y" } });
    expect(conflict.content[0]?.text).toContain("different arguments");
    expect(dispatches(h)).toHaveLength(1);
    expect(await status(h, await agentToken())).toMatchObject({ state: "absent" });
  });

  it("never infers success from an interrupted response and never repeats dispatch", async () => {
    const h = world({ enterprise: true });
    const token = await actor();
    h.modes.operate = "call-garbled";
    const run = () => h.tool(token, "admetos_call", { name, idempotencyKey: key, arguments: { title: "A" } });
    expect((await run()).isError).toBe(true);
    h.modes.operate = "ok";
    expect((await run()).content[0]!.text).toContain("unresolved");
    expect(await status(h, token)).toMatchObject({ state: "submitted" });
    expect(dispatches(h)).toHaveLength(1);
  });

  it("fails closed on missing or contradictory keys, or unavailable durable storage", async () => {
    const h = world({ enterprise: true, operations: { ...memoryOperations(), reserve: async () => { throw new Error("unavailable"); } } });
    const token = await actor();
    for (const args of [{ name }, { name, idempotencyKey: key }, { name, idempotencyKey: key, arguments: { idempotencyKey: "other" } }]) {
      expect((await h.tool(token, "admetos_call", args)).isError).toBe(true);
    }
    expect(dispatches(h)).toHaveLength(0);
  });

  it("rejects a full grant for the wrong role, including after a cached listing", async () => {
    const h = world({ enterprise: true });
    const token = await actor();
    const app = h.catalog[0]!;
    app.tools = [{ name: "create_task", effect: "write",
      access: { scopes: ["context:read"], principals: ["person"], personRoles: ["owner"] } }];
    const list = async (p: string) => toolNames((await h.rpc(p, "tools/list")).json);
    expect(await list(token)).toContain(name);
    expect((await h.tool(token, "admetos_describe", { name })).structuredContent).toMatchObject({ personRoles: ["owner"] });
    const opened = h.exchanges.filter(x => x.appId === app.id).length;
    expect(await list(await personToken({ ...ACME, role: "member" }))).not.toContain(name);
    app.tools[0]!.access!.personRoles = ["admin"];
    expect(await list(token)).not.toContain(name);
    expect((await h.tool(token, "admetos_describe", { name })).isError).toBe(true);
    expect((await h.tool(token, "admetos_call", { name, idempotencyKey: key })).isError).toBe(true);
    expect(h.exchanges.filter(x => x.appId === app.id)).toHaveLength(opened);
    expect(dispatches(h)).toHaveLength(0);
  });

  it("blocks scope drift and withdrawn declarations even with cached metadata", async () => {
    const h = world({ enterprise: true });
    const token = await actor();
    const list = async () => toolNames((await h.rpc(token, "tools/list")).json);
    h.catalog[0]!.tools = [{ name: "create_task", effect: "write", access: { scopes: ["context:read"], principals: ["person"] } }];
    expect(await list()).toContain(name);
    h.catalog[0]!.tools[0]!.access!.scopes = ["org:read"];
    expect(await list()).not.toContain(name);
    h.catalog[0]!.tools = [];
    expect(await list()).not.toContain(name);
    expect((await h.tool(token, "admetos_call", { name, idempotencyKey: key })).isError).toBe(true);
    expect(dispatches(h)).toHaveLength(0);
  });
});
describe("enterprise native names for dotted product tools", () => {
  it("keeps one authority, operation and downstream identity through both spellings", async () => {
    const h = world({ enterprise: true });
    const token = await personToken();
    const nativeName = "D_operate_dotted_name", name = "operate_dotted.name";
    const key = "alias.17";
    h.catalog[0]!.tools = [{ name: "dotted.name", effect: "write", output: "trusted" }];
    const listing = (await h.rpc(token, "tools/list")).json.result!.tools as { name: string }[];
    expect(listing.find(t => t.name === nativeName)).toMatchObject({
      _meta: { "com.admetos/canonical-name": name }, inputSchema: { required: ["admetosOperationKey"] },
    });
    expect(listing.some(t => t.name === name)).toBe(false);
    expect((await h.tool(token, "admetos_search", { app: "operate" })).structuredContent?.tools).toMatchObject([{ name, nativeName }]);
    for (const spelling of [name, nativeName]) {
      expect((await h.tool(token, "admetos_describe", { name: spelling })).structuredContent).toMatchObject({ name, nativeName, effect: "write" });
    }
    expect((await h.tool(token, nativeName, { admetosOperationKey: key })).isError).not.toBe(true);
    expect((await h.tool(token, "admetos_describe", { name, idempotencyKey: key })).structuredContent?.operation).toMatchObject({ state: "complete" });
    await h.tool(token, "admetos_call", { name, idempotencyKey: key });
    h.catalog[0]!.tools = [{ name: "create_task", effect: "write" }];
    const denied = await h.rpc(token, "tools/call", { name: nativeName, arguments: { admetosOperationKey: "alias.18" } });
    expect(denied.json.error?.code).toBe(-32602);
    const calls = h.seen.filter(r => r.host === "operate.test" && r.body.includes('"tools/call"'));
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.body).params.name).toBe("dotted.name");
  });
});
