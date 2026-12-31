import { describe, expect, it } from "vitest";
import { createLocalJWKSet, type JSONWebKeySet, type JWTVerifyGetKey } from "jose";
import { ACCOUNTS_EVENT_TYPES, EVENTS_AUDIENCE, MCP_AUDIENCE, MCP_ORIGIN, MCP_TOOL_SCOPES_META, UNTRUSTED_OUTPUT_META, WEBHOOK_SIGNATURE_HEADER, orgEventsChannel, type EventEnvelope } from "@admetos/contracts";
import { admetosVerifier, appAudience, appToken, createEvent, eventsClient, memoryProvider, mintAgentToken, verifyAgentToken, verifyWebhook, type RealtimeBrowserFeed } from "@admetos/sdk";
import { Browser, ISSUER, follow, location, manifest, operatorBrowser, person, registerThroughPage, setup, signInWithCode, type Env } from "@admetos/accounts/test/helpers.js";
import { httpBusPublisher } from "@admetos/accounts/src/outbox.js";
import { activeInstallation, installationGrant, removedInstallationGrant } from "@admetos/accounts/src/installations.js";
import { createApp as createBus, type QueueMessage } from "@admetos/events/src/app.js";
import type { InstallationDirectory } from "@admetos/events/src/installations.js";
import { handleQueue } from "@admetos/events/src/queue.js";
import { importSecretKey } from "@admetos/events/src/secrets.js";
import { testD1 } from "@admetos/events/test/d1.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { httpGraph } from "@admetos/mcp/src/graph.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { memoryApprovals } from "@admetos/mcp/src/govern.js";
import { memoryWaitpoints } from "@admetos/mcp/src/waitpoint.js";
import { heldNotes, approvalExample } from "./sdk-approvals.js";
import { serveApp } from "@admetos/sdk/app";
import { records } from "@admetos/sdk/records";
import { taskExample } from "./sdk-consumers.js";
import { pythonExample } from "./sdk-python.js";
import { jobs, firstReadExample } from "./sdk-reader.js";
import { residentControls, residentExample, residentRecovery } from "./sdk-resident.js";
import { saveInterruptions, type DirectoryBoundary } from "./sdk-interruptions.js";
import { followingNotes } from "../../packages/conformance/templates/notes/src/worker.js";
import { linkedExample } from "./sdk-graph.js";
import { connectGateway } from "@admetos/sdk/gateway";
import { describeAppTool, installedApps, searchAppTools } from "@admetos/sdk/discovery";
import { memoryStore } from "@admetos/sdk/storage";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import { Note, notes, webhook } from "../../packages/conformance/templates/notes/src/contract.js";
import { createService, createPublisher, registry } from "../../packages/conformance/templates/notes/src/server.js";
import { linkedNotes } from "../../packages/conformance/templates/notes/src/graph.js";
import { openNoteTurn } from "../../packages/conformance/templates/notes/src/agent.js";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { compareClients } from "./sdk-protocol.js";
import { reviewedModelEdit } from "./sdk-model.js";
import { saveNote, recoverNote } from "../../packages/conformance/templates/notes/src/client.js";

/**
 * The demo (docs/demo.md), end to end and offline: the real Accounts, event
 * bus and MCP gateway Workers, composed in one process. Fakes sit only at the
 * true edges: mail (Accounts' recording mailer), realtime (the memory
 * adapter, standing in for Ably), Govern (this test asks for agent tokens with
 * Govern's client, as Govern would), and the product apps (Operate and Stored:
 * small MCP servers and webhook receivers that use only the SDK).
 */

const EVENTS_URL = "https://events.test";
const AGENT = { id: "agt_demo_0001", name: "Ops bot" };
// A fixed test key (32 bytes of 0x07); never a real one.
const WEBHOOK_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const feed: RealtimeBrowserFeed = {
  origin: "https://live.test",
  url: (token, channels) => `https://live.test/sse?channels=${encodeURIComponent(channels.join(","))}&accessToken=${encodeURIComponent(token)}`,
};

const APP_SCOPES = ["openid", "profile", "email", "org:read", "context:read", "context:write", "events:publish", "events:subscribe"];
const GOVERN_SCOPES = ["openid", "profile", "email", "offline_access", "org:read", "agents:read", "agents:act"];

type Rpc = { jsonrpc: "2.0"; id?: number; method: string; params?: Record<string, unknown> };
type Tool = { name: string; description: string; inputSchema: object; _meta?: Record<string, unknown> };

/** A product app's MCP endpoint, as an app builds it with the SDK: verify the agent token for its own audience, then serve tools. */
function mcpServer(appId: string, jwks: JWTVerifyGetKey, tools: Tool[], call: (name: string, args: Record<string, unknown>, orgId: string, agent: { id: string; token: string }) => Promise<string>) {
  return async (req: Request): Promise<Response> => {
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
    let claims;
    try {
      claims = await verifyAgentToken(bearer, { issuer: ISSUER, audience: appAudience(appId), jwks });
    } catch {
      return new Response("unauthorized", { status: 401 });
    }
    const msg = (await req.json()) as Rpc;
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: msg.id, result });
    if (msg.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: appId, version: "1" } });
    if (msg.method === "tools/list") return reply({ tools });
    if (msg.method === "tools/call") {
      const text = await call(String(msg.params?.name), (msg.params?.arguments ?? {}) as Record<string, unknown>, claims.org.id, { id: claims.agent.id, token: bearer });
      return reply({ content: [{ type: "text", text }] });
    }
    return Response.json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not found" } });
  };
}

