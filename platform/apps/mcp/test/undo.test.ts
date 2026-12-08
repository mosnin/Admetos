import { beforeEach, describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify } from "jose";
import {
  ACCESS_TOKEN_TYPE,
  AGENT_ROLE,
  COMPENSATION_META,
  IDEMPOTENCY_META,
  JOURNAL_META,
  MCP_AUDIENCE,
  PendingApproval,
  TOKEN_EXCHANGE_GRANT,
  agentSubject,
  connectionsToolDeclarations,
  type OrgClaim,
  type PolicyRequest,
} from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { httpAccounts } from "../src/accounts.js";
import { createGateway, gatewayTokenVerifier, type CatalogApp } from "../src/gateway.js";
import { memoryPolicy } from "../src/policy.js";
import { memoryApprovals } from "../src/govern.js";
import { memoryWaitpoints } from "../src/waitpoint.js";
import { memoryJournal } from "../src/journal.js";

/**
 * ADR 0032 end to end through the gateway: an agent opens a GitHub pull
 * request through the connections app, the gateway journals the call with its
 * inverse built from GitHub's answer, and `admetos_undo` closes the pull
 * request again, through policy and approval like any call, once.
 */

const ISSUER = "https://accounts.admetos.org";
const ORIGIN = "https://mcp.admetos.org";
const GATEWAY = { id: "cl_gateway", secret: "gateway-secret-not-real" };
const ACME: OrgClaim = { id: "org_acme0001", slug: "acme", name: "Acme", role: "owner" };
const AGENT = { id: "agt_live_bot00001", name: "Release bot" };
const OTHER = { id: "agt_live_bot00002", name: "Other bot" };

const keys = await generateKeyPair("ES256");
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "k1", alg: "ES256", use: "sig" }] });
const sign = (claims: Record<string, unknown>, aud: string, sub: string) =>
  new SignJWT({ jti: crypto.randomUUID(), ...claims }).setProtectedHeader({ alg: "ES256", kid: "k1", typ: "at+jwt" }).setIssuer(ISSUER).setAudience(aud).setSubject(sub).setIssuedAt().setExpirationTime("5m").sign(keys.privateKey);
const agentToken = (agent = AGENT) => sign({ client_id: "cl_govern", app: "govern", scope: "org:read context:read", org: { ...ACME, role: AGENT_ROLE }, agent }, MCP_AUDIENCE, agentSubject(agent.id));
const personToken = () => sign({ client_id: "cl_claude", scope: "openid org:read context:read context:write", org: ACME }, MCP_AUDIENCE, "usr_ada00001");

const GITHUB_TOOLS = ["github_create_pull_request", "github_close_pull_request", "github_create_an_issue"];
const PR = { owner: "acme-inc", repo: "site", title: "Fix the build", head: "feature", base: "main" };

