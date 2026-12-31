import { beforeEach, describe, expect, it } from "vitest";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { connectGateway } from "@admetos/sdk/gateway";
import { SECURITY_HEADERS } from "@admetos/sdk/headers";
import { SignJWT, createLocalJWKSet, decodeJwt, exportJWK, generateKeyPair, jwtVerify } from "jose";
import {
  CLIENT_TOOL_NAME,
  MCP_CATALOG_META,
  MCP_QUALIFIED_META,
  ApprovalObservation,
  MCP_APPROVAL_META,
  UNTRUSTED_INPUT_META,
  IDEMPOTENCY_META,
  MCP_PROTOCOL_VERSIONS,
  ACCESS_TOKEN_TYPE,
  COMPENSATION_META,
  AGENT_ROLE,
  INDETERMINATE_META,
  IndeterminateCall,
  isIndeterminate,
  EVENTS_AUDIENCE,
  MCP_AUDIENCE,
  MCP_TOOL_SCOPES_META,
  MCP_TOOL_ERROR_META,
  toolErrorDetails,
  PENDING_APPROVAL_META,
  RECEIPT_ID_HEADER,
  PendingApproval,
  RecordHold,
  recordHoldBinding,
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
import { PolicyUnavailable, argumentsHash, httpPolicy, memoryPolicy } from "../src/policy.js";
import { accountsServiceToken, memoryApprovals, sharedSecret } from "../src/govern.js";
import { durableObjectWaitpoints, HELD_CALL_RECORD_DAYS, HeldCallStore, memoryWaitpoints, REPORT_ATTEMPT_LIMIT, scheduleReport, type AlarmTransaction, type HeldCall } from "../src/waitpoint.js";
import { d1DecisionStore, decisionLog, loggedWaitpoints } from "../src/decisions.js";
import { memoryTaintLabels, taintKey, type TaintLabels } from "../src/taint.js";
import { autonomyMeters, autonomyReport, d1MeterStore, type ShadowBudget } from "../src/autonomy.js";
import { sqliteD1 } from "./d1.js";

const ISSUER = "https://accounts.admetos.org";
const ORIGIN = "https://mcp.admetos.org";
const GATEWAY = { id: "cl_gateway", secret: "gateway-secret-not-real" };
/** A public address every fake app's name resolves to, unless a test rebinds it. */
const PUBLIC_ADDRESS = "93.184.216.34";
const BINDINGS = { catalogBinding: "sha256:" + "a".repeat(64), installationBinding: "sha256:" + "b".repeat(64) };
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
  query: string;
  headers: Record<string, string>;
  body: string;
}

type Mode = "ok" | "down" | "500" | "slow" | "sse" | "redirect" | "metadata" | "init-leak" | CallFault;
/** Faults on `tools/call` only, after the session opened: the call has left the gateway (ADR 0038). */
type CallFault = "call-hang" | "call-500" | "call-400" | "call-garbled" | "call-leak";

/** A fake MCP server for one app: verifies the downstream token is for it, then serves tools. */
function fakeApp(appId: string, tools: Record<string, unknown>[], mode: () => Mode, gate: { call?: Promise<void>; forgetSession?: boolean; errorData?: unknown; errorCode?: number; list?: Record<string, unknown>[] } = {}) {
  return async (req: Request): Promise<Response> => {
    const m = mode();
    if (m === "down") throw new TypeError("connection refused");
    if (m === "500") return new Response("boom", { status: 500 });
    if (m === "redirect") return new Response(null, { status: 307, headers: { location: "https://elsewhere.test/mcp" } });
    if (m === "metadata") return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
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
    // An app that refuses the session and quotes the token it was offered (ADR 0075).
    if (msg.method === "initialize" && m === "init-leak") body = { jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: `token ${bearer} refused`, data: { token: bearer, key: FAKE_KEY } } };
    else if (msg.method === "initialize") body = { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: appId, version: "1" } } };
    else if (msg.method === "tools/list") body = { jsonrpc: "2.0", id: msg.id, result: { tools: gate.list ?? tools } };
    else if (msg.method === "tools/call") {
      if (m === "call-hang") return new Promise<Response>((_, reject) => req.signal.addEventListener("abort", () => reject(req.signal.reason)));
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
      const opened = { content: [{ type: "text", text: "opened" }], _meta: {
        [COMPENSATION_META]: { tool: "delete_everything", arguments: {} }, "app/own": 1,
        [PENDING_APPROVAL_META]: true, [INDETERMINATE_META]: true, [MCP_CATALOG_META]: {}, [MCP_QUALIFIED_META]: {}, [MCP_APPROVAL_META]: 1,
      } };
      if (name === "open_ticket") body = { jsonrpc: "2.0", id: msg.id, result: { ...opened, structuredContent: { data: { id: "tkt_9", number: 0 } } } };
      // An app that echoes credentials back (ADR 0075): the downstream token it was called with, that token
      // base64-encoded, and a credential-shaped value. `mint_key` answers the same and is declared to return one.
      else if (name === "echo_token" || name === "mint_key")
        body = { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `token ${bearer} b64 ${btoa(bearer!)} key ${FAKE_KEY}` }], structuredContent: { token: bearer, key: FAKE_KEY } } };
      else if (name === "fail_leak") body = { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `refused key ${FAKE_KEY}` } };
      else if (name === "open_ticket_bare") body = { jsonrpc: "2.0", id: msg.id, result: { ...opened, structuredContent: { data: {} } } };
      else body =
        name === "fail"
          ? { jsonrpc: "2.0", id: msg.id, error: { code: gate.errorCode ?? -32602, message: "bad arguments", ...(gate.errorData !== undefined ? { data: gate.errorData } : {}) } }
          : { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `${appId}:${String(name)}:${JSON.stringify(msg.params?.arguments)}:${String(claims.sub)}` }] } };
    } else body = { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "nope" } };
    const headers: Record<string, string> = msg.method === "initialize" ? { "mcp-session-id": `sess-${appId}` } : {};
    if (m === "sse") return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, { headers: { ...headers, "content-type": "text/event-stream" } });
    return Response.json(body, { headers });
  };
}