async function world(modern = false, eventClock?: () => number, boundary?: { directory: DirectoryBoundary; window: () => number }) {
  // ---- Accounts, the event bus and the gateway, wired to each other in process.
  let bus!: ReturnType<typeof createBus>;
  const busFetch = ((input: RequestInfo | URL, init?: RequestInit) => bus.request(String(input), init)) as typeof fetch;
  const env = await setup({ activity: { eventsUrl: EVENTS_URL, feed, fetch: busFetch } });
  const accountsFetch = ((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(env.app.request(String(input), init))) as typeof fetch;
  const jwks = createLocalJWKSet((await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);

  const { d1 } = testD1();
  const queued: QueueMessage[] = [];
  const queue = {
    async send(body: QueueMessage) {
      queued.push(body);
    },
    async sendBatch(msgs: Iterable<{ body: QueueMessage }>) {
      for (const m of msgs) queued.push(m.body);
    },
  } as unknown as Queue<QueueMessage>;
  const realtime = memoryProvider();
  const busVerifier = admetosVerifier({ issuer: ISSUER, audience: EVENTS_AUDIENCE, jwks });
  const secretKey = () => importSecretKey(WEBHOOK_KEY);
  // The bus asks Accounts about installations; production does it over a service binding (Accounts' InstallationDirectory).
  const installations: InstallationDirectory = {
    grant: async (orgId, app) => installationGrant((await env.auth.$context).adapter, orgId, app),
    removedGrant: async (orgId, app, id) => removedInstallationGrant((await env.auth.$context).adapter, orgId, app, id),
  };
  bus = createBus({
    db: d1, queue, realtime, now: eventClock, verify: (t) => busVerifier.verifyAccessToken(t), secretKey, installations,
    verifyAgentToken: (token, audience) => verifyAgentToken(token, { issuer: ISSUER, audience, jwks }),
  });

  /** The bus's queue consumer, run until nothing is left: fan-out, the realtime nudge, signed webhook deliveries. */
  const webhooks = new Map<string, (req: Request) => Promise<Response>>();
  const deliveryFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(String(input), init);
    const handler = webhooks.get(new URL(req.url).host);
    if (!handler) throw new TypeError(`no route to ${req.url}`);
    return handler(req);
  }) as typeof fetch;
  async function drainQueue() {
    for (let round = 0; queued.length && round < 20; round++) {
      const messages = queued.splice(0).map((body) => ({ body, attempts: 1, ack() {}, retry() {} })) as unknown as Message<QueueMessage>[];
      await handleQueue({ messages }, { db: d1, queue, realtime, fetch: deliveryFetch, resolve: async () => ["93.184.216.34"], secretKey, installations });
    }
  }

  // ---- An operator registers the apps from their manifests on /operator/apps (a founder action in production).
  const named = (m: unknown, name: string, mcp?: string, tools?: unknown[]) => ({ ...(m as object), name, ...(mcp ? { mcp: { url: mcp, ...(tools ? { tools } : {}) } } : {}) });
  const operator = await operatorBrowser(env);
  const register = (m: unknown) => registerThroughPage(env, m, { browser: operator });
  const govern = await register(named(manifest({ id: "govern", firstParty: true, scopes: GOVERN_SCOPES }), "Govern"));
  const gatewayClient = await register(named(manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }), "Admetos MCP"));
  const operate = await register(
    named(manifest({ id: "operate", scopes: APP_SCOPES, agentScopes: ["org:read", "context:read", "context:write"] }), "Operate", "https://operate.example.com/api/mcp", [
      // What the policy check reads (ADR 0025): completing a task is an ordinary write.
      { name: "complete_task", effect: "write", target: { argument: "urn" } },
    ]),
  );
  const stored = await register(
    named(manifest({ id: "stored", scopes: APP_SCOPES, agentScopes: ["context:read"], subscribes: ["com.admetos.operate.task.*"] }), "Stored", "https://stored.example.com/mcp"),
  );

  /** An app's backend: a 5-minute machine token for the bus from its installation, then publish. */
  async function publishAs(app: { clientId: string; clientSecret?: string }, orgId: string, event: EventEnvelope, agentToken?: string) {
    const { access_token } = await appToken({ issuer: ISSUER, clientId: app.clientId, clientSecret: app.clientSecret!, org: orgId, resource: EVENTS_AUDIENCE, scopes: ["events:publish"], fetch: accountsFetch });
    return eventsClient({ baseUrl: EVENTS_URL, token: access_token, fetch: busFetch }).publish(event, { agentToken });
  }

  // ---- Operate: an agent completes a task over MCP; Operate attaches the verified agent's proof.
  const operateLog: { tool: string; args: Record<string, unknown> }[] = [];
  const operateMcp = mcpServer(
    "operate",
    jwks,
    [{ name: "complete_task", description: "Complete a task", inputSchema: { type: "object" }, _meta: { [MCP_TOOL_SCOPES_META]: ["context:write"] } }],
    async (tool, args, orgId, agent) => {
      operateLog.push({ tool, args });
      const task = String(args.task);
      await publishAs(operate, orgId, createEvent({ source: "adm://operate", type: "com.admetos.operate.task.completed", subject: task, orgid: orgId, actortype: "agent", actorid: agent.id, data: { title: String(args.title ?? "") } }), agent.token);
      return `completed ${task}`;
    },
  );

  // ---- Stored: subscribes to Operate's completions and remembers each one, publishing that too.
  const storedState: { secret?: string; received: EventEnvelope[] } = { received: [] };
  const storedMcp = mcpServer("stored", jwks, [{ name: "recall", description: "Recall what the team knows", inputSchema: { type: "object" } }], async () => "nothing yet");
  webhooks.set("stored.example.com", async (req) => {
    const body = await req.text();
    await verifyWebhook(storedState.secret!, body, req.headers.get(WEBHOOK_SIGNATURE_HEADER));
    const event = JSON.parse(body) as EventEnvelope;
    storedState.received.push(event);
    await publishAs(stored, event.orgid, createEvent({ source: "adm://stored", type: "com.admetos.stored.memory.created", subject: `mem_${event.subject}`, orgid: event.orgid, actortype: "system", actorid: "stored", causationid: event.id, data: { from: event.id } }));
    return new Response(null, { status: 204 });
  });
  async function storedSubscribes(orgId: string) {
    const { access_token } = await appToken({ issuer: ISSUER, clientId: stored.clientId, clientSecret: stored.clientSecret!, org: orgId, resource: EVENTS_AUDIENCE, scopes: ["events:subscribe"], fetch: accountsFetch });
    const res = await bus.request("/v1/subscriptions", {
      method: "POST",
      headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" },
      body: JSON.stringify({ filter: "com.admetos.operate.task.completed", endpoint: "https://stored.example.com/admetos/events" }),
    });
    expect(res.status).toBe(201);
    storedState.secret = ((await res.json()) as { secret: string }).secret;
  }

  // ---- The gateway, reaching Accounts and the apps' MCP endpoints in process.
  const gatewayLog: Record<string, unknown>[] = [];
  const appsByHost: Record<string, (req: Request) => Promise<Response>> = { "operate.example.com": operateMcp, "stored.example.com": storedMcp };
  const graphReads: { app: string; orgId: string; role: string; scope: string }[] = [];
  const policy = memoryPolicy();
  const decisions = memoryApprovals();
  const waitpoints = memoryWaitpoints();
  const gateway = createGateway({
    ...(modern ? { mcp: mcp20260728 } : {}),
    origin: MCP_ORIGIN,
    issuer: ISSUER,
    verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
    graph: httpGraph({ eventsUrl: EVENTS_URL, fetch: async (url, init) => {
      const bearer = new Headers(init?.headers).get("authorization")!.slice(7);
      const { app, org, scope } = await busVerifier.verifyAccessToken(bearer, ["events:read"]);
      if (!app) throw new Error("Graph reads use a machine credential");
      graphReads.push({ app, orgId: org.id, role: org.role, scope });
      return busFetch(url, init);
    } }),
    // Exercise a fresh app listing and downstream session for each interrupted change.
    ...(boundary ? { listCacheMs: 0, sessionCacheMs: 0, limiter: memoryLimiter({ now: boundary.window }) } : {}),
    accounts: httpAccounts({
      issuer: ISSUER, clientId: gatewayClient.clientId, clientSecret: gatewayClient.clientSecret!,
      fetch: boundary ? (input, init) => boundary.directory(new URL(String(input)).pathname, () => accountsFetch(input, init)) : accountsFetch,
    }),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(String(input), init);
      const app = appsByHost[new URL(req.url).host];
      if (!app) throw new TypeError(`no route to ${req.url}`);
      return app(req);
    }) as typeof fetch,
    // Both apps' hosts resolve to a public address (the gateway checks on every call).
    resolve: async () => ["93.184.216.34"],
    // The floor rules in process; deployed, the gateway asks Govern.
    policy, approvals: decisions, waitpoints,
    log: (e) => gatewayLog.push(e),
  });
  async function rpc(token: string, slug: string, method: string, params: Record<string, unknown> = {}) {
    const res = await gateway.fetch(
      new Request(`${MCP_ORIGIN}/${slug}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    return { status: res.status, json: (await res.json()) as { result?: Record<string, unknown>; error?: { message: string } } };
  }

  // ---- Govern's side, faked: it has authenticated the agent and asks Accounts for a token.
  const governMints = (org: string, resource: string) =>
    mintAgentToken({ issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, org, agent: AGENT, resource, fetch: accountsFetch });

  return { env, bus, realtime, queued, drainQueue, publishAs, operate, stored, operateLog, storedState, storedSubscribes, gatewayLog, rpc, governMints,
    register, appsByHost, gateway, jwks, busFetch, accountsFetch, webhooks, graphReads, policy, decisions, waitpoints };
}

/** Beat 1: sign up with email, follow the emailed link, create the org from the console. */
async function signUpAndCreateOrg(env: Env, who: { name: string; email: string; org: string; slug: string }) {
  const browser = new Browser(env);
  // Email first, a code by email, then a name: the account comes with a personal workspace.
  const signedIn = await signInWithCode(env, browser, who.email, { name: who.name });
  const home = await follow(browser, location(signedIn));
  expect(new URL(home.url).pathname).toBe("/");
  const html = await home.res.text();
  expect(html).toContain(`${who.name}&#39;s workspace`);
  expect(html).toContain("Create a workspace");
  const created = await browser.post("/orgs", { name: who.org, slug: who.slug });
  expect(location(created)).toBe(`${ISSUER}/orgs/${who.slug}`);
  const row = env.sqlite.prepare(`select "id" from "organization" where "slug" = ?`).get(who.slug) as { id: string };
  return { browser, orgId: row.id };
}

/** Beat 2: the owner installs an app from its install page. */
async function installApp(browser: Browser, appId: string, appName: string, orgId: string) {
  const page = await browser.fetch(`/install?app=${appId}`);
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain(appName);
  const reviewedGrant = /name="reviewedGrant" value="([^"]+)"/.exec(html)?.[1];
  expect(reviewedGrant).toBeTruthy();
  const res = await browser.post("/install", { app: appId, organizationId: orgId, reviewedGrant: reviewedGrant! });
  expect(res.status).toBe(303);
}