function world() {
  const catalog: CatalogApp[] = [
    { id: "connections", name: "Connections", mcp: "https://connections.test/mcp", scopes: ["connections:use"], tools: connectionsToolDeclarations().filter((d) => GITHUB_TOOLS.includes(d.name)) },
  ];
  // GitHub, behind the connections service: its MCP answers in the service's shape, `{data, receipt}`.
  const pulls = new Map<number, { state: "open" | "closed"; title: string }>();
  const calls: { name: string; args: Record<string, unknown>; sub: string; idempotencyKey?: unknown }[] = [];
  let receipts = 0;
  const served = { close: true };
  async function connections(req: Request): Promise<Response> {
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
    const claims = await jwtVerify(bearer, jwks, { issuer: ISSUER, audience: appAudience("connections") }).then((r) => r.payload, () => undefined);
    if (!claims) return new Response("unauthorized", { status: 401 });
    const msg = (await req.json()) as { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> } };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown, headers: Record<string, string> = {}) => Response.json({ jsonrpc: "2.0", id: msg.id, result }, { headers });
    if (msg.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "connections", version: "1" } }, { "mcp-session-id": "sess-connections" });
    if (msg.method === "tools/list") return reply({ tools: GITHUB_TOOLS.filter((t) => served.close || t !== "github_close_pull_request").map((name) => ({ name, inputSchema: { type: "object" } })) });
    const name = msg.params?.name ?? "";
    const args = msg.params?.arguments ?? {};
    calls.push({ name, args, sub: String(claims.sub), idempotencyKey: msg.params?._meta?.[IDEMPOTENCY_META] });
    const answer = (ok: boolean, body: Record<string, unknown>) =>
      reply({ content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: { ...body, receipt: `rcp_${++receipts}` }, isError: !ok });
    if (name === "github_create_pull_request") {
      const number = 16 + pulls.size + 1;
      pulls.set(number, { state: "open", title: String(args.title) });
      return answer(true, { data: { number, html_url: `https://github.com/acme-inc/site/pull/${number}` } });
    }
    if (name === "github_close_pull_request") {
      const pr = pulls.get(Number(args.pull_number));
      if (!pr) return answer(false, { error: { code: "provider_error", message: "the tool failed" } });
      pr.state = "closed";
      return answer(true, { data: { number: args.pull_number, state: "closed" } });
    }
    if (name === "github_create_an_issue") return answer(true, { data: { number: 3 } });
    return Response.json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "nope" } });
  }

  async function accounts(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const verify = async (token: string) => (await jwtVerify(token, jwks, { issuer: ISSUER, audience: MCP_AUDIENCE, typ: "at+jwt" })).payload;
    if (url.pathname === "/mcp/apps") {
      const ok = await verify(/^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "").catch(() => undefined);
      return ok ? Response.json({ org: ACME, apps: catalog }) : Response.json({ error: "invalid_token" }, { status: 401 });
    }
    if (url.pathname === "/oauth2/token") {
      const form = new URLSearchParams(await req.text());
      if (form.get("grant_type") !== TOKEN_EXCHANGE_GRANT || form.get("subject_token_type") !== ACCESS_TOKEN_TYPE) return Response.json({ error: "invalid_request" }, { status: 400 });
      const subject = await verify(form.get("subject_token") ?? "").catch(() => undefined);
      if (!subject) return Response.json({ error: "invalid_grant" }, { status: 400 });
      const { aud: _a, iat: _i, exp: _e, jti: _j, iss: _s, ...rest } = subject;
      const token = await sign({ ...rest, scope: "connections:use" }, appAudience("connections"), String(subject.sub));
      return Response.json({ access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: "Bearer", expires_in: 300, scope: "connections:use" });
    }
    return new Response("not found", { status: 404 });
  }

  const net: typeof fetch = async (input, init) => {
    const req = new Request(input as string, init);
    const host = new URL(req.url).host;
    if (host === "accounts.admetos.org") return accounts(req);
    if (host === "connections.test") return connections(req);
    throw new TypeError(`no route to ${host}`);
  };

  let clock = 1_800_000_000_000;
  const logs: Record<string, unknown>[] = [];
  // The org's policy: by default allow; a test can deny or ask for approval on the inverse only.
  const rule: { inverse?: "deny" | "require_approval" } = {};
  const policy = memoryPolicy({
    now: () => clock,
    rule: (req: PolicyRequest) => (req.action.tool === "github_close_pull_request" && rule.inverse ? { decision: rule.inverse, reasons: [{ code: rule.inverse === "deny" ? "policy.denied" : "policy.requires_approval", policy: "Undo needs a look" }] } : undefined),
  });
  const journal = memoryJournal();
  const waitpoints = memoryWaitpoints();
  const approvals = memoryApprovals({ now: () => clock });
  let handles = 0;
  const gateway = createGateway({
    origin: ORIGIN,
    issuer: ISSUER,
    verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
    accounts: httpAccounts({ issuer: ISSUER, clientId: GATEWAY.id, clientSecret: GATEWAY.secret, fetch: net }),
    fetch: net,
    resolve: async () => ["93.184.216.34"],
    connect: (url, init) => net(url.toString(), init),
    policy,
    journal,
    waitpoints,
    approvals,
    newHandle: () => `apr_${String(++handles).padStart(26, "0")}`,
    timeouts: { accounts: 1000, list: 200, call: 500 },
    sessionCacheMs: 0,
    listCacheMs: 0,
    now: () => clock,
    log: (e) => logs.push(e),
  });

  async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
    const res = await gateway.fetch(
      new Request(`${ORIGIN}/acme`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }),
    );
    return ((await res.json()) as { result: { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> } }).result;
  }

  return { tool, pulls, calls, journal, approvals, policy, rule, served, logs, advance: (ms: number) => (clock += ms) };
}