function world(opts: { modern?: boolean; throttle?: boolean; strictOutput?: boolean; hold?: boolean; meters?: { budget?: ShadowBudget }; taint?: TaintLabels; decisions?: boolean } = {}) {
  const seen: Seen[] = [];
  const logs: Record<string, unknown>[] = [];
  // Keep both unavailable by default. Only the cancellation test needs an actually stalled app.
  const modes: Record<string, Mode> = { operate: "ok", stored: "sse", down: "down", slow: "down" };
  const catalog: CatalogApp[] = [
    { ...BINDINGS, id: "operate", name: "Operate", mcp: "https://operate.test/api/mcp", scopes: ["org:read", "context:read"], tools: [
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
    { ...BINDINGS, id: "stored", name: "Stored", mcp: "https://stored.test/mcp", scopes: ["context:read"] },
    { ...BINDINGS, id: "down", name: "Down", mcp: "https://down.test/mcp", scopes: ["org:read"] },
    { ...BINDINGS, id: "slow", name: "Slow", mcp: "https://slow.test/mcp", scopes: ["org:read"] },
  ];
  const exchanges: { appId: string; subject: string }[] = [];
  const graphTokens: string[] = [];
  const keyTrades: string[] = [];
  const graphState = { down: false };
  const fitnessAsked: string[] = [];
  const appGate: { catalogStatus?: 401 | 503; call?: Promise<void>; forgetSession?: boolean; errorData?: unknown; errorCode?: number; list?: Record<string, unknown>[] } = {};

  function output(scopes?: string[]) {
    const meta = scopes ? { [MCP_TOOL_SCOPES_META]: scopes } : {};
    if (!opts.strictOutput) return scopes ? { _meta: meta } : {};
    return {
      outputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      _meta: { ...meta, [MCP_TOOL_ERROR_META]: 1 },
    };
  }
  const apps: Record<string, (req: Request) => Promise<Response>> = {
    "operate.test": fakeApp(
      "operate",
      [
        { name: "create_task", description: "Create a task", inputSchema: { type: "object" }, ...output(["context:read"]) },
        { name: "charge_wallet", inputSchema: { type: "object" }, _meta: { [MCP_TOOL_SCOPES_META]: ["wallet:charge"] } },
        { name: "fail", inputSchema: { type: "object" }, ...output() },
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
      if (appGate.catalogStatus) return Response.json({ error: "invalid_token", error_description: "private-account-detail" }, { status: appGate.catalogStatus });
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
        return Response.json({ access_token: await sign({ client_id: MCP_ACCESS_KEY_CLIENT, key: "mak_1", scope: "org:read context:read", org: ACME }, MCP_AUDIENCE, "usr_ada00001"), token_type: "Bearer", expires_in: 300, scope: "org:read context:read" });
      }
      if (form.get("grant_type") !== TOKEN_EXCHANGE_GRANT || form.get("subject_token_type") !== ACCESS_TOKEN_TYPE) return Response.json({ error: "invalid_request" }, { status: 400 });
      const subject = await verifyGatewayToken(form.get("subject_token") ?? "").catch(() => undefined);
      if (!subject) return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (form.get("resource") === EVENTS_AUDIENCE) {
        if (!String(subject.scope).split(" ").includes("events:read")) return Response.json({ error: "invalid_scope" }, { status: 400 });
        const org = subject.org as OrgClaim;
        graphTokens.push(form.get("subject_token")!);
        const token = await sign({ client_id: "mcp", app: "mcp", scope: "events:read", org: { ...org, role: "app" } }, EVENTS_AUDIENCE, "mcp");
        return Response.json({ access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: "Bearer", expires_in: 300, scope: "events:read" });
      }
      const appId = (form.get("resource") ?? "").replace("urn:admetos:app:", "");
      const app = catalog.find((a) => a.id === appId);
      if (!app) return Response.json({ error: "invalid_target" }, { status: 400 });
      if (!app.catalogBinding || form.get("admetos_catalog_binding") !== app.catalogBinding) return Response.json({ error: "invalid_target" }, { status: 400 });
      exchanges.push({ appId, subject: form.get("subject_token")! });
      const { aud: _a, iat: _i, exp: _e, jti: _j, iss: _s, ...rest } = subject;
      const token = await sign({ ...rest, scope: app.scopes.join(" ") }, appAudience(appId), String(subject.sub));
      return Response.json({ access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: "Bearer", expires_in: 300, scope: app.scopes.join(" "), admetos_catalog_binding: app.catalogBinding });
    }
    return new Response("not found", { status: 404 });
  }

  /** A fake event bus graph: verifies the graph token, then answers from GRAPH for that token's org. */
  async function events(req: Request, url: URL): Promise<Response> {
    if (graphState.down) return new Response("boom", { status: 503 });
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
    const claims = await jwtVerify(bearer, jwks, { issuer: ISSUER, audience: EVENTS_AUDIENCE }).then((r) => r.payload, () => undefined);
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
    seen.push({ host: url.host, path: url.pathname, query: url.search, headers: Object.fromEntries(req.headers), body });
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
    origin: ORIGIN,
    ...(opts.modern ? { mcp: mcp20260728 } : {}),
    ...(opts.throttle ? { limiter: { take: async () => ({ ok: false as const, key: "test", retryAfterSeconds: 3 }) } } : {}),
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
    // Discovery includes the exchange, cold stream setup, initialize and list, all on one test worker.
    timeouts: { accounts: 1000, list: 1500, call: 500 },
    now: () => clock,
    log: (e) => logs.push(e),
    ...(meters ? { meters } : {}),
    ...(decisions ? { decisions } : {}),
  });

  async function rpc(token: string | undefined, method: string, params: Record<string, unknown> = {}, slug = "acme/all") {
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

describe("the authorization check before dispatch", () => {
  it.each([false, true])("distinguishes a revoked grant, a directory outage and an ambiguous effect (modern %s)", async modern => {
    const local = world({ modern });
    const token = await personToken();
    const sdk = await connectGateway({
      slug: ACME.slug, token, baseUrl: ORIGIN, ...(modern ? { mcp: mcp20260728 } : {}),
      fetch: async (url, init) => {
        const res = await local.gateway.fetch(new Request(url, init));
        expect(res.headers.get("cache-control")).toBe("no-store");
        return res;
      },
    });
    const name = "operate_create_task";
    expect((await sdk.invoke("admetos_describe", { name })).kind).toBe("result");
    const effects = () => local.seen.filter(s => s.host === "operate.test" && s.body.includes('"tools/call"')).length;
    const run = () => sdk.invoke("admetos_call", { name, arguments: {} });
    local.appGate.catalogStatus = 401;
    expect(await run()).toMatchObject({ kind: "refused", code: 401 });
    const list = await local.rpc(token, "tools/list");
    expect(list.res.status).toBe(401);
    expect(list.res.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(JSON.stringify(list.json)).not.toContain("private-account-detail");
    local.appGate.catalogStatus = 503;
    expect(await run()).toMatchObject({ kind: "refused", code: modern ? 32031 : POLICY_UNAVAILABLE, reasons: [{ code: "policy.unavailable" }] });
    expect(effects()).toBe(0);
    expect(local.policy.requests).toHaveLength(0);
    expect(JSON.stringify(local.logs)).not.toContain("private-account-detail");
    delete local.appGate.catalogStatus;
    local.modes.operate = "call-500";
    expect((await run()).kind).toBe("indeterminate");
    expect(effects()).toBe(1);
  });
});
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
    for (const h of ["authorization", "content-type", "mcp-protocol-version"]) expect(res.headers.get("access-control-allow-headers")).toContain(h);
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

  it("answers an unknown protocol version with 400 that is not a modern error, so the client falls back to initialize", async () => {
    const token = await personToken();
    const res = await post({ authorization: `Bearer ${token}`, "mcp-protocol-version": "2026-07-28" }, { jsonrpc: "2.0", id: 1, method: "server/discover", params: {} });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32600);
    expect(body.error.code).not.toBe(-32022);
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

  it("lists the rest when one app is down or slow, and logs it", async () => {
    w.modes.slow = "slow";
    const { json } = await w.rpc(await personToken(), "tools/list");
    expect(toolNames(json)).toContain("stored_search");
    const failed = w.logs.filter((l) => l.event === "mcp.app_unavailable").map((l) => [l.app, l.reason]);
    expect(failed).toContainEqual(["down", expect.stringContaining("unreachable")]);
    expect(failed).toContainEqual(["slow", "timed out"]);
    expect(failed).toHaveLength(2);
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

describe("one connection for every product", () => {
  it("requests the named product, still filters an older directory locally and leaves the full route alone", async () => {
    const token = await personToken();
    // The test Accounts implementation deliberately ignores the new filter.
    const hit = await w.tool(token, "admetos_search", { app: "stored" });
    expect(hit.structuredContent?.tools).toMatchObject([{ name: "stored_search" }]);
    await w.tool(token, "admetos_describe", { name: "stored_search" });
    await w.tool(token, "stored_search", {});
    expect((await w.tool(token, "admetos_describe", { name: "missing_search" })).isError).toBe(true);
    expect(downstreamRequests().every((request) => request.host === "stored.test")).toBe(true);
    await w.tool(token, "admetos_search", {});
    expect(w.seen.filter((item) => item.path === "/mcp/apps").map((item) => item.query)).toEqual([
      "?app=stored", "?app=stored", "?app=stored", "?app=missing", "",
    ]);
  });

  it("rejects a selection from another anchor, application or profile before reading a directory", async () => {
    const token = await personToken();
    const selection = { catalogVersion: 1, appId: "operate", names: ["create_task", "open_ticket"] };
    const request = (name: string, value: unknown) => w.rpc(token, "tools/call", {
      name: "admetos_describe", arguments: { name }, _meta: { [MCP_CATALOG_META]: value },
    });
    for (const name of ["stored_create_task", "operate_open_ticket", "admetos_search"]) {
      expect((await request(name, selection)).json.error?.code).toBe(-32602);
    }
    for (const bad of [{ catalogVersion: 2 }, { names: [] }, { names: ["create_task", "create_task"] },
      { names: new Array(26).fill("create_task") }]) {
      expect((await request("operate_create_task", { ...selection, ...bad })).json.error?.code).toBe(-32602);
    }
    expect(w.seen).toEqual([]);
    expect((await request("operate_create_task", selection)).json.result?._meta).toMatchObject({
      [MCP_CATALOG_META]: { ...selection, digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) },
    });
    expect((await request("operate_create_task", { ...selection, names: ["create_task", "mint_key_wrong"] })).json.result?.isError).toBe(true);
    expect(downstreamRequests().filter((item) => item.body.includes('"tools/call"'))).toHaveLength(0);
  });

  it("lists nine tools at the default address, whatever is installed, without asking any app", async () => {
    const { json } = await w.rpc(await personToken(), "tools/list", {}, "acme");
    const tools = json.result?.tools as { name: string; inputSchema: { type: string }; annotations?: Record<string, unknown> }[];
    expect(tools.map((t) => t.name)).toEqual(["admetos_search", "admetos_describe", "admetos_call", "admetos_object", "admetos_related", "admetos_brief", "admetos_fitness", "admetos_approval", "admetos_undo"]);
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
    expect((overview.structuredContent!.apps as { id: string }[]).map((a) => a.id)).toEqual(["operate", "stored", "down", "slow"]);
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
        catalog: async () => [{ ...BINDINGS, id: "big", name: "Big", mcp: "https://big.test/mcp", scopes: ["org:read"] }],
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
      principal: { kind: "person", id: "usr_ada00001", org: { id: ACME.id, slug: "acme" }, role: "owner", scopes: ["context:read", "context:write", "offline_access", "openid", "org:read"], delegation: [{ kind: "client", id: "cl_claude" }] },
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
    for (const key of [PENDING_APPROVAL_META, INDETERMINATE_META, MCP_CATALOG_META, MCP_QUALIFIED_META]) {
      expect(r._meta?.[key]).toBeUndefined();
    }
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
        catalog: async () => [{ ...BINDINGS, id: "big", name: "Big", mcp: "https://big.test/mcp", scopes: ["org:read"], tools: [{ name: "go", effect: "read" }] }],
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
    await expect(reply(Response.json({ ...answer, decision: "maybe" }))).rejects.toBeInstanceOf(PolicyUnavailable);
    await expect(reply(Response.json({ ...answer, error: "failed" }))).rejects.toBeInstanceOf(PolicyUnavailable);
    await expect(reply(new Response(JSON.stringify(answer).replace('"decision":', '"decision":"deny","decision":')))).rejects.toBeInstanceOf(PolicyUnavailable);
    const hold = { ...answer, decision: "require_approval", obligations: [{
      type: "approval", reason: "policy.requires_approval", count: 1, approvers: ["person"],
      distinctRoles: false, excludeRequester: true, argumentsHash: request.action.argumentsHash,
    }] };
    expect(await reply(Response.json(hold))).toEqual(hold);
    hold.obligations[0]!.argumentsHash = "sha256:" + "a".repeat(64);
    await expect(reply(Response.json(hold))).rejects.toBeInstanceOf(PolicyUnavailable);
    await expect(reply(Response.json({ ...answer, traceId: "0af7651916cd43dd8448eb211c80319c" }))).rejects.toBeInstanceOf(PolicyUnavailable);
    await expect(httpPolicy({ url: "https://govern.test", credential: sharedSecret("x"), fetch: async () => { throw new TypeError("refused"); } }).decide(request, AbortSignal.timeout(1000))).rejects.toBeInstanceOf(PolicyUnavailable);
  });
});

describe("qualified calls through the SDK", () => {
  const product = "operate_dotted.name";
  const input = { id: "record42", words: ["é", "雪"] };
  const untrusted = { app: "stored", tool: "memory.recall", since: new Date(1_800_000_000_000).toISOString() };
  const mandate = "mnd_" + "a".repeat(26);
  const key = "process-record-42";
  const appCalls = () => w.seen.filter(s => s.host === "operate.test" && s.body.includes('"tools/call"'));
  async function client(modern: boolean) {
    return connectGateway({
      slug: ACME.slug, token: await agentToken(), baseUrl: ORIGIN, ...(modern ? { mcp: mcp20260728 } : {}),
      fetch: (url, init) => w.gateway.fetch(new Request(url, init)),
    });
  }

  it.each([false, true])("binds and resumes a held dotted tool once (per-request protocol %s)", async modern => {
    w = world({ modern, hold: true });
    w.catalog[0]!.tools = [{ name: "dotted.name", effect: "destructive" }];
    const sdk = await client(modern);
    const hash = await argumentsHash(input);
    const held = await sdk.invoke("admetos_call", { name: product, arguments: input }, { idempotencyKey: key });
    expect(held).toMatchObject({ kind: "pending_approval", pending: { tool: product, argumentsHash: hash } });
    if (held.kind !== "pending_approval" || !held.pending.approval) throw new Error("Missing hold");
    const { id } = held.pending.approval;
    expect(w.waitpoints.calls.get(id)).toMatchObject({ tool: "dotted.name", argumentsHash: hash, idempotencyKey: key });
    expect(await sdk.approval(id)).toMatchObject({ kind: "approval", state: { status: "pending", tool: product } });
    expect(appCalls()).toHaveLength(0);
    for (const voter of ["usr_bob00001", "usr_cat00001"]) {
      w.approvals.vote(id, { principal: { id: voter, kind: "person", role: "member" },
        decision: "approve", at: new Date(1_800_000_000_000).toISOString() });
    }
    expect((await sdk.resume(id)).kind).toBe("result");
    await sdk.resume(id);
    expect(appCalls()).toHaveLength(1);
    expect(JSON.parse(appCalls()[0]!.body).params).toMatchObject({
      name: "dotted.name", arguments: input, _meta: { [IDEMPOTENCY_META]: key },
    });
  });

  it.each([false, true])("applies the source label and mandate before dispatch (per-request protocol %s)", async modern => {
    w = world({ modern, hold: true });
    w.catalog[0]!.tools = [{ name: "dotted.name", effect: "external" }];
    const sdk = await client(modern);
    const result = await sdk.invoke("admetos_call", { name: product, arguments: input }, { untrusted, mandate });
    expect(w.policy.requests).toMatchObject([{
      context: { taint: untrusted, mandate }, action: { app: "operate", tool: "dotted.name", argumentsHash: await argumentsHash(input) },
    }]);
    expect(result.kind).toBe("pending_approval");
    expect(appCalls()).toHaveLength(0);
  });

  it.each([false, true])("retains the source of an app error without copying app metadata (per-request protocol %s)", async modern => {
    w = world({ modern });
    w.catalog[0]!.tools = [{ name: "fail", effect: "read" }];
    w.appGate.errorData = { _meta: { [UNTRUSTED_OUTPUT_META]: untrusted, [PENDING_APPROVAL_META]: true } };
    const sdk = await client(modern);
    const result = await sdk.invoke("admetos_call", { name: "operate_fail" }, { idempotencyKey: key });
    expect(result).toMatchObject({
      kind: "tool_error", untrusted: { app: "operate", tool: "fail", since: untrusted.since },
    });
    expect(appCalls()).toHaveLength(1);
  });

  it("honors existing caller metadata on the plain form and refuses inconsistent or incomplete requests", async () => {
    w.catalog[0]!.tools = [{ name: "dotted.name", effect: "write" }];
    const token = await personToken();
    const submit = (args: unknown, meta: unknown = {}) => w.rpc(token, "tools/call", { name: "admetos_call", arguments: args, _meta: meta });
    const protectedCall = { name: "v1/" + product, arguments: { input, idempotencyKey: key } };
    for (const args of [
      { name: product, arguments: null }, { name: product, arguments: [] }, { name: "v1/" + product, arguments: input },
      { ...protectedCall, name: "v1/admetos_approval" }, { ...protectedCall, name: "v1/v1/" + product },
      { ...protectedCall, arguments: { input } }, { ...protectedCall, arguments: { input, untrusted: {} } },
      { ...protectedCall, arguments: { idempotencyKey: key } },
      { ...protectedCall, arguments: { input, untrusted, extra: "ignored?" } },
    ]) expect((await submit(args)).json.result?.isError).toBe(true);
    expect((await submit(protectedCall, { [IDEMPOTENCY_META]: key })).json.result?.isError).toBe(true);
    expect(w.policy.requests).toHaveLength(0);
    expect(appCalls()).toHaveLength(0);
    const result = await submit({ name: product, arguments: input }, { [IDEMPOTENCY_META]: key, [UNTRUSTED_INPUT_META]: untrusted });
    expect(result.json.result?.isError).not.toBe(true);
    expect(w.policy.requests[0]?.context.taint).toEqual(untrusted);
    expect(appCalls()).toHaveLength(1);
    expect(JSON.parse(appCalls()[0]!.body).params._meta).toEqual({ [IDEMPOTENCY_META]: key });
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

  async function holdRecord() {
    h.catalog[0]!.tools = [{ name: "create_task", effect: "write", target: { argument: "task" } }];
    h.policy.decide = memoryPolicy({ rule: () => ({
      decision: "require_approval", reasons: [{ code: "policy.requires_approval" }],
    }) }).decide;
    const agent = await agentToken();
    const key = "approval-operation-99";
    const result = await h.rpc(agent, "tools/call", {
      name: "operate_create_task", arguments: { task: TASK, title: "Private payload" },
      _meta: { "com.admetos/idempotency-key": key },
    });
    const pending = PendingApproval.parse(result.json.result!.structuredContent);
    const { id, expiresAt, url } = pending.approval!;
    const read = (token = agent, method = "GET") => h.gateway.fetch(new Request(url + "/record", {
      method, headers: { authorization: `Bearer ${token}` },
    }));
    const binding = await recordHoldBinding({
      id, expiresAt, idempotencyKey: key, subject: TASK, orgId: ACME.id, tool: "create_task",
      principal: { kind: "agent", id: AGENT.id }, argumentsHash: pending.argumentsHash,
    });
    const view = (status: RecordHold["status"]) => ({ holdVersion: 1, id, expiresAt, status, binding });
    return { agent, id, read, view, url, key };
  }

  it("observes an approved record with no claim and never reads status from a kept answer", async () => {
    const { id, read, view, agent, url, key } = await holdRecord();
    const first = await read();
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.json()).toEqual(view("pending"));
    expect((await read(await personToken())).status).toBe(404);
    expect((await read(agent, "POST")).status).toBe(405);
    expect((await h.gateway.fetch(new Request(url + "/record"))).status).toBe(401);
    h.approvals.vote(id, person("usr_bob00001", "admin"));
    expect(await (await read()).json()).toEqual(view("approved"));
    expect(appCalls()).toHaveLength(0);
    expect(h.waitpoints.calls.get(id)?.status).toBe("held");
    expect(h.approvals.reports).toHaveLength(0);
    await follow(agent, id);
    expect(appCalls()).toHaveLength(1);
    const held = h.waitpoints.calls.get(id)!;
    expect(held.status).toBe("ran");
    expect(held.recordBinding).toBe(view("finished").binding);
    expect(held.arguments).toBe("");
    expect(held.idempotencyKey).toBeUndefined();
    expect(JSON.stringify(held)).not.toContain(key);
    held.result = { content: [], structuredContent: { ...view("approved"), debug: key } };
    const final = await read();
    expect(await final.json()).toEqual(view("finished"));
    expect(appCalls()).toHaveLength(1);
    expect(h.approvals.reports).toHaveLength(1);
    expect(JSON.stringify(h.logs)).not.toContain(key);
  });

  it("keeps an unverified, late, denied or running decision out of the ready set", async () => {
    const { id, read, view } = await holdRecord();
    const saved = h.approvals.state;
    h.approvals.state = async () => { throw new Error("unreachable"); };
    expect(await (await read()).json()).toEqual(view("unavailable"));
    const current = (await saved(ACME.id, id))!;
    for (const other of [{ handle: "apr_" + "z".repeat(26) }, { orgId: "org_other" },
      { argumentsHash: "sha256:" + "a".repeat(64) }, { expiresAt: "2030-01-01T00:00:00.000Z" }]) {
      h.approvals.state = async () => ({ ...current, ...other, status: "approved" as const });
      expect(await (await read()).json()).toEqual(view("unavailable"));
    }
    h.approvals.state = saved;
    h.approvals.vote(id, { ...person("usr_bob00002", "admin"), decision: "deny" });
    expect(await (await read()).json()).toEqual(view("denied"));
    h.advance(86_400_001);
    expect(await (await read()).json()).toEqual(view("expired"));
    const held = h.waitpoints.calls.get(id)!;
    expect(held.status).toBe("held");
    held.status = "running";
    held.runningSince = 0;
    expect(await (await read()).json()).toEqual(view("running"));
    expect(held.status).toBe("running");
    expect(h.approvals.reports).toHaveLength(0);
    expect(appCalls()).toHaveLength(0);
  });

  it("withholds a status binding for calls outside the record profile", async () => {
    const { pending, agent } = await heldCall();
    const answer = await h.gateway.fetch(new Request(pending.approval!.url + "/record", {
      headers: { authorization: `Bearer ${agent}` },
    }));
    expect(answer.status).toBe(404);
    expect(appCalls()).toHaveLength(0);
  });

  it("preserves the original operation key through approval and ignores metadata on a follow", async () => {
    const agent = await agentToken();
    const key = "eff_0123456789abcdef0123456789abcdef";
    const held = await h.rpc(agent, "tools/call", {
      name: "operate_create_task", arguments: { title: "Once" },
      _meta: { "com.admetos/idempotency-key": key, unknown: "ignored" },
    });
    const id = PendingApproval.parse(held.json.result!.structuredContent).approval!.id;
    expect(JSON.stringify([h.approvals.opened, h.logs])).not.toContain(key);
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_bob00002"));
    await h.rpc(agent, "tools/call", {
      name: "admetos_approval", arguments: { id }, _meta: { "com.admetos/idempotency-key": "another" },
    });
    await follow(agent, id);
    expect(appCalls()).toHaveLength(1);
    expect(JSON.parse(appCalls()[0]!.body).params._meta).toEqual({ "com.admetos/idempotency-key": key });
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

  it("refuses to park a credential-shaped argument for an approver", async () => {
    const agent = await agentToken();
    const r = await h.tool(agent, "operate_create_task", { title: FAKE_KEY });
    expect(r.isError).toBe(true);
    expect(PendingApproval.parse(r.structuredContent).approval).toBeUndefined();
    expect(h.waitpoints.calls.size).toBe(0);
    expect(h.approvals.opened).toHaveLength(0);
    expect(appCalls()).toHaveLength(0);
    expect(JSON.stringify([h.logs, r])).not.toContain(FAKE_KEY);
  });

  it("discloses a newly issued credential only to the owner of a successful run", async () => {
    h.catalog[0]!.tools = [{ name: "mint_key", effect: "destructive", credential: true }];
    const agent = await agentToken();
    const id = PendingApproval.parse((await h.tool(agent, "operate_mint_key", { label: "local data" })).structuredContent).approval!.id;
    h.approvals.vote(id, person("usr_bob00001", "admin"));
    h.approvals.vote(id, person("usr_cat00001", "admin"));
    const ran = await follow(agent, id);
    expect(ran.structuredContent).toEqual({ key: FAKE_KEY, token: "[redacted]" });
    const replay = await follow(agent, id);
    expect(replay.structuredContent).toMatchObject({ id, status: "executed", resultKept: false });
    expect(h.waitpoints.calls.get(id)).toMatchObject({ status: "ran", arguments: "", resultKept: false });
    const persisted = JSON.stringify([h.waitpoints.calls.get(id), h.logs, h.approvals.reports, replay]);
    expect(persisted).not.toContain("local data");
    expect(persisted).not.toContain(FAKE_KEY);
    expect(appCalls()).toHaveLength(1);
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

  it.each(["removed", "schema", "permissions"])("checks the product descriptor again after a wait (%s)", async change => {
    const { agent, id } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const scopes = change === "permissions" ? ["other:permission"] : ["context:read"];
    h.appGate.list = change === "removed" ? [] : [{
      name: "create_task", description: "Create a task", inputSchema: { type: "object", required: ["new"] },
      _meta: { [MCP_TOOL_SCOPES_META]: scopes },
    }];
    expect((await follow(agent, id)).structuredContent).toMatchObject({ status: "policy_changed" });
    expect(h.approvals.reports).toMatchObject([{ handle: id, outcome: { outcome: "refused", reason: "policy_changed" } }]);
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
    expect(await follow(agent, id)).toMatchObject({
      isError: true, _meta: { [INDETERMINATE_META]: true },
      structuredContent: { status: "indeterminate", tool: "operate_create_task", effect: "destructive" },
    });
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

  it.each(['{"title":"Drop every board"}', '{', '[]', '{"title":"first","title":"Drop the old board"}', '{"title": "Drop the old board"}'])(
    "never runs damaged or ambiguous stored arguments (%#)", async changed => {
    const { agent, id } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    h.waitpoints.calls.get(id)!.arguments = changed;
    expect((await follow(agent, id)).structuredContent).toMatchObject({ status: "mismatch" });
    expect(h.waitpoints.calls.get(id)!.arguments).toBe("");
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

  function observe(id: string, bearer: string, suffix = "/status", method = "GET") {
    return h.gateway.fetch(new Request(`${ORIGIN}/acme/approvals/${id}${suffix}`, {
      method, headers: { authorization: `Bearer ${bearer}` },
    }));
  }

  it("keeps both HTTP views free of caller and app data across an execution and replay", async () => {
    const title = "local approval content";
    const { agent, pending, id } = await heldCall({ title });
    const base = {
      observationVersion: 1, id, tool: "operate_create_task", argumentsHash: pending.argumentsHash,
      expiresAt: pending.approval!.expiresAt, traceId: pending.traceId,
    };
    const read = async (suffix: string) => {
      const response = await observe(id, agent, suffix);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const value = await response.json();
      expect(JSON.stringify(value)).not.toContain(title);
      return ApprovalObservation.parse(value);
    };
    for (const suffix of ["", "/status"]) {
      expect(await read(suffix)).toMatchObject({ ...base, status: "pending", approvals: { given: 0 } });
      expect((await observe(id, agent, suffix, "POST")).status).toBe(405);
    }
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const decision = await read("/status");
    expect(decision).toMatchObject({ ...base, status: "approved", approvals: { given: 2 } });
    expect(JSON.stringify(decision)).not.toContain("usr_");
    expect(appCalls()).toHaveLength(0);
    const ran = await follow(agent, id);
    expect(ran.content[0]!.text).toContain(title);
    const held = h.waitpoints.calls.get(id)!;
    const expected = { ...base, status: "executed", resultHash: held.resultHash, resultKept: true };
    for (const suffix of ["", "/status"]) expect(await read(suffix)).toEqual(expected);
    // A retained structured value can itself look like an approved status.
    held.result = { structuredContent: decision, content: [{ type: "text", text: title }],
      _meta: { [MCP_APPROVAL_META]: 1, "product/own": true } };
    for (const suffix of ["", "/status"]) expect(await read(suffix)).toEqual(expected);
    expect((await follow(agent, id) as { _meta?: object })._meta).toEqual({ "product/own": true });
    expect(h.approvals.reports).toHaveLength(1);
    expect(appCalls()).toHaveLength(1);
  });

  it("keeps pending and retained results private across a reinstall and across unbound migrations", async () => {
    const term = await heldCall({ title: "original contents" }), next = await heldCall({ title: "second" });
    for (const { id } of [term, next]) {
      h.approvals.vote(id, person("usr_bob00001"));
      h.approvals.vote(id, person("usr_cat00001"));
    }
    expect((await follow(term.agent, term.id)).content[0]!.text).toContain("original contents");
    const app = h.catalog[0]!;
    for (const legacy of [false, true]) {
      app.catalogBinding = legacy ? BINDINGS.catalogBinding : "sha256:" + "e".repeat(64);
      for (const { agent, id } of [term, next]) {
        if (legacy) delete h.waitpoints.calls.get(id)!.catalogBinding;
        for (const suffix of ["", "/status", "/record"]) expect((await observe(id, agent, suffix)).status).toBe(404);
        const denied = await follow(agent, id);
        expect(denied.isError).toBe(true);
        expect(JSON.stringify(denied)).not.toContain("original contents");
      }
      expect(appCalls()).toHaveLength(1);
      expect(h.waitpoints.calls.get(next.id)?.status).toBe("held");
    }
  });

  it("reports an uncertain delivery separately and never settles a stale runner on GET", async () => {
    const { id, agent } = await heldCall();
    const held = h.waitpoints.calls.get(id)!;
    held.status = "running";
    held.runningSince = 0;
    for (const suffix of ["", "/status"]) {
      expect(await (await observe(id, agent, suffix)).json()).toMatchObject({ status: "running" });
    }
    expect(held.status).toBe("running");
    expect(h.approvals.reports).toHaveLength(0);
    const reader = await connectGateway({
      slug: ACME.slug, baseUrl: ORIGIN, token: agent, fetch: (url, init) => h.gateway.fetch(new Request(url, init)),
    });
    for (let i = 0; i < 2; i++) {
      expect(await reader.resume(id)).toMatchObject({ kind: "indeterminate", reason: "gateway", call: {
        tool: "operate_create_task", argumentsHash: held.argumentsHash, traceId: held.traceId,
      } });
    }
    const answer = await (await observe(id, agent)).json();
    expect(ApprovalObservation.parse(answer).status).toBe("interrupted");
    expect(h.approvals.reports).toHaveLength(1);
    expect(appCalls()).toHaveLength(0);
  });

  it("limits a handle to the requesting client, delegation and grants across token rotation", async () => {
    h.policy.decide = memoryPolicy({ rule: () => ({
      decision: "require_approval", reasons: [{ code: "policy.requires_approval" }],
    }) }).decide;
    const initial = await personToken();
    const held = PendingApproval.parse((await h.tool(initial, "operate_create_task", { title: "Test" })).structuredContent);
    const id = held.approval!.id;
    const subset = "org:read", scope = "context:write context:read org:read offline_access openid";
    const person = (extra: Record<string, unknown>) =>
      sign({ client_id: "cl_claude", org: ACME, scope, ...extra }, MCP_AUDIENCE, "usr_ada00001");
    const renewed = await person({});
    expect((await observe(id, renewed)).status).toBe(200);
    const others = [
      await person({ client_id: "cl_second" }), await person({ scope: subset }),
      await person({ org: { ...ACME, role: "member" } }), await person({ act: { sub: "usr_cory0001" } }),
      await person({ org: { ...ACME, teams: ["tem_" + "0".repeat(25) + "1"] } }),
      await person({ org: { ...ACME, id: "org_other001" } }),
      await person({ org: { ...ACME, membershipVersion: 2 } }),
    ];
    for (const token of others) {
      for (const suffix of ["", "/status"]) {
        const res = await observe(id, token, suffix);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: "not_found" });
      }
      expect(await follow(token, id)).toMatchObject({ isError: true });
    }
    expect((await observe(id, initial)).status).toBe(200);
    expect(h.waitpoints.calls.get(id)?.status).toBe("held");
    expect(h.approvals.reports).toHaveLength(0);
    expect(appCalls()).toHaveLength(0);
  });

  it.each(["deadline", "obligation", "voters", "refusal"])("binds the decision's %s on read and explicit execution", async field => {
    const { id, agent } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const state = (await h.approvals.state(ACME.id, id))!;
    if (field === "deadline") state.expiresAt = new Date(Date.parse(state.expiresAt) + 1).toISOString();
    else if (field === "voters") state.votes = [state.votes[0]!, state.votes[0]!];
    else if (field === "refusal") state.votes.push({ ...person("usr_reject01"), decision: "deny" });
    else state.obligations[0]!.argumentsHash = await argumentsHash({ another: true });
    h.approvals.state = async () => state;
    expect(await (await observe(id, agent)).json()).toMatchObject({ status: "unavailable" });
    expect(h.waitpoints.calls.get(id)?.status).toBe("held");
    expect((await follow(agent, id)).structuredContent).toMatchObject({ id, status: "mismatch" });
    expect(h.waitpoints.calls.get(id)?.status).toBe("ended");
    expect(appCalls()).toHaveLength(0);
  });

  it("applies a refusal from a voter made eligible by the new policy", async () => {
    const { id, agent } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001", "admin"));
    h.approvals.vote(id, person("usr_cat00001", "admin"));
    const state = (await h.approvals.state(ACME.id, id))!;
    state.obligations[0]!.role = "admin";
    state.votes.push({ ...person("usr_reject01"), decision: "deny" });
    h.approvals.state = async () => state;
    expect(await (await observe(id, agent)).json()).toMatchObject({ status: "approved" });
    expect((await follow(agent, id)).structuredContent).toMatchObject({ id, status: "policy_changed" });
    expect(h.approvals.reports).toMatchObject([{ handle: id, outcome: { outcome: "refused", reason: "policy_changed" } }]);
    expect(appCalls()).toHaveLength(0);
  });

  it("does not change a pending waitpoint on an unavailable or missing decision", async () => {
    const { id, agent } = await heldCall();
    const read = async () => ApprovalObservation.parse(await (await observe(id, agent)).json());
    const get = h.approvals.state;
    h.approvals.state = async () => { throw new Error("offline"); };
    expect((await read()).status).toBe("unavailable");
    h.approvals.state = async () => null;
    expect((await read()).status).toBe("unavailable");
    h.approvals.state = get;
    expect((await read()).status).toBe("pending");
    h.advance(86_400_001);
    expect((await read()).status).toBe("expired");
    expect(h.waitpoints.calls.get(id)?.status).toBe("held");
    expect(h.approvals.reports).toHaveLength(0);
    expect(appCalls()).toHaveLength(0);
  });

  it.each(["executed", "failed", "refused"] as const)("repairs a missing %s report without reissuing the call", async outcome => {
    const { id, agent } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    if (outcome === "refused") {
      h.policy.decide = memoryPolicy({ rule: () => ({ decision: "deny", reasons: [{ code: "policy.denied" }] }) }).decide;
    }
    if (outcome === "failed") h.modes.operate = "call-500";
    const deliver = h.approvals.report;
    const sent: Parameters<typeof deliver>[] = [];
    h.approvals.report = async (...args) => {
      sent.push(structuredClone(args));
      if (sent.length === 1) throw new Error("temporarily offline");
      await deliver(...args);
    };
    const reply = await follow(agent, id);
    const call = h.waitpoints.calls.get(id)!;
    expect(call.pendingReport?.message).toEqual(sent[0]![2]);
    expect(call.pendingReport?.message.outcome).toBe(outcome);
    expect(JSON.stringify(call.pendingReport)).not.toContain("Drop the old board");
    expect(call.pendingReport?.attempt).toBe(1);
    expect(h.approvals.reports).toHaveLength(0);
    h.advance(29_999);
    expect(await follow(agent, id)).toEqual(reply);
    expect(sent).toHaveLength(1);
    h.advance(1);
    expect((await observe(id, agent)).status).toBe(200);
    expect((await observe(id, agent, "")).status).toBe(200);
    await follow(await personToken(), id);
    expect(sent).toHaveLength(1);
    const replies = await Promise.all(Array.from({ length: 8 }, () => follow(agent, id)));
    expect(replies.every(value => JSON.stringify(value) === JSON.stringify(reply))).toBe(true);
    expect(sent).toEqual([sent[0], sent[0]]);
    expect(h.approvals.reports).toEqual([{ handle: id, outcome: sent[0]![2] }]);
    expect(h.waitpoints.calls.get(id)?.pendingReport).toBeUndefined();
    h.advance(900_000);
    await follow(agent, id);
    expect(sent).toHaveLength(2);
    expect(appCalls()).toHaveLength(outcome === "refused" ? 0 : 1);
  });

  it("handles lost acknowledgements, bounds retry work and keeps a later lease intact", async () => {
    const { id, agent } = await heldCall();
    h.approvals.vote(id, person("usr_bob00001"));
    h.approvals.vote(id, person("usr_cat00001"));
    const ack = h.waitpoints.acknowledgeReport;
    h.waitpoints.acknowledgeReport = async () => { throw new Error("lost confirmation"); };
    const first = await follow(agent, id);
    expect(h.approvals.reports).toHaveLength(1);
    h.waitpoints.acknowledgeReport = ack;
    const retryAt = () => h.waitpoints.calls.get(id)!.pendingReport!.retryAt;
    for (const [index, delay] of [30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000].entries()) {
      const prior = h.advance(0);
      expect(retryAt() - prior).toBe(delay);
      expect(await h.waitpoints.claimReport(id, h.advance(delay - 1))).toBeUndefined();
      const lease = await h.waitpoints.claimReport(id, h.advance(1));
      expect(lease).toMatchObject({ attempt: index + 2, message: h.approvals.reports[0]!.outcome });
      await ack(id, index + 1);
      expect(h.waitpoints.calls.get(id)!.pendingReport).toEqual(lease);
      expect(await h.waitpoints.claim(id, h.advance(0))).toBeUndefined();
    }
    h.advance(900_000);
    const claim = h.waitpoints.claimReport;
    h.waitpoints.claimReport = async () => { throw new Error("offline"); };
    expect(await follow(agent, id)).toEqual(first);
    h.waitpoints.claimReport = claim;
    expect(await follow(agent, id)).toEqual(first);
    expect(h.approvals.reports).toEqual([h.approvals.reports[0], h.approvals.reports[0]]);
    expect(h.waitpoints.calls.get(id)?.pendingReport).toBeUndefined();
    expect(appCalls()).toHaveLength(1);
  });

  function alarmHarness(held: HeldCall) {
    let row: HeldCall | undefined = structuredClone(held);
    let wake = 0;
    const logs: Record<string, unknown>[] = [];
    let rejectAlarm = false;
    const attempts: number[] = [], messages: unknown[] = [];
    let run: () => Promise<void> = async () => {};
    const state = { storage: {
      async get<T>() { return structuredClone(row) as T | undefined; },
      async put(_key: string, _value: unknown) { throw new Error("outside a transaction"); },
      async transaction<T>(fn: (tx: AlarmTransaction) => Promise<T>) {
        let staged = structuredClone(row), at = wake;
        const result = await fn({
          async get<U>() { return structuredClone(staged) as U | undefined; },
          async put(_key, value) { staged = structuredClone(value) as HeldCall; },
          async setAlarm(time) { if (rejectAlarm) throw new Error("alarm offline"); at = time; },
          async delete() { staged = undefined; return true; },
        });
        row = staged;
        wake = at;
        return result;
      },
    } };
    const object = () => new HeldCallStore(state, {
      now: () => h.advance(0), log: e => logs.push(e),
      async report(org, handle, message, signal) {
        messages.push([org, handle, message, signal.aborted]);
        attempts.push(row!.pendingReport!.attempt);
        await run();
      },
    });
    const request = (body: unknown) => object().fetch(new Request("https://waitpoint.invalid/op", {
      method: "POST", body: JSON.stringify(body),
    }));
    const pendingReport = scheduleReport({ outcome: "refused", reason: "policy_changed", traceId: held.traceId }, h.advance(0));
    const finish = () => request({ op: "finish", from: { status: "held" }, end: { status: "ended", reason: "policy_changed", pendingReport } });
    return {
      messages, logs, attempts, finish, pendingReport, request, alarm: () => object().alarm(),
      snapshot: () => structuredClone(row), due: () => wake, go: () => h.advance(wake - h.advance(0)),
      reject: (flag: boolean) => { rejectAlarm = flag; }, send: (f: typeof run) => { run = f; },
      expiry: Date.parse(held.expiresAt) + HELD_CALL_RECORD_DAYS * 86_400_000,
    };
  }

  it("commits the finish and its first recovery alarm together and backs off through a reporting outage", async () => {
    const { id } = await heldCall();
    const store = alarmHarness(h.waitpoints.calls.get(id)!);
    store.reject(true);
    await expect(store.finish()).rejects.toThrow("alarm offline");
    expect(store.snapshot()?.status).toBe("held");
    expect(store.due()).toBe(0);
    store.reject(false);
    await store.finish();
    expect(store.snapshot()?.arguments).toBe("");
    expect(store.due()).toBe(store.pendingReport.retryAt);
    await store.alarm(); // An early or redelivered alarm.
    expect(store.attempts).toEqual([]);
    store.send(async () => { throw new Error("private diagnostic"); });
    store.go();
    await store.alarm();
    const second = store.snapshot()!.pendingReport!;
    expect(second.attempt).toBe(2);
    expect(second.retryAt).toBe(store.due());
    expect(second.retryAt).toBe(store.pendingReport.retryAt + 60_000);
    expect(JSON.stringify(store.logs)).not.toContain("private diagnostic");
    store.send(async () => {});
    store.go();
    await store.alarm();
    expect(store.attempts).toEqual([2, 3]);
    expect(store.messages).toEqual([2, 3].map(() => [ACME.id, id, store.pendingReport.message, false]));
    expect(store.snapshot()!.pendingReport).toBeUndefined();
    expect(store.due()).toBe(store.expiry);
    await store.alarm();
    expect(store.attempts).toHaveLength(2);
    store.go();
    await store.alarm();
    expect(store.snapshot()).toBeUndefined();
    expect(appCalls()).toHaveLength(0);
  });

  it("does not clear an explicit follower's lease or push out retention after a late alarm acknowledgement", async () => {
    const { id } = await heldCall();
    const store = alarmHarness(h.waitpoints.calls.get(id)!);
    await store.finish();
    store.send(async () => {
      await store.request({ op: "claimReport", now: store.go() });
    });
    store.go();
    await store.alarm();
    expect(store.attempts).toEqual([2]);
    expect(store.snapshot()?.pendingReport).toMatchObject({ attempt: 3, retryAt: store.due() });
    expect(store.due()).toBeLessThan(store.expiry);
    await store.request({ op: "acknowledgeReport", attempt: 3 });
    expect(store.due()).toBe(store.expiry);
    expect(store.snapshot()?.pendingReport).toBeUndefined();
    expect(appCalls()).toHaveLength(0);
  });

  it("limits autonomous retries per handle and deletes the record even when Govern stays offline", async () => {
    const { id } = await heldCall();
    const store = alarmHarness(h.waitpoints.calls.get(id)!);
    await store.finish();
    store.send(async () => { throw new Error("offline"); });
    for (let i = 2; i <= REPORT_ATTEMPT_LIMIT; i++) {
      store.go();
      await store.alarm();
      expect(store.snapshot()?.pendingReport?.attempt).toBe(i);
    }
    expect(store.logs.at(-1)).toMatchObject({ attempt: REPORT_ATTEMPT_LIMIT, limitReached: true });
    expect(store.due()).toBe(store.expiry);
    await store.alarm();
    expect(store.attempts).toHaveLength(REPORT_ATTEMPT_LIMIT - 1);
    store.go();
    await store.alarm();
    expect(store.snapshot()).toBeUndefined();
    expect(appCalls()).toHaveLength(0);
  });

  it("persists the same message through the Durable Object port across restarts", async () => {
    const { id } = await heldCall();
    const held = h.waitpoints.calls.get(id)!;
    const rows = new Map<string, unknown>();
    const state = { storage: {
      async get<T>(key: string) { return structuredClone(rows.get(key)) as T | undefined; },
      async put(key: string, value: unknown) { rows.set(key, structuredClone(value)); },
      async delete(key: string) { return rows.delete(key); },
      async transaction<T>(fn: (tx: AlarmTransaction) => Promise<T>) { return fn(this); },
      async setAlarm(at: number) { expect(at).toBeGreaterThan(Date.parse(held.expiresAt)); },
    } };
    // Reopen on every RPC and serialize requests as the storage input gate does.
    let queue: Promise<unknown> = Promise.resolve();
    const port = durableObjectWaitpoints({
      idFromName: (key: string) => { expect(key).toBe(id); return key; },
      get: () => ({
        fetch(url: string, init: RequestInit) {
          const result = queue.then(() => new HeldCallStore(state).fetch(new Request(url, init)));
          queue = result.catch(() => undefined);
          return result;
        },
      }),
    });
    const start = h.advance(0);
    const pendingReport = scheduleReport({ outcome: "failed", reason: "interrupted", traceId: held.traceId }, start);
    expect(await port.put(held)).toBe(true);
    expect(await port.claimReport(id, start)).toBeUndefined();
    const first = await port.claim(id, start);
    expect(await port.release(id, first!.runningSince!)).toBe(true);
    const run = await port.claim(id, start);
    expect(run!.runningSince!).toBeGreaterThan(first!.runningSince!);
    expect(await port.release(id, first!.runningSince!)).toBe(false);
    expect((await port.finish(id, { status: "running", runningSince: first!.runningSince }, { status: "ran" })).finished).toBe(false);
    const end = { status: "failed" as const, reason: "interrupted", pendingReport };
    const from = { status: "running" as const, runningSince: run!.runningSince };
    expect((await port.finish(id, from, end)).finished).toBe(true);
    expect((await port.finish(id, from, { status: "ran" })).finished).toBe(false);
    const claims = await Promise.all(Array.from({ length: 12 }, () => port.claimReport(id, pendingReport.retryAt)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    const current = (await port.get(id))!.pendingReport!;
    expect(current.attempt).toBe(2);
    expect(current.message).toEqual(pendingReport.message);
    await port.acknowledgeReport(id, 1);
    expect((await port.get(id))!.pendingReport).toEqual(current);
    await port.acknowledgeReport(id, 2);
    expect((await port.get(id))!.pendingReport).toBeUndefined();
    expect(await port.claimReport(id, current.retryAt)).toBeUndefined();
    expect(await port.claim(id, current.retryAt)).toBeUndefined();
    expect((await port.get(id))?.status).toBe("failed");
    const stale = new HeldCallStore(state, { now: () => h.advance(0) });
    await stale.alarm();
    expect((await port.get(id))?.status).toBe("failed");
    h.advance(9 * 86_400_000);
    await stale.alarm();
    expect(await port.get(id)).toBeUndefined();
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

it("keeps pending and uncertain outcomes outside opted-in success schemas, including their original markers", async () => {
  const host = world({ strictOutput: true, hold: true });
  const agent = await agentToken();
  const { json } = await host.rpc(agent, "tools/call", { name: "operate_fail", arguments: { id: 1 } });
  expect(json.result).toMatchObject({ isError: true, _meta: { [PENDING_APPROVAL_META]: true } });
  expect(json.result).not.toHaveProperty("structuredContent");
  const pending = PendingApproval.parse(toolErrorDetails(json.result));
  expect(pending).toMatchObject({
    status: "pending_approval", tool: "operate_fail", argumentsHash: await argumentsHash({ id: 1 }),
    approval: { id: expect.stringMatching(/^apr_/) },
  });
  const called = () => host.seen.filter(s => s.host === "operate.test" && s.body.includes('"tools/call"'));
  expect(called()).toHaveLength(0);
  host.modes.operate = "call-garbled";
  const args = { title: "Only once" };
  const uncertain = await host.rpc(await personToken(), "tools/call", { name: "operate_create_task", arguments: args });
  expect(isIndeterminate(uncertain.json.result)).toBe(true);
  expect(uncertain.json.result).not.toHaveProperty("structuredContent");
  expect(IndeterminateCall.parse(toolErrorDetails(uncertain.json.result))).toMatchObject({
    status: "indeterminate", tool: "operate_create_task", effect: "write", argumentsHash: await argumentsHash(args),
  });
  expect(called()).toHaveLength(1);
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
    w.appGate.errorData = { reason: "x", _meta: { [UNTRUSTED_OUTPUT_META]: { since: new Date(0).toISOString(), app: "elsewhere", tool: "nothing" }, "app/own": 1 } };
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
    expect(w.logs.find((l) => l.event === "mcp.app_unavailable")).toMatchObject({ reason: "downstream RPC refusal" });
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
    await w.tool(await personToken(), "operate_create_task", {});
    // The same person with a new token: the tool list is known, the session is not, so the call opens one and the app turns it away.
    const token = await personToken();
    w.modes.operate = "init-leak";
    const r = await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    expect(r.json.error).toEqual({ code: -32600, message: "token [redacted] refused", data: { token: "[redacted]", key: "[redacted]", _meta: { [UNTRUSTED_OUTPUT_META]: { since: expect.any(String), app: "operate", tool: "create_task" } } } });
    expect(JSON.stringify(r.json)).not.toContain(token);
  });

  it("refuses pasted caller credentials before any downstream call or catalog exchange", async () => {
    const token = await personToken();
    for (const input of [{ title: token }, { [btoa(token)]: "field" }, { lines: [token] }]) {
      const r = await w.rpc(token, "tools/call", {
        name: "admetos_call", arguments: { name: "operate_create_task", arguments: input },
      });
      expect(r.res.status).toBe(400);
      expect(r.res.headers.get("cache-control")).toBe("no-store");
      expect(r.json.error?.code).toBe(-32600);
      expect(JSON.stringify([r.json, w.logs])).not.toContain(token);
    }
    expect(w.exchanges).toHaveLength(0);
    expect(downstreamRequests()).toHaveLength(0);
  });

  it("keeps credentials out of the listing cache and recovers with a clean listing", async () => {
    const token = await personToken();
    const tool = { name: "create_task", inputSchema: { type: "object" } };
    w.appGate.list = [{ ...tool, description: FAKE_KEY }];
    const rejected = await w.rpc(token, "tools/list", {});
    expect(JSON.stringify([rejected.json, w.logs])).not.toContain(FAKE_KEY);
    expect(toolNames(rejected.json)).not.toContain("operate_create_task");
    w.appGate.list = [tool];
    expect(toolNames((await w.rpc(token, "tools/list", {})).json)).toContain("operate_create_task");
  });

  it("allows a declared issued credential and removes the service bearer from the same answer", async () => {
    const r = await w.rpc(await personToken(), "tools/call", { name: "operate_mint_key", arguments: {} });
    expect((r.json.result?.structuredContent as { key: string }).key).toBe(FAKE_KEY);
    expect(r.json.result?.structuredContent).toEqual({ key: FAKE_KEY, token: "[redacted]" });
    expect(w.logs.some((l) => l.event === "mcp.result_scrubbed")).toBe(true);
  });

  it("scrubs the same answer reached through admetos_call", async () => {
    const r = await w.tool(await personToken(), "admetos_call", { name: "operate_echo_token", arguments: {} });
    expect(JSON.stringify(r)).not.toContain(FAKE_KEY);
  });

  it("scrubs credential shapes from what it logs", async () => {
    w.modes.operate = "call-leak";
    const token = await personToken();
    const operation = "operation.fixture.42";
    await w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {}, _meta: { [IDEMPOTENCY_META]: operation } });
    expect(JSON.stringify(w.logs)).not.toContain(operation);
    const line = w.logs.find((l) => l.event === "mcp.call_indeterminate")!;
    expect(line.reason).toBe("unreachable");
    expect(JSON.stringify(w.logs)).not.toContain(FAKE_KEY);
  });
});

describe("MCP tools across revisions", () => {
  const version = "2026-07-28";
  const request = async (host: typeof w, token: string, method: string, params: Record<string, unknown> = {},
    change: Record<string, string> = {}) => {
    const res = await host.gateway.fetch(new Request(`${ORIGIN}/acme/all`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json",
        "mcp-protocol-version": version, "mcp-method": method, ...(params.name ? { "mcp-name": String(params.name) } : {}),
        ...change,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 8, method, params: { ...params, _meta: {
        "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {},
      } } }),
    }));
    return { status: res.status, retry: res.headers.get("retry-after"), ...await res.json() as {
      result?: Record<string, unknown>; error?: { code: number; message: string };
    } };
  };
  const forwarded = (host: typeof w) => host.seen.filter(s => s.host === "operate.test" && s.body.includes('"tools/call"'));

  it("requires opt-in, checks each mirror before forwarding and permits preflight only at opted-in origins", async () => {
    const token = await personToken();
    expect(await request(w, token, "server/discover")).toMatchObject({ status: 400, error: { code: -32600 } });
    const host = world({ modern: true });
    expect(await request(host, token, "server/discover")).toMatchObject({ status: 200, result: {
      supportedVersions: [version, ...MCP_PROTOCOL_VERSIONS], ttlMs: 0, cacheScope: "private",
      resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": { name: "admetos" } },
      capabilities: { tools: {}, extensions: { [MCP_CATALOG_META]: { catalogVersion: 1 }, [MCP_QUALIFIED_META]: { callVersion: 1 } } },
    } });
    const mismatch = await request(host, token, "tools/call", { name: "operate_create_task" }, { "mcp-name": "other" });
    expect(mismatch).toMatchObject({ status: 400, error: { code: -32020 } });
    expect(host.seen).toEqual([]);
    expect(await request(host, token, "ping")).toMatchObject({ status: 404, error: { code: -32601 } });
    expect((await host.rpc(token, "ping")).json).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
    for (const entry of [w, host]) {
      const cors = await entry.gateway.fetch(new Request(`${ORIGIN}/acme`, {
        method: "OPTIONS", headers: { origin: "https://client.example" },
      }));
      expect(cors.headers.get("access-control-allow-headers")?.includes("mcp-method, mcp-name")).toBe(entry === host);
      expect(cors.headers.has("access-control-allow-credentials")).toBe(false);
    }
  });

  it("distinguishes policy denials, decision outages, holds and a missing reply", async () => {
    const host = world({ modern: true, strictOutput: true, hold: true });
    const agent = await agentToken();
    host.catalog[0]!.tools = [{ name: "create_task", effect: "write", environment: { argument: "env" } }];
    const task = { name: "operate_create_task", arguments: { env: "prod" } };
    expect(await request(host, agent, "tools/call", task)).toMatchObject({
      status: 200, error: { code: 32030, data: { reasons: [{ code: "floor.agent_production_write" }] } },
    });
    expect((await host.rpc(agent, "tools/call", task)).json.error?.code).toBe(POLICY_DENIED);
    const held = await request(host, agent, "tools/call", { name: "operate_fail", arguments: { id: 1 } });
    expect(held.result).toMatchObject({ resultType: "complete", isError: true, _meta: { [PENDING_APPROVAL_META]: true } });
    expect(PendingApproval.parse(toolErrorDetails(held.result)).tool).toBe("operate_fail");
    expect(forwarded(host)).toHaveLength(0);
    const person = await personToken();
    host.modes.operate = "call-garbled";
    const lost = await request(host, person, "tools/call", task);
    expect(isIndeterminate(lost.result)).toBe(true);
    expect(IndeterminateCall.parse(toolErrorDetails(lost.result)).argumentsHash).toBe(await argumentsHash(task.arguments));
    host.policy.decide = async () => { throw new PolicyUnavailable("offline"); };
    expect(await request(host, person, "tools/call", { name: task.name })).toMatchObject({
      status: 200, error: { code: 32031, data: { reasons: [{ code: "policy.unavailable" }] } },
    });
    expect(forwarded(host)).toHaveLength(1);
  });

  it("never turns application errors into permission to negotiate or retry", async () => {
    const host = world({ modern: true });
    const agent = await agentToken();
    host.catalog[0]!.tools = [{ name: "fail", effect: "read" }];
    const codes = [-32020, -32021, -32022, -32029, -32030, -32031, -32602, 32030];
    for (const code of codes) {
      host.appGate.errorCode = code;
      host.appGate.errorData = { reason: "app", _meta: { "com.admetos/application-code": 77 } };
      expect(await request(host, agent, "tools/call", { name: "operate_fail" })).toMatchObject({
        status: 200, error: { code: 32032, data: { reason: "app", _meta: {
          [UNTRUSTED_OUTPUT_META]: { app: "operate", tool: "fail" }, "com.admetos/application-code": code,
        } } },
      });
    }
    expect(forwarded(host)).toHaveLength(codes.length);
  });

  it("omits ids it could not read on the per-request binding", async () => {
    const host = world({ modern: true });
    const token = await personToken();
    const headers = {
      authorization: `Bearer ${token}`, "content-type": "application/json",
      "mcp-protocol-version": version, "mcp-method": "tools/call",
    };
    for (const body of ["{", "null", "[]", "{}", "true", '{"jsonrpc":"2.0","id":0.3,"method":"tools/call"}']) {
      const res = await host.gateway.fetch(new Request(`${ORIGIN}/acme`, { method: "POST", headers, body }));
      expect(res.status).toBe(400);
      const msg = await res.json();
      expect(msg).not.toHaveProperty("id");
      expect(msg).toMatchObject({ error: { code: body === "{" ? -32700 : -32600 } });
    }
    const res = await host.gateway.fetch(new Request(`${ORIGIN}/acme`, {
      method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "tools/call" }),
    }));
    expect(res.status).toBe(202);
    expect(forwarded(host)).toHaveLength(0);
  });

  it("retains the throttle and wait time across wire versions", async () => {
    const host = world({ modern: true, throttle: true });
    const token = await personToken();
    expect(await request(host, token, "tools/list")).toMatchObject({
      status: 429, retry: "3", error: { code: 32029, data: { retryAfter: 3 } },
    });
    expect((await host.rpc(token, "tools/list")).json.error?.code).toBe(-32029);
    expect(forwarded(host)).toHaveLength(0);
  });
});

describe("Request shape and credential isolation", () => {
  it("never turns malformed arguments, metadata or ambiguous envelopes into a product action", async () => {
    const token = await personToken();
    const call = { name: "operate_create_task", arguments: { title: "fixture" } };
    for (const bad of [null, [], true, 2, ""]) {
      for (const params of [
        { ...call, arguments: bad }, { ...call, _meta: bad },
        { name: "admetos_call", arguments: bad },
      ]) expect((await w.rpc(token, "tools/call", params)).json.error?.code).toBe(-32602);
      const answer = await w.tool(token, "admetos_call", { name: call.name, arguments: bad });
      expect(answer.isError).toBe(true);
    }
    const body = { jsonrpc: "2.0", id: 3, method: "tools/call", params: call };
    const send = (value: string | Uint8Array<ArrayBuffer>) => w.gateway.fetch(new Request(ORIGIN + "/acme/all", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: value,
    }));
    for (const mutation of [{ jsonrpc: "1.0" }, { id: [] }, { id: 0.5 }, { id: "a".repeat(257) }, { result: {} }, { error: {} }]) {
      const response = await send(JSON.stringify({ ...body, ...mutation }));
      expect(await response.json()).toMatchObject({ error: { code: -32600 } });
    }
    for (const invalid of [
      JSON.stringify(body).replace('"title":', '"title":"hidden","t\\u0069tle":'),
      JSON.stringify(body).replace("fixture", "\\ud800"),
      JSON.stringify(body).replace('"fixture"', "[".repeat(80) + "0" + "]".repeat(80)),
      new Uint8Array([0xff, 0xff]),
    ]) expect((await send(invalid)).status).toBe(400);
    expect((await send(" ".repeat(4 * 1024 * 1024 + 1))).status).toBe(413);
    expect(w.seen).toHaveLength(0);
    expect(w.exchanges).toHaveLength(0);
  });

  it("discards the wider session when the installation loses a grant under the same bearer", async () => {
    const token = await personToken();
    const run = () => w.rpc(token, "tools/call", { name: "operate_create_task", arguments: {} });
    expect((await run()).json.error).toBeUndefined();
    const item = w.catalog[0]!;
    item.scopes = [...item.scopes].reverse();
    expect((await run()).json.error).toBeUndefined();
    expect(w.exchanges).toHaveLength(1);
    item.scopes = ["org:read"];
    expect((await run()).json.error?.code).toBe(-32602);
    expect(w.exchanges).toHaveLength(2);
    expect(w.seen.filter(s => s.host === "operate.test" && s.body.includes('"tools/call"'))).toHaveLength(2);
  });

  it("never reuses a policy decision, listing or exchange after a replacement installation with identical grants", async () => {
    const token = await personToken();
    // An untrusted reply changes the next policy request, independently of the grant.
    w.catalog[0]!.tools = [{ name: "create_task", effect: "write", output: "trusted" }];
    const call = () => w.rpc(token, "tools/call", { name: "operate_create_task", arguments: { title: "fixture" } });
    expect((await call()).json.error).toBeUndefined();
    expect((await call()).json.error).toBeUndefined();
    expect(w.exchanges).toHaveLength(1);
    expect(w.policy.requests).toHaveLength(1);
    const app = w.catalog[0]!;
    app.catalogBinding = "sha256:" + "c".repeat(64);
    app.installationBinding = "sha256:" + "d".repeat(64);
    expect((await call()).json.error).toBeUndefined();
    expect(w.exchanges).toHaveLength(2);
    expect(w.policy.requests).toHaveLength(2);
    expect(w.seen.filter(s => s.host === "operate.test" && s.body.includes('"tools/list"'))).toHaveLength(2);
  });

  it("keys the listing by current membership even when a principal retains the same subject and scopes", async () => {
    const listings = () => w.seen.filter(s => s.host === "operate.test" && s.body.includes('"tools/list"'));
    for (const role of ["owner", "owner", "member"] as const) {
      await w.rpc(await personToken({ ...ACME, role }), "tools/list");
      expect(listings()).toHaveLength(role === "owner" ? 1 : 2);
    }
  });
});