const APPS = [["govern", "Govern"], ["operate", "Operate"], ["stored", "Stored"]] as const;
const rowIds = (html: string) => [...html.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1]);

/**
 * The text of the page section headed `heading` (a `<section aria-labelledby>`
 * whose heading says it), tags stripped. Undefined when there is none.
 */
function section(html: string, heading: string): string | undefined {
  for (const m of html.matchAll(/<section\b[^>]*aria-labelledby="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)) {
    const text = (fragment: string) => fragment.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const head = new RegExp(`<h[1-6][^>]*id="${m[1]}"[^>]*>([\\s\\S]*?)</h[1-6]>`).exec(m[2]!);
    if (head && text(head[1]!.replace(/<span class="ui-count">[\s\S]*?<\/span>/, "")) === heading) return text(m[2]!);
  }
  return undefined;
}

describe("the demo", () => {
  // This end-to-end trial includes two sign-ups, three app installations and
  // event delivery. Keep a finite budget for the whole workflow on shared CI.
  it("sign in, set up the org, add an agent, watch it work across apps", { timeout: 15_000 }, async () => {
    const w = await world();
    const { env } = w;

    // 1. Sign up and create the org.
    const owner = await signUpAndCreateOrg(env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });

    // 2. Install the apps: Govern (vouches for agents), Operate and Stored (do the work).
    for (const [id, name] of APPS) await installApp(owner.browser, id, name, owner.orgId);
    const orgPage = await (await owner.browser.fetch("/orgs/acme")).text();
    for (const [, name] of APPS) expect(orgPage).toContain(name);
    await w.storedSubscribes(owner.orgId);

    // 3. Add an agent: Govern asks Accounts for the agent's token for the org's one MCP address.
    const gatewayToken = (await w.governMints("acme", MCP_AUDIENCE)).access_token;
    const principals = env.sqlite.prepare(`select "agentId", "organizationId", "status" from "agentPrincipal"`).all();
    expect(principals).toEqual([{ agentId: AGENT.id, organizationId: owner.orgId, status: "active" }]);
    expect(section(await (await owner.browser.fetch("/orgs/acme")).text(), "Agents")).toContain(AGENT.name);

    // 4. The agent connects to https://mcp.admetos.org/acme: nine fixed tools, then it finds both apps' tools by intent.
    const init = await w.rpc(gatewayToken, "acme", "initialize", { protocolVersion: "2025-06-18" });
    expect(init.status).toBe(200);
    const listed = await w.rpc(gatewayToken, "acme", "tools/list");
    expect(((listed.json.result?.tools ?? []) as { name: string }[]).map((t) => t.name).sort()).toEqual([
      "admetos_approval",
      "admetos_brief",
      "admetos_call",
      "admetos_describe",
      "admetos_fitness",
      "admetos_object",
      "admetos_related",
      "admetos_search",
      "admetos_undo",
    ]);
    const found = await w.rpc(gatewayToken, "acme", "tools/call", { name: "admetos_search", arguments: { query: "complete a task" } });
    expect(JSON.stringify(found.json.result)).toContain("operate_complete_task");
    const all = await w.rpc(gatewayToken, "acme/all", "tools/list");
    const allNames = ((all.json.result?.tools ?? []) as { name: string }[]).map((t) => t.name);
    expect(allNames).toEqual(expect.arrayContaining(["operate_complete_task", "stored_recall"]));
    expect(w.gatewayLog).toEqual([]);

    // 5. It completes a task in Operate. Operate publishes the fact; the bus fans it out; Stored hears it and remembers.
    const called = await w.rpc(gatewayToken, "acme", "tools/call", { name: "operate_complete_task", arguments: { task: "tsk_launch", title: "Ship the launch post" } });
    // Operate's tools are not declared trusted, so the gateway says which label it recorded (ADR 0040, 0077).
    expect(called.json.result).toEqual({ content: [{ type: "text", text: "completed tsk_launch" }], _meta: { [UNTRUSTED_OUTPUT_META]: { since: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), app: "operate", tool: "complete_task" } } });
    expect(w.operateLog).toEqual([{ tool: "complete_task", args: { task: "tsk_launch", title: "Ship the launch post" } }]);
    await w.drainQueue();
    expect(w.storedState.received.map((e) => e.type)).toEqual(["com.admetos.operate.task.completed"]);

    // 6. A member watches it in the org's activity: newest first, summaries only, live.
    const activity = await owner.browser.fetch("/orgs/acme/activity");
    expect(activity.status).toBe(200);
    const html = await activity.text();
    expect(html).toMatch(/<span>Stored memory\.created <small><time/);
    expect(html).toMatch(/<span>Operate task\.completed <small><time/);
    expect(html).toContain("<code>tsk_launch</code></small></span> <span>Agent</span></li>");
    expect(html).toContain(" <span>App</span></li>");
    expect(w.storedState.received[0]).toMatchObject({ actorid: AGENT.id, actortype: "agent" });
    expect(rowIds(html)).toHaveLength(2);
    expect(html).not.toContain("Ship the launch post");
    const live = new URL(/data-live="([^"]+)"/.exec(html)![1]!.replaceAll("&amp;", "&"));
    expect(live.searchParams.get("channels")).toBe(orgEventsChannel(owner.orgId));

    // A plain member sees the same rows.
    const member = await person(env, "bea@acme.example");
    await env.auth.api.addMember({ body: { userId: member.id, organizationId: owner.orgId, role: "member" } });
    const memberFeed = await member.browser.fetch("/orgs/acme/activity/feed");
    expect(memberFeed.status).toBe(200);
    expect(rowIds(await memberFeed.text())).toEqual(rowIds(html));

    // 7. The realtime nudges went to the org's channel, summaries only.
    const nudges = w.realtime.messages.filter((m) => m.channel === orgEventsChannel(owner.orgId));
    expect(nudges.map((m) => m.name)).toEqual(["com.admetos.operate.task.completed", "com.admetos.stored.memory.created"]);
    for (const n of nudges) expect(Object.keys(n.data as object).sort()).toEqual(["id", "source", "subject", "time", "type"]);
  });

  it("shows another org nothing of it", async () => {
    const w = await world();
    const { env } = w;
    const owner = await signUpAndCreateOrg(env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    for (const [id, name] of APPS) await installApp(owner.browser, id, name, owner.orgId);
    await w.storedSubscribes(owner.orgId);
    const token = (await w.governMints("acme", MCP_AUDIENCE)).access_token;
    await w.rpc(token, "acme", "tools/call", { name: "operate_complete_task", arguments: { task: "tsk_secret" } });
    await w.drainQueue();

    const stranger = await signUpAndCreateOrg(env, { name: "Cy", email: "cy@globex.example", org: "Globex", slug: "globex" });
    for (const path of ["/orgs/acme/activity", "/orgs/acme/activity/feed"]) {
      const res = await stranger.browser.fetch(path);
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain("tsk_secret");
    }
    const own = await stranger.browser.fetch("/orgs/globex/activity");
    expect(own.status).toBe(200);
    const ownHtml = await own.text();
    expect(rowIds(ownHtml)).toEqual([]);
    expect(ownHtml).not.toContain("tsk_secret");

    // The agent's gateway token is for acme's address alone, and Govern cannot get it one in globex, where Govern is not installed.
    expect((await w.rpc(token, "globex", "tools/list")).status).toBe(403);
    await expect(w.governMints("globex", MCP_AUDIENCE)).rejects.toThrow(/invalid_grant/);
    // No realtime nudge reached globex's channel.
    expect(w.realtime.messages.filter((m) => m.channel === orgEventsChannel(stranger.orgId))).toEqual([]);
  });

  it("stops delivering to an app the moment the workspace removes it", async () => {
    const w = await world();
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    for (const [id, name] of APPS) await installApp(owner.browser, id, name, owner.orgId);
    await w.storedSubscribes(owner.orgId);
    const token = (await w.governMints("acme", MCP_AUDIENCE)).access_token;

    // A machine token Stored's backend got before the removal; it has not expired.
    const accountsFetch = ((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(w.env.app.request(String(input), init))) as typeof fetch;
    const busFetch = ((input: RequestInfo | URL, init?: RequestInit) => w.bus.request(String(input), init)) as typeof fetch;
    const { access_token } = await appToken({ issuer: ISSUER, clientId: w.stored.clientId, clientSecret: w.stored.clientSecret!, org: owner.orgId, resource: EVENTS_AUDIENCE, scopes: ["events:publish"], fetch: accountsFetch });

    // Stored is removed while Operate's completion is on its way: nothing reaches it, queued or not.
    await w.rpc(token, "acme", "tools/call", { name: "operate_complete_task", arguments: { task: "tsk_after" } });
    expect((await owner.browser.post("/orgs/acme/apps/remove", { app: "stored" })).status).toBe(303);
    await w.drainQueue();
    expect(w.storedState.received).toEqual([]);
    // And its token can no longer publish.
    const late = createEvent({ source: "adm://stored", type: "com.admetos.stored.memory.created", orgid: owner.orgId, actortype: "system", actorid: "stored" });
    await expect(eventsClient({ baseUrl: EVENTS_URL, token: access_token, fetch: busFetch }).publish(late)).rejects.toThrow(/publish failed: 403/);
  });

  it("requires both an installed publisher and matching app-bound agent proof for agent activity", async () => {
    const w = await world();
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    for (const [id, name] of APPS.slice(0, 2)) await installApp(owner.browser, id, name, owner.orgId);

    // Operate's machine token alone cannot assert an agent identity.
    const asAgent = createEvent({ source: "adm://operate", type: "com.admetos.operate.task.completed", subject: "tsk_1", orgid: owner.orgId, actortype: "agent", actorid: AGENT.id });
    await expect(w.publishAs(w.operate, owner.orgId, asAgent)).rejects.toThrow(/publish failed: 403/);

    // And the agent's own token is for an app's audience, never the bus's.
    const agentToken = (await w.governMints("acme", appAudience("operate"))).access_token;
    const unrelated = (await w.governMints("acme", MCP_AUDIENCE)).access_token;
    await expect(w.publishAs(w.operate, owner.orgId, asAgent, unrelated)).rejects.toThrow(/publish failed: 401/);
    await expect(w.publishAs(w.operate, owner.orgId, { ...asAgent, actorid: "agt_other0001" }, agentToken)).rejects.toThrow(/publish failed: 403/);
    const direct = await w.bus.request("/v1/events", {
      method: "POST",
      headers: { authorization: `Bearer ${agentToken}`, "content-type": "application/json" },
      body: JSON.stringify({ events: [asAgent] }),
    });
    expect(direct.status).toBe(401);
    await expect(w.governMints("acme", EVENTS_AUDIENCE)).rejects.toThrow(/invalid_target/);
  });
});