let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
});

/** Open a pull request through the gateway, as the agent, and return its journal id. */
async function openPullRequest(token?: string) {
  const r = await w.tool(token ?? (await agentToken()), "connections_github_create_pull_request", PR);
  expect(r.isError).toBe(false);
  return { r, journal: r._meta?.[JOURNAL_META] as string };
}

describe("taking a call back (ADR 0032)", () => {
  it("journals a pull request with its inverse built from GitHub's answer, and undo closes it, once", async () => {
    const agent = await agentToken();
    const { r, journal } = await openPullRequest(agent);
    expect(w.pulls.get(17)).toEqual({ state: "open", title: "Fix the build" });
    expect(r._meta?.[COMPENSATION_META]).toEqual({ tool: "github_close_pull_request", arguments: { owner: "acme-inc", repo: "site", pull_number: 17 } });
    expect(journal).toMatch(/^jrn_[0-9a-z]{26}$/);
    expect(w.journal.entries.get(journal)).toMatchObject({
      orgId: ACME.id,
      principal: { kind: "agent", id: AGENT.id },
      app: "connections",
      tool: "github_create_pull_request",
      status: "recorded",
      compensation: { call: { tool: "github_close_pull_request", arguments: { owner: "acme-inc", repo: "site", pull_number: 17 } } },
    });

    const undone = await w.tool(agent, "admetos_undo", { call: journal });
    expect(undone.isError).toBeUndefined();
    expect(undone.structuredContent).toMatchObject({ call: journal, status: "compensated", tool: "connections_github_create_pull_request", inverse: "connections_github_close_pull_request" });
    expect(w.pulls.get(17)!.state).toBe("closed");
    // It ran as the agent that opened it, through the decision point, with the journal id as its idempotency key.
    const close = w.calls.filter((c) => c.name === "github_close_pull_request");
    expect(close).toEqual([{ name: "github_close_pull_request", args: { owner: "acme-inc", repo: "site", pull_number: 17 }, sub: agentSubject(AGENT.id), idempotencyKey: journal }]);
    expect(w.policy.requests.map((q) => q.action.tool)).toEqual(["github_create_pull_request", "github_close_pull_request"]);
    expect(w.journal.entries.get(journal)).toMatchObject({ status: "compensated", compensationReceiptId: expect.stringMatching(/^pdr_/) });

    // Asking again says what happened and runs nothing.
    const again = await w.tool(agent, "admetos_undo", { call: journal });
    expect(again.structuredContent).toMatchObject({ status: "compensated" });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toHaveLength(1);
  });

  it("runs the inverse only as whoever made the call: anyone else is told there is no such call", async () => {
    const { journal } = await openPullRequest();
    for (const token of [await agentToken(OTHER), await personToken()]) {
      const r = await w.tool(token, "admetos_undo", { call: journal });
      expect(r).toMatchObject({ isError: true, content: [{ text: `No journaled call is named ${journal}.` }] });
    }
    expect((await w.tool(await agentToken(), "admetos_undo", { call: "jrn_nope" })).isError).toBe(true);
    expect(w.pulls.get(17)!.state).toBe("open");
  });

  it("refuses a call a person must take back, with the reason, and runs nothing", async () => {
    const agent = await agentToken();
    const issue = await w.tool(agent, "connections_github_create_an_issue", { owner: "acme-inc", repo: "site", title: "Flaky test" });
    expect(issue._meta?.[COMPENSATION_META]).toBe("manual");
    const journal = issue._meta?.[JOURNAL_META] as string;
    const r = await w.tool(agent, "admetos_undo", { call: journal });
    expect(r).toMatchObject({ isError: true, structuredContent: { status: "cannot_be_taken_back", manual: "declared_manual" } });
    expect(r.content[0]!.text).toMatch(/a person must take this call back/);

    // An inverse the app does not serve this caller is never run as anyone else: a person must take it back.
    w.served.close = false;
    const { r: opened, journal: unserved } = await openPullRequest(agent);
    expect(opened._meta?.[COMPENSATION_META]).toBe("manual");
    expect(await w.tool(agent, "admetos_undo", { call: unserved })).toMatchObject({ isError: true, structuredContent: { manual: "not_served" } });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toEqual([]);
  });

  it("puts the inverse through policy: a denial changes nothing, and a later allow still takes it back", async () => {
    const agent = await agentToken();
    const { journal } = await openPullRequest(agent);
    w.rule.inverse = "deny";
    const denied = await w.tool(agent, "admetos_undo", { call: journal });
    expect(denied).toMatchObject({ isError: true });
    expect(denied.content[0]!.text).toMatch(/Refused by policy \(policy\.denied\)/);
    expect(w.journal.entries.get(journal)!.status).toBe("recorded");
    expect(w.pulls.get(17)!.state).toBe("open");
    w.rule.inverse = undefined;
    w.advance(120_000);
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "compensated" });
    expect(w.pulls.get(17)!.state).toBe("closed");
  });

  it("holds the inverse for approval, then runs it once it is given, through the same approval path", async () => {
    const agent = await agentToken();
    const { journal } = await openPullRequest(agent);
    w.rule.inverse = "require_approval";
    const held = await w.tool(agent, "admetos_undo", { call: journal });
    const pending = PendingApproval.parse(held.structuredContent);
    const approval = pending.approval!.id;
    expect(w.journal.entries.get(journal)).toMatchObject({ status: "held", approval });
    // Asking again does not open a second approval.
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ id: approval, status: "pending" });
    expect(w.approvals.opened).toHaveLength(1);
    expect(w.pulls.get(17)!.state).toBe("open");

    w.approvals.vote(approval, { principal: { kind: "person", id: "usr_admin0001", role: "admin" }, decision: "approve", at: new Date(1_800_000_000_000).toISOString() });
    const ran = await w.tool(agent, "admetos_undo", { call: journal });
    expect(ran.structuredContent).toMatchObject({ call: journal, status: "compensated", approval });
    expect(w.pulls.get(17)!.state).toBe("closed");
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toHaveLength(1);
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "compensated" });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toHaveLength(1);
  });

  it("records a failed inverse once and never tries it again", async () => {
    const agent = await agentToken();
    const { journal } = await openPullRequest(agent);
    w.pulls.delete(17);
    const failed = await w.tool(agent, "admetos_undo", { call: journal });
    expect(failed).toMatchObject({ isError: true, structuredContent: { status: "failed", reason: "app_refused" } });
    await w.tool(agent, "admetos_undo", { call: journal });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toHaveLength(1);
  });
});