export type DemoWorld = Awaited<ReturnType<typeof world>>;

describe("application SDK", () => {
  it.each([false, true])("observes saves across service interruptions (per-request MCP %s)", async modern => {
    // Give each independent scenario its own minute on the local rate limiter.
    let time = 0;
    const fixture: { directory: DirectoryBoundary; window: () => number } = { directory: (_path, run) => run(), window: () => time };
    const w = await world(modern, undefined, fixture);
    const product = await w.register(notes.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, product.appId, notes.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, product.appId);
    await saveInterruptions(w, {
      modern, product, installation: installation!, agentId: AGENT.id, bus: EVENTS_URL,
      directory(f) { time += 60_000; fixture.directory = f; },
    });
  }, 180_000);

  it.each([false, true])("limits a resident host to matched current results (per-request MCP %s)", async modern => {
    let time = 0;
    const w = await world(modern, undefined, { directory: (_path, run) => run(), window: () => time });
    const product = await w.register(jobs.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, product.appId, jobs.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, product.appId);
    await residentControls(w, installation!, AGENT.id, modern, () => { time += 60_000; });
  }, 180_000);

  it.each([false, true])("recovers a resident host during an outstanding read (per-request MCP %s)", async modern => {
    const w = await world(modern);
    const product = await w.register(jobs.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, product.appId, jobs.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, product.appId);
    await residentRecovery(w, installation!, AGENT.id, modern);
  }, 60_000);

  it.each(["general", "projected", "per-request"] as const)("runs one Job Desk read through the resident host (%s)", async mode => {
    const w = await world(mode === "per-request");
    const product = await w.register(jobs.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, product.appId, jobs.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, product.appId);
    await residentExample(w, installation!, AGENT.id, mode);
  }, 30_000);

  it.each([false, true])("reads one existing product as an installed person and agent (per-request MCP %s)", async modern => {
    const w = await world(modern);
    const product = await w.register(jobs.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, product.appId, jobs.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, product.appId);
    expect(installation?.tools?.map(t => t.name)).toEqual(["status"]);
    expect(installation?.scopes.slice().sort()).toEqual(["context:read", "events:subscribe"]);
    await firstReadExample(w, installation!, AGENT.id, modern);
  }, 15_000);

  it.runIf(process.env.ADMETOS_AGENT_PYTHON)("passes a held edit between Python and TypeScript over one journal", async () => {
    const w = await world();
    const product = await w.register(notes.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, notes.manifest.id, notes.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, product.appId);
    await pythonExample(w, installation!, AGENT.id, process.env.ADMETOS_AGENT_PYTHON!);
  }, 120_000);

  it("recovers task completions across lost acknowledgements and withdraws the installed worker", async () => {
    let now = Date.now();
    const w = await world(false, () => now);
    const product = await w.register(followingNotes.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, "operate", "Operate", owner.orgId);
    await installApp(owner.browser, product.appId, followingNotes.manifest.name, owner.orgId);
    const adapter = (await w.env.auth.$context).adapter;
    const installation = await activeInstallation(adapter, owner.orgId, product.appId);
    const grant = await installationGrant(adapter, owner.orgId, product.appId);
    await taskExample(w, {
      bus: EVENTS_URL, product, installation: installation!, filters: grant!.subscribes,
      advance(ms) { now += ms; },
      async withdraw() { expect((await owner.browser.post("/orgs/acme/apps/remove", { app: product.appId })).status).toBe(303); },
    });
  }, 30_000);

  it.each([false, true])("continues a held record after an independent decision and fresh checks (per-request MCP %s)", async modern => {
    const w = await world(modern);
    const product = await w.register(heldNotes.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, product.appId, heldNotes.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, product.appId);
    await approvalExample(w, { modern, orgId: owner.orgId, agentId: AGENT.id, installation: installation! });
  }, 30_000);

  it.each([false, true])("uses a task from another product for one reviewed note and shares only a card (per-request MCP %s)", async modern => {
    const w = await world(modern);
    const product = await w.register(linkedNotes.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, "operate", "Operate", owner.orgId);
    await installApp(owner.browser, product.appId, linkedNotes.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, product.appId);
    await linkedExample(w, {
      modern, bus: EVENTS_URL, orgId: owner.orgId, agentId: AGENT.id, product, installation: installation!,
      async withdraw() { expect((await owner.browser.post("/orgs/acme/apps/remove", { app: product.appId })).status).toBe(303); },
    });
  }, 20_000);

  it.each([false, true])("reports one live agent action with a verified machine publisher (per-request MCP %s)", async modern => {
    const w = await world(modern);
    const product = await w.register(notes.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, product.appId, notes.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, product.appId);
    const store = memoryStore();
    store.transaction((tx) => {
      registry.install(tx, { orgId: owner.orgId, accountsId: installation!.id, scopes: installation!.scopes, expectedRevision: 0 });
      registry.admitAgent(tx, owner.orgId, AGENT.id);
    });
    // This live action and the starter's deferred system notice are separate examples.
    const db = records({ app: notes, kind: "note", schema: Note, schemaVersion: 1, store, current: registry.authorize });
    const service = serveApp(notes, {
      issuer: ISSUER, jwks: w.jwks, authorize: (req) => store.transaction((tx) => registry.authorize(tx, req)),
      agentEvents: {
        byTool: { save: notes.manifest.events.publishes[0]!.type }, eventsUrl: EVENTS_URL,
        fetch: w.busFetch, onRequest: () => {},
        machineToken: async (org) => (await appToken({ issuer: ISSUER, clientId: product.clientId, clientSecret: product.clientSecret!,
          org, resource: EVENTS_AUDIENCE, scopes: ["events:publish"], fetch: w.accountsFetch })).access_token,
      },
      handlers: {
        async save(ctx, input) {
          const receipt = await db.change(ctx, input.version, input.value);
          await ctx.reportAsAgent?.({ id: receipt.id, time: receipt.committedAt, data: { version: receipt.version } });
          return receipt;
        },
        get(ctx) { const { version, value } = db.read(ctx); return { version, value }; },
        receipt(ctx, input) { return { receipt: db.receipt(ctx, input.requestId) }; },
      },
    });
    w.appsByHost[new URL(notes.manifest.mcp.url).host] = service.fetch;
    const token = (await w.governMints("acme", MCP_AUDIENCE)).access_token;
    const client = await connectGateway({
      slug: "acme", token, mode: "all", fetch: (url, init) => w.gateway.fetch(new Request(url, init)),
      ...(modern ? { mcp: mcp20260728 } : {}),
    });
    expect(client.protocolVersion).toBe(modern ? mcp20260728.version : "2025-11-25");
    expect(client.catalogVersion).toBe(1);
    const urn = "urn:admetos:fieldnotes:note:announcement";
    const save = { urn, requestId: "announce", version: 0, value: { text: "One" } };
    const saved = await client.call(notes, "save", save);
    expect(saved).toMatchObject({ kind: "result", value: { principal: { kind: "agent", id: AGENT.id } } });
    const retry = await client.call(notes, "save", save);
    if (saved.kind !== "result") throw new Error("Expected a receipt");
    expect(retry).toMatchObject({ kind: "result", value: saved.value });
    if (modern) await compareClients(w.gateway, token, save, saved.value);
    const activity = await (await owner.browser.fetch("/orgs/acme/activity")).text();
    expect(activity).toContain(" <span>Agent</span></li>");
    expect(rowIds(activity)).toHaveLength(1);
  }, 15_000);

  it.each([false, true])("installs a third-party app, discovers it, reconciles an agent's lost reply, publishes once and withdraws access (per-request MCP %s)", async modern => {
    const w = await world(modern);
    const protocol = modern ? { mcp: mcp20260728 } : {};
    const registered = await w.register(notes.manifest);
    const owner = await signUpAndCreateOrg(w.env, { name: "Ada", email: "ada@acme.example", org: "Acme", slug: "acme" });
    await installApp(owner.browser, "govern", "Govern", owner.orgId);
    await installApp(owner.browser, notes.manifest.id, notes.manifest.name, owner.orgId);
    const installation = await activeInstallation((await w.env.auth.$context).adapter, owner.orgId, registered.appId);
    expect(installation?.tools?.map((t) => t.name)).toEqual(["get", "receipt", "save"]);
    const token = (await w.governMints("acme", MCP_AUDIENCE)).access_token;
    const store = memoryStore();
    // This test has one installation and one verified agent. Mirror withdrawal on the owner too.
    const stamp = store.transaction((tx) => {
      const active = registry.install(tx, { orgId: owner.orgId, accountsId: installation!.id, scopes: installation!.scopes, expectedRevision: 0 });
      registry.admitAgent(tx, owner.orgId, AGENT.id);
      return active;
    });
    expect(stamp.installationId).not.toBe(installation!.id);
    const beforeRemoval = (await w.governMints("acme", appAudience(registered.appId))).access_token;
    const busToken = await appToken({ issuer: ISSUER, clientId: registered.clientId, clientSecret: registered.clientSecret!,
      org: owner.orgId, resource: EVENTS_AUDIENCE, scopes: ["events:subscribe"], fetch: w.accountsFetch });
    const filter = ACCOUNTS_EVENT_TYPES.installationRemoved;
    const subscribed = await w.bus.request("/v1/subscriptions", {
      method: "POST", headers: { authorization: "Bearer " + busToken.access_token, "content-type": "application/json" },
      body: JSON.stringify({ filter, endpoint: webhook }),
    });
    expect(subscribed.status).toBe(201);
    const { secret } = await subscribed.json() as { secret: string };
    const app = createService({
      issuer: ISSUER, jwks: w.jwks, store,
      permit: (_tx, { principal }) => principal.kind === "agent" && principal.id === AGENT.id && principal.org.id === owner.orgId,
      lookup: ({ orgId, type }) => orgId === owner.orgId && type === filter ?
        { orgId, filter, installationId: stamp.installationId, secret } : null,
    });
    const endpoint = new URL(notes.manifest.mcp.url);
    w.webhooks.set(endpoint.host, app.fetch);
    const listDirect = () => app.fetch(new Request(endpoint, {
      method: "POST", headers: { authorization: "Bearer " + beforeRemoval, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }));
    expect((await listDirect()).status).toBe(200);
    let saves = 0;
    w.appsByHost[endpoint.host] = async (req) => {
      const msg = await req.clone().json() as { params?: { name?: string } };
      if (msg.params?.name === "save") saves++;
      return app.fetch(req);
    };
    let lose = true;
    const fetchGateway: typeof fetch = async (url, init) => {
      const response = await w.gateway.fetch(new Request(url, init));
      if (lose && typeof init?.body === "string" && JSON.parse(init.body).params?.name === "fieldnotes_save") {
        lose = false;
        throw new Error("connection interrupted after commit");
      }
      return response;
    };
    const client = await connectGateway({ slug: "acme", token, mode: "all", fetch: fetchGateway, ...protocol });
    const names: string[] = [];
    for await (const tool of client.tools()) names.push(tool.name);
    expect(names).toContain("fieldnotes_save");
    const appId = notes.manifest.id;
    expect(await installedApps(client)).toContainEqual({ id: appId, name: notes.manifest.name });
    expect(await searchAppTools(client, { appId, limit: 1 })).toMatchObject({
      kind: "ready", matches: 3, truncated: true, tools: [{ tool: "get", direct: true, readOnlyHint: true }],
    });
    expect(await describeAppTool(client, { appId, tool: "save" })).toMatchObject({
      app: appId, name: "fieldnotes_save", inputSchema: notes.catalog.find((item) => item.name === "save")!.inputSchema,
    });
    const urn = "urn:admetos:fieldnotes:note:first";
    const caller = { orgId: owner.orgId, principal: { kind: "agent" as const, id: AGENT.id }, store: memoryStore() };
    const saved = await saveNote(client, caller, urn, "First note", "request-1");
    expect(saved).toMatchObject({
      kind: "reconciliation", saved: { kind: "indeterminate" }, evidence: { kind: "match" },
      check: { kind: "result", value: { receipt: {
        subject: urn, orgId: owner.orgId, principal: { id: AGENT.id, kind: "agent" }, version: 1,
      } } },
    });
    expect(saves).toBe(1);
    // A caller returning to the handshake version can still confirm its original intention.
    const other = await connectGateway({ slug: "acme", token, mode: "all", fetch: fetchGateway });
    expect(await recoverNote(other, caller, urn, "request-1")).toMatchObject({ kind: "reconciliation", evidence: { kind: "match" } });
    expect(await saveNote(other, caller, urn, "First note", "request-1")).toMatchObject({ kind: "reconciliation", evidence: { kind: "match" } });
    expect(await saveNote(other, caller, urn, "New text", "request-1")).toEqual({ kind: "conflict" });
    expect(await recoverNote(other, caller, urn, "different")).toEqual({ kind: "unknown" });
    const logged = JSON.stringify(caller.store.snapshotForTests());
    expect(logged).not.toContain("First note");
    expect(logged).not.toContain(token);
    expect(saves).toBe(1);
    expect(await client.call(notes, "get", { urn })).toMatchObject({
      kind: "result", value: { version: 1, value: { text: "First note" } }, untrusted: { app: "fieldnotes", tool: "get" },
    });
    // A host pins a single exact change, independently of any proposal or returned content.
    const edit = { urn, version: 1, requestId: "request-2", value: { text: "Reviewed edit" } };
    const agentHost = {
      issuer: ISSUER, jwks: w.jwks, slug: "acme", orgId: owner.orgId, agentId: AGENT.id, store: caller.store,
      token: () => token, durationMs: 10_000, fetch: fetchGateway, catalogCheck: "page" as const, ...protocol,
    };
    const second = { expectedVersion: 1, idempotencyKey: "request-2" };
    const denied = await openNoteTurn(agentHost, edit);
    await expect(denied.submit("save", { ...edit, value: { text: "Different" } }, second)).rejects.toMatchObject({ code: "forbidden" });
    expect(saves).toBe(1);
    await reviewedModelEdit(agentHost, { urn, version: 1, requestId: edit.requestId }, edit.value.text,
      [token, beforeRemoval, registered.clientId, registered.clientSecret!, secret]);
    const again = await openNoteTurn(agentHost, edit);
    expect(await again.submit("save", edit, second)).toMatchObject({ kind: "observe" });
    expect(saves).toBe(2);
    // Send both committed record versions, lose the first real acknowledgement
    // and retry only when due. The bus must fan each durable id out once.
    let now = Date.now(), tokenRequests = 0;
    const attempted: EventEnvelope[][] = [];
    const accepted: string[][] = [];
    const publisher = createPublisher({
      store, issuer: ISSUER, eventsUrl: EVENTS_URL, now: () => now,
      clientId: registered.clientId, clientSecret: registered.clientSecret!,
      fetch: async (input, init) => {
        if (String(input).startsWith(ISSUER + "/")) {
          tokenRequests++;
          return w.accountsFetch(input, init);
        }
        attempted.push(JSON.parse(String(init?.body)).events);
        const result = await w.busFetch(input, init);
        accepted.push((await result.clone().json() as { accepted: string[] }).accepted);
        if (attempted.length === 1) throw new Error("lost event acknowledgement");
        return result;
      },
      onRequest: () => {},
    });
    expect(await publisher.drain({ batchSize: 16 })).toMatchObject({ claimed: 2, pending: 2 });
    expect(await publisher.drain({ batchSize: 16 })).toMatchObject({ claimed: 0 });
    now = publisher.nextAttemptAt()!;
    expect(await publisher.drain({ batchSize: 16 })).toMatchObject({ claimed: 2, sent: 2 });
    expect(await publisher.drain()).toMatchObject({ claimed: 0 });
    expect(tokenRequests).toBe(2);
    expect(attempted[0]?.map((e) => e.data?.version).sort()).toEqual([1, 2]);
    const byId = (events: EventEnvelope[]) => Object.fromEntries(events.map((event) => [event.id, event]));
    expect(byId(attempted[0]!)).toEqual(byId(attempted[1]!));
    expect(accepted).toEqual(attempted.map((events) => events.map((event) => event.id)));
    for (const id of accepted[0]!) expect(w.queued.filter((m) => m.kind === "fanout" && m.id === id)).toHaveLength(1);
    const wrong = { slug: "elsewhere", token, fetch: fetchGateway };
    await expect(connectGateway(wrong)).rejects.toMatchObject({ code: "forbidden" });
    expect((await owner.browser.post("/orgs/acme/apps/remove", { app: notes.manifest.id })).status).toBe(303);
    const accountsPublisher = httpBusPublisher({
      eventsUrl: EVENTS_URL, token: async (o) => (await w.env.auth.api.platformBusToken({ body: { org: o } })).token,
      fetch: w.busFetch,
    });
    expect(await w.env.auth.security.outbox.drain(accountsPublisher)).toBeGreaterThanOrEqual(1);
    await w.drainQueue();
    expect(store.transaction((tx) => registry.state(tx, owner.orgId)?.status)).toBe("removed");
    expect((await listDirect()).status).toBe(403);
    expect((await client.call(notes, "get", { urn })).kind).not.toBe("result");
    const recovered = await recoverNote(client, caller, urn, "request-1");
    expect(recovered).toMatchObject({ kind: "reconciliation", evidence: undefined });
    expect(saves).toBe(2);
    expect(JSON.stringify(w.gatewayLog)).not.toContain(token);
  }, 15_000);
});