describe("the journal's storage", () => {
  const entry = (status: "recorded" = "recorded") => ({
    id: "jrn_00000000000000000000000001",
    orgId: ACME.id,
    principal: { kind: "agent" as const, sub: agentSubject(AGENT.id), id: AGENT.id },
    app: "connections",
    tool: "github_create_pull_request",
    traceId: "0af7651916cd43dd8448eb211c80319c",
    at: "2027-01-15T08:00:00.000Z",
    expiresAt: "2027-02-14T08:00:00.000Z",
    compensation: { call: { tool: "github_close_pull_request", arguments: { pull_number: 17 } } },
    status,
  });

  it("is claimed once, ends only the run that claimed it, and deletes itself 30 days on", async () => {
    const data = new Map<string, unknown>();
    let alarm: number | undefined;
    const { JournalEntryStore, durableObjectJournal } = await import("../src/journal.js");
    const store = new JournalEntryStore({
      storage: {
        get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
        put: async (k: string, v: unknown) => void data.set(k, structuredClone(v)),
        setAlarm: async (at: number) => void (alarm = at),
        deleteAll: async () => data.clear(),
      },
    });
    const journal = durableObjectJournal({ idFromName: (n) => n, get: () => ({ fetch: (url, init) => store.fetch(new Request(url, init)) }) });
    expect(await journal.put(entry())).toBe(true);
    expect(await journal.put(entry())).toBe(false);
    expect(alarm).toBe(Date.parse("2027-02-14T08:00:00.000Z"));
    const claimed = await journal.claim(entry().id, 1000);
    expect(claimed).toMatchObject({ status: "compensating", compensatingSince: 1000 });
    expect(await journal.claim(entry().id, 2000)).toBeUndefined();
    expect((await journal.finish(entry().id, 999, { status: "compensated" })).finished).toBe(false);
    expect(await journal.finish(entry().id, 1000, { status: "compensated" })).toMatchObject({ finished: true, entry: { status: "compensated" } });
    await store.alarm();
    expect(await journal.get(entry().id)).toBeUndefined();
  });
});
