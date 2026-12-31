import { beforeEach, describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify } from "jose";
import {
  ACCESS_TOKEN_TYPE,
  AGENT_ROLE,
  COMPENSATION_META,
  ETAG_META,
  MCP_TOOL_ERROR_META,
  IF_MATCH_META,
  IDEMPOTENCY_META,
  JOURNAL_META,
  MCP_AUDIENCE,
  PendingApproval,
  TOKEN_EXCHANGE_GRANT,
  agentSubject,
  CallCompensatedData,
  MCP_EVENT_TYPES,
  connectionsToolDeclarations,
  type OrgClaim,
  type PolicyRequest,
} from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { connectGateway } from "@admetos/sdk/gateway";
import { httpAccounts } from "../src/accounts.js";
import { createGateway, gatewayTokenVerifier, type CatalogApp } from "../src/gateway.js";
import { memoryPolicy } from "../src/policy.js";
import { memoryApprovals } from "../src/govern.js";
import { memoryWaitpoints } from "../src/waitpoint.js";
import { memoryJournal } from "../src/journal.js";
import { memoryCallEvents } from "../src/bus.js";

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
const personToken = (role: OrgClaim["role"] = "owner", sub = "usr_ada00001") => sign({ client_id: "cl_claude", scope: "openid org:read context:read context:write", org: { ...ACME, role } }, MCP_AUDIENCE, sub);

const GITHUB_TOOLS = ["github_create_pull_request", "github_get_pull_request", "github_close_pull_request", "github_create_an_issue"];
const PR = { owner: "acme-inc", repo: "site", title: "Fix the build", head: "feature", base: "main" };

function world(opts: { noObserve?: boolean; conditional?: boolean; metadata?: boolean } = {}) {
  const declared = connectionsToolDeclarations()
    .filter((d) => GITHUB_TOOLS.includes(d.name))
    .map((d) => (opts.noObserve ? { ...d, observe: undefined } : opts.conditional && d.observe ? { ...d, observe: { ...d.observe, precondition: "etag" as const } } : d));
  const catalog: CatalogApp[] = [{ catalogBinding: "sha256:" + "a".repeat(64), installationBinding: "sha256:" + "b".repeat(64), id: "connections", name: "Connections", mcp: "https://connections.test/mcp", scopes: ["connections:use"], tools: declared }];
  // GitHub, behind the connections service: its MCP answers in the service's shape, `{data, receipt}`.
  const pulls = new Map<number, { state: "open" | "closed"; title: string; head: string; base: string; comments: number; version?: number }>();
  const calls: { name: string; args: Record<string, unknown>; sub: string; idempotencyKey?: unknown; ifMatch?: unknown }[] = [];
  let receipts = 0;
  const served = { missingTag: false, close: true, closeFails: false, createOmitsState: false };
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
    const ifMatch = msg.params?._meta?.[IF_MATCH_META];
    calls.push({ name, args, sub: String(claims.sub), idempotencyKey: msg.params?._meta?.[IDEMPOTENCY_META], ...(ifMatch !== undefined ? { ifMatch } : {}) });
    const answer = (ok: boolean, body: Record<string, unknown>, meta?: Record<string, unknown>) =>
      reply({ content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: { ...body, receipt: `rcp_${++receipts}` }, isError: !ok, ...(meta ? { _meta: meta } : {}) });
    // A version tag, as a platform that honours If-Match keeps one: it moves on every change.
    const tag = (n: number) => `"v${pulls.get(n)?.version ?? 0}"`;
    const shown = (number: number) => {
      const pr = pulls.get(number)!;
      return { number, title: pr.title, body: null, state: pr.state, head: { ref: pr.head }, base: { ref: pr.base }, comments: pr.comments, html_url: `https://github.com/acme-inc/site/pull/${number}` };
    };
    if (name === "github_create_pull_request") {
      const number = 16 + pulls.size + 1;
      pulls.set(number, { state: "open", title: String(args.title), head: String(args.head), base: String(args.base), comments: 0 });
      const data: Record<string, unknown> = shown(number);
      if (served.createOmitsState) delete data.state;
      return answer(true, { data });
    }
    if (name === "github_get_pull_request") {
      if (!pulls.has(Number(args.pull_number))) return answer(false, { error: { code: "provider_error", message: "the tool failed" } });
      return answer(true, { data: shown(Number(args.pull_number)) }, served.missingTag ? {} : { [ETAG_META]: tag(Number(args.pull_number)) });
    }
    if (name === "github_close_pull_request") {
      const pr = pulls.get(Number(args.pull_number));
      if (!pr || served.closeFails) return answer(false, { error: { code: "provider_error", message: "the tool failed" } });
      if (ifMatch !== undefined && ifMatch !== tag(Number(args.pull_number))) {
        if (opts.metadata) return reply({ isError: true, content: [{ type: "text", text: "precondition_failed" }],
          _meta: { [MCP_TOOL_ERROR_META]: { error: { code: "precondition_failed" } } } });
        return answer(false, { error: { code: "precondition_failed", message: "the record changed since it was read; nothing ran" } });
      }
      pr.state = "closed";
      pr.version = (pr.version ?? 0) + 1;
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
      return Response.json({ access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: "Bearer", expires_in: 300, scope: "connections:use", admetos_catalog_binding: catalog[0]!.catalogBinding });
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
  const rule: { inverse?: "deny" | "require_approval"; beforeInverse?: () => void } = {};
  // Who owns which agent, as Govern's registry would say.
  const owners = new Map<string, string>();
  const policy = memoryPolicy({
    now: () => clock,
    owns: (req) => owners.get(req.context.compensates?.principal.id ?? "") === req.principal.id,
    rule: (req: PolicyRequest) => (req.action.tool === "github_close_pull_request" && (rule.beforeInverse?.(), rule.inverse) ? { decision: rule.inverse, reasons: [{ code: rule.inverse === "deny" ? "policy.denied" : "policy.requires_approval", policy: "Undo needs a look" }] } : undefined),
  });
  const journal = memoryJournal();
  const events = memoryCallEvents();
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
    events,
    waitpoints,
    approvals,
    newHandle: () => `apr_${String(++handles).padStart(26, "0")}`,
    // Match the gateway fixture's full discovery budget, including cold stream setup.
    timeouts: { accounts: 1000, list: 1500, call: 500 },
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

  return { gateway, waitpoints, tool, pulls, calls, catalog, journal, events, owners, approvals, policy, rule, served, logs, advance: (ms: number) => (clock += ms) };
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
    expect(w.pulls.get(17)).toMatchObject({ state: "open", title: "Fix the build" });
    expect(r._meta?.[COMPENSATION_META]).toEqual({ tool: "github_close_pull_request", arguments: { owner: "acme-inc", repo: "site", pull_number: 17 } });
    expect(journal).toMatch(/^jrn_[0-9a-z]{26}$/);
    expect(w.journal.entries.get(journal)).toMatchObject({
      orgId: ACME.id,
      principal: { kind: "agent", id: AGENT.id },
      app: "connections",
      tool: "github_create_pull_request",
      status: "recorded",
      compensation: { call: { tool: "github_close_pull_request", arguments: { owner: "acme-inc", repo: "site", pull_number: 17 } } },
      // The fields the call wrote, as hashes: never the values.
      observe: { call: { tool: "github_get_pull_request", arguments: { owner: "acme-inc", repo: "site", pull_number: 17 } } },
    });
    const fields = w.journal.entries.get(journal)!.observe!.fields;
    expect(fields.map((f) => f.at)).toEqual(["/result/data/title", "/result/data/head/ref", "/result/data/base/ref", "/result/data/state"]);
    expect(fields.every((f) => /^sha256:[0-9a-f]{64}$/.test(f.hash))).toBe(true);
    expect(JSON.stringify(w.journal.entries.get(journal))).not.toContain("Fix the build");

    const undone = await w.tool(agent, "admetos_undo", { call: journal });
    expect(undone.isError).toBeUndefined();
    expect(undone.structuredContent).toMatchObject({ call: journal, status: "compensated", tool: "connections_github_create_pull_request", inverse: "connections_github_close_pull_request" });
    expect(w.pulls.get(17)!.state).toBe("closed");
    // It ran as the agent that opened it, through the decision point, with the journal id as its idempotency key.
    const close = w.calls.filter((c) => c.name === "github_close_pull_request");
    expect(close).toEqual([{ name: "github_close_pull_request", args: { owner: "acme-inc", repo: "site", pull_number: 17 }, sub: agentSubject(AGENT.id), idempotencyKey: journal }]);
    // The record was read back first, then the inverse asked for as taking back this call.
    expect(w.policy.requests.map((q) => q.action.tool)).toEqual(["github_create_pull_request", "github_get_pull_request", "github_close_pull_request"]);
    expect(w.policy.requests[2]!.context.compensates).toEqual({ call: journal, principal: { kind: "agent", id: AGENT.id } });
    expect(w.journal.entries.get(journal)).toMatchObject({ status: "compensated", compensationReceiptId: expect.stringMatching(/^pdr_/) });

    // Asking again says what happened and runs nothing.
    const again = await w.tool(agent, "admetos_undo", { call: journal });
    expect(again.structuredContent).toMatchObject({ status: "compensated" });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toHaveLength(1);
  });

  it("tells another agent there is no such call, and refuses a member who neither runs the org nor owns the agent", async () => {
    const { journal } = await openPullRequest();
    const r = await w.tool(await agentToken(OTHER), "admetos_undo", { call: journal });
    expect(r).toMatchObject({ isError: true, content: [{ text: `No journaled call is named ${journal}.` }] });
    expect((await w.tool(await agentToken(), "admetos_undo", { call: "jrn_nope" })).isError).toBe(true);

    const member = await w.tool(await personToken("member", "usr_bob00001"), "admetos_undo", { call: journal });
    expect(member).toMatchObject({ isError: true });
    expect(member.content[0]!.text).toMatch(/Refused by policy \(floor\.undo_for_another\)/);
    expect(w.pulls.get(17)!.state).toBe("open");
    expect(w.journal.entries.get(journal)!.status).toBe("recorded");
  });

  it("authorizes the actor before accessing an agent's journal, even after completion", async () => {
    const { journal } = await openPullRequest();
    const unrelated = await personToken("member", "usr_bob00001");
    const before = w.calls.length;
    const request = () => w.tool(unrelated, "admetos_undo", { call: journal });
    expect((await request()).structuredContent).toBeUndefined();
    expect(w.calls).toHaveLength(before);
    expect(w.journal.entries.get(journal)!.status).toBe("recorded");
    w.owners.set(AGENT.id, "usr_bob00001");
    w.events.failNext = 1;
    expect((await request()).structuredContent).toMatchObject({ status: "compensated" });
    const closed = w.journal.entries.get(journal)!;
    expect(closed.eventPending).toBe(true);
    expect(closed.observe).toBeUndefined();
    expect(closed.compensation).toEqual({ call: { tool: "github_close_pull_request", arguments: {} } });
    expect(JSON.stringify(closed)).not.toContain("acme-inc");
    w.owners.clear();
    expect((await request()).structuredContent).toBeUndefined();
    expect(w.events.published).toHaveLength(0);
    w.owners.set(AGENT.id, "usr_bob00001");
    expect((await request()).structuredContent).toMatchObject({ status: "compensated" });
    expect(w.events.published).toHaveLength(1);
    expect(w.calls.filter(c => c.name === "github_close_pull_request")).toHaveLength(1);
  });

  it("checks current authority before revealing manual and completed entries or publishing pending events", async () => {
    const agent = await agentToken();
    const issue = await w.tool(agent, "connections_github_create_an_issue", { owner: "acme-inc", repo: "site", title: "Flaky test" });
    const manual = issue._meta?.[JOURNAL_META] as string;
    const { journal } = await openPullRequest(agent);
    w.events.failNext = 1;
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "compensated" });
    const original = w.catalog[0]!;
    for (const change of ["grant", "installation", "missing"] as const) {
      w.catalog.splice(0);
      if (change !== "missing") w.catalog.push({ ...original,
        ...(change === "grant" ? {catalogBinding: "sha256:" + "c".repeat(64)} : {installationBinding: "sha256:" + "d".repeat(64)}) });
      for (const call of [manual, journal]) {
        const result = await w.tool(agent, "admetos_undo", { call });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toBeUndefined();
      }
    }
    expect(w.events.published).toHaveLength(0);
    w.catalog.push(original);
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "compensated" });
    expect(w.events.published).toHaveLength(1);
  });

  it("requires the original caller's full grant and client even when app membership is unchanged", async () => {
    const who = await personToken();
    const { journal } = await openPullRequest(who);
    const request = (t: string) => w.tool(t, "admetos_undo", { call: journal });
    const grant = { client_id: "cl_claude", scope: "openid org:read context:read context:write", org: ACME };
    const before = w.calls.length;
    for (const patch of [{ client_id: "cl_another" }, { scope: "openid org:read" }, { org: { ...ACME, membershipVersion: 2 } }]) {
      const other = await sign({ ...grant, ...patch }, MCP_AUDIENCE, "usr_ada00001");
      expect((await request(other)).structuredContent).toBeUndefined();
    }
    expect(w.calls).toHaveLength(before);
    const renewed = await sign({ ...grant, scope: "org:read context:write context:read openid" }, MCP_AUDIENCE, "usr_ada00001");
    expect((await request(renewed)).structuredContent).toMatchObject({ status: "compensated" });
  });

  it("refuses to use a changed effect as a read for undo", async () => {
    const token = await agentToken();
    const { journal } = await openPullRequest(token);
    w.catalog[0]!.tools!.find(d => d.name === "github_get_pull_request")!.effect = "write";
    const calls = w.calls.length;
    expect((await w.tool(token, "admetos_undo", { call: journal })).isError).toBe(true);
    expect(w.calls).toHaveLength(calls);
    expect(w.journal.entries.get(journal)!.status).toBe("recorded");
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
    w.served.closeFails = true;
    const failed = await w.tool(agent, "admetos_undo", { call: journal });
    expect(failed).toMatchObject({ isError: true, structuredContent: { status: "failed", reason: "app_refused" } });
    await w.tool(agent, "admetos_undo", { call: journal });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toHaveLength(1);
  });
});

describe("reading the record back first (ADR 0032 decision 5)", () => {
  it("refuses with changed_since when a field the call wrote was edited since, and runs nothing", async () => {
    const agent = await agentToken();
    const { journal } = await openPullRequest(agent);
    w.pulls.get(17)!.title = "Fix the build, properly";
    const r = await w.tool(agent, "admetos_undo", { call: journal });
    expect(r).toMatchObject({ isError: true, structuredContent: { call: journal, status: "changed_since", fields: ["/result/data/title"] } });
    expect(r.content[0]!.text).toMatch(/changed after the call/);
    // Pointers only: the new title is not repeated.
    expect(JSON.stringify(r)).not.toContain("properly");
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toEqual([]);
    expect(w.journal.entries.get(journal)!.status).toBe("recorded");
    expect(w.events.published).toEqual([]);

    // Closed or merged by someone else is a change too.
    w.pulls.get(17)!.title = "Fix the build";
    w.pulls.get(17)!.state = "closed";
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "changed_since", fields: ["/result/data/state"] });
    // A record the app no longer shows has changed.
    w.pulls.delete(17);
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "changed_since", fields: ["/result"] });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toEqual([]);
  });

  it("takes back a record that is untouched in the fields the call wrote, whatever else changed", async () => {
    const agent = await agentToken();
    const { journal } = await openPullRequest(agent);
    w.pulls.get(17)!.comments = 5;
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "compensated" });
    expect(w.pulls.get(17)!.state).toBe("closed");
  });

  it("leaves a call whose record cannot be read back to a person", async () => {
    w = world({ noObserve: true });
    const agent = await agentToken();
    const { r, journal } = await openPullRequest(agent);
    expect(r._meta?.[COMPENSATION_META]).toBe("manual");
    expect(await w.tool(agent, "admetos_undo", { call: journal })).toMatchObject({ isError: true, structuredContent: { status: "cannot_be_taken_back", manual: "unchecked" } });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toEqual([]);
  });

  it("leaves a call to a person when its answer lacks a field the check is declared to compare", async () => {
    w.served.createOmitsState = true;
    const agent = await agentToken();
    const { r, journal } = await openPullRequest(agent);
    expect(r._meta?.[COMPENSATION_META]).toBe("manual");
    expect(await w.tool(agent, "admetos_undo", { call: journal })).toMatchObject({ isError: true, structuredContent: { status: "cannot_be_taken_back", manual: "unresolved", pointer: "/result/data/state" } });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toEqual([]);
  });

  it.each([false, true])("keeps the entry intact after a conditional inverse loses a race (metadata %s)", async metadata => {
    w = world({ conditional: true, metadata });
    const agent = await agentToken();
    const { journal } = await openPullRequest(agent);
    // Someone retitles it after the check read it and before the inverse runs: the check alone cannot see that.
    w.rule.beforeInverse = () => {
      const pr = w.pulls.get(17)!;
      pr.title = "Renamed by a person";
      pr.version = (pr.version ?? 0) + 1;
      w.rule.beforeInverse = undefined;
    };
    const refused = await w.tool(agent, "admetos_undo", { call: journal });
    expect(refused).toMatchObject({ isError: true, structuredContent: { status: "changed_since", fields: [] } });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toEqual([expect.objectContaining({ ifMatch: '"v0"' })]);
    expect(w.pulls.get(17)).toMatchObject({ state: "open", title: "Renamed by a person" });
    // Nothing ran, so the entry is as it was, and the next ask checks again and finds the new title.
    expect(await w.journal.get(journal)).toMatchObject({ status: "recorded" });
    expect(await w.tool(agent, "admetos_undo", { call: journal })).toMatchObject({ structuredContent: { status: "changed_since", fields: ["/result/data/title"] } });
  });

  it("sends the version with an inverse that finds the record as the check left it", async () => {
    w = world({ conditional: true });
    const agent = await agentToken();
    const { journal } = await openPullRequest(agent);
    expect(await w.tool(agent, "admetos_undo", { call: journal })).toMatchObject({ structuredContent: { status: "compensated" } });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toEqual([expect.objectContaining({ ifMatch: '"v0"' })]);
    // Without the declaration nothing is made conditional.
    w = world();
    const again = await openPullRequest(agent);
    await w.tool(agent, "admetos_undo", { call: again.journal });
    expect(w.calls.find((c) => c.name === "github_close_pull_request")).not.toHaveProperty("ifMatch");
  });

  it("does not turn a required but missing version into an unconditional undo", async () => {
    w = world({ conditional: true });
    const token = await agentToken();
    const { journal } = await openPullRequest(token);
    w.served.missingTag = true;
    const result = await w.tool(token, "admetos_undo", { call: journal });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("record version");
    expect(w.calls.filter(c => c.name === "github_close_pull_request")).toHaveLength(0);
    expect(w.journal.entries.get(journal)?.status).toBe("recorded");
  });

  it.each([false, true])("uses the journal and conditional write on an SDK resume after approval (metadata %s)", async metadata => {
    w = world({ conditional: true, metadata });
    const token = await agentToken();
    const { journal } = await openPullRequest(token);
    w.rule.inverse = "require_approval";
    const client = await connectGateway({
      slug: "acme", baseUrl: ORIGIN, token, fetch: (url, init) => w.gateway.fetch(new Request(url, init)),
    });
    const request = await client.invoke("admetos_undo", { call: journal });
    expect(request.kind).toBe("pending_approval");
    if (request.kind !== "pending_approval") throw new Error("expected approval");
    const id = request.pending.approval!.id;
    w.approvals.vote(id, { principal: { kind: "person", id: "usr_admin0001", role: "admin" }, decision: "approve", at: new Date(1_800_000_000_000).toISOString() });
    w.served.missingTag = true;
    expect((await client.resume(id)).kind).toBe("tool_error");
    const writes = () => w.calls.filter(c => c.name === "github_close_pull_request");
    expect(writes()).toHaveLength(0);
    w.served.missingTag = false;
    w.rule.beforeInverse = () => { w.pulls.get(17)!.version = 1; w.rule.beforeInverse = undefined; };
    expect((await client.resume(id)).kind).toBe("tool_error");
    expect(writes()).toEqual([expect.objectContaining({ ifMatch: '"v0"', idempotencyKey: journal })]);
    expect(w.journal.entries.get(journal)?.status).toBe("held");
    expect(w.waitpoints.calls.get(id)?.status).toBe("held");
    expect(w.pulls.get(17)?.state).toBe("open");
    const results = await Promise.all([client.resume(id), client.invoke("admetos_undo", { call: journal })]);
    expect(results.some(x => x.kind === "result")).toBe(true);
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toMatchObject({ ifMatch: '"v1"', idempotencyKey: journal });
    expect(w.approvals.reports).toHaveLength(1);
    expect(w.events.published).toHaveLength(1);
    expect(w.pulls.get(17)?.state).toBe("closed");
    expect(w.journal.entries.get(journal)?.status).toBe("compensated");
    await client.resume(id);
    expect(writes()).toHaveLength(2);
  });

  it.each(["approval", "journal"])("recovers a missing undo report through the %s handle after the journal closed", async via => {
    const token = await agentToken();
    const { journal } = await openPullRequest(token);
    w.rule.inverse = "require_approval";
    const undo = () => w.tool(token, "admetos_undo", { call: journal });
    const id = PendingApproval.parse((await undo()).structuredContent).approval!.id;
    const follow = () => w.tool(token, "admetos_approval", { id });
    w.approvals.vote(id, { principal: { kind: "person", id: "usr_admin0001", role: "admin" }, decision: "approve", at: new Date(1_800_000_000_000).toISOString() });
    const deliver = w.approvals.report;
    w.approvals.report = async () => { throw new Error("report offline"); };
    await follow();
    expect(w.journal.entries.get(journal)?.status).toBe("compensated");
    const message = w.waitpoints.calls.get(id)!.pendingReport!.message;
    expect(message.outcome).toBe("executed");
    const calls = w.calls.length;
    w.approvals.report = deliver;
    w.advance(30_000);
    await w.tool(await personToken(), "admetos_undo", { call: journal });
    expect(w.approvals.reports).toHaveLength(0);
    const check = via === "approval" ? follow : undo;
    await Promise.all([check(), check()]);
    expect(w.approvals.reports).toEqual([{ handle: id, outcome: message }]);
    expect(w.waitpoints.calls.get(id)?.pendingReport).toBeUndefined();
    expect(w.calls).toHaveLength(calls);
    expect(w.events.published).toHaveLength(1);
  });

  it("never runs an orphan approval even if two undo requests both asked for a vote", async () => {
    const token = await agentToken();
    const { journal } = await openPullRequest(token);
    w.rule.inverse = "require_approval";
    const open = w.approvals.open.bind(w.approvals);
    let go!: () => void;
    const both = new Promise<void>(resolve => { go = resolve; });
    w.approvals.open = async input => {
      const decision = await open(input);
      if (w.approvals.opened.length === 2) go();
      await both;
      return decision;
    };
    await Promise.all([1, 2].map(() => w.tool(token, "admetos_undo", { call: journal })));
    expect(w.approvals.opened).toHaveLength(2);
    const current = w.journal.entries.get(journal)!.approval!;
    const other = w.approvals.opened.find(x => x.handle !== current)!.handle;
    for (const id of [other, current]) {
      w.approvals.vote(id, { principal: { kind: "person", id: "usr_admin0001", role: "admin" }, decision: "approve", at: new Date(1_800_000_000_000).toISOString() });
    }
    expect((await w.tool(token, "admetos_approval", { id: other })).isError).toBe(true);
    expect(w.pulls.get(17)?.state).toBe("open");
    await w.tool(token, "admetos_approval", { id: current });
    expect(w.pulls.get(17)?.state).toBe("closed");
    expect(w.calls.filter(c => c.name === "github_close_pull_request")).toHaveLength(1);
  });

  it("never observes or compensates an earlier installation, even for an authorized admin", async () => {
    const { journal } = await openPullRequest();
    const admin = await personToken("admin", "usr_admin0001");
    const before = w.calls.length;
    const app = w.catalog[0]!;
    app.installationBinding = "sha256:" + "c".repeat(64);
    app.catalogBinding = "sha256:" + "e".repeat(64);
    const first = await w.tool(admin, "admetos_undo", { call: journal });
    expect(first.content[0]!.text).toContain("installation");
    delete w.journal.entries.get(journal)!.installationBinding;
    await w.tool(admin, "admetos_undo", { call: journal });
    expect(w.journal.entries.get(journal)!.status).toBe("recorded");
    expect(w.calls).toHaveLength(before);
  });

  it("checks again before following a held inverse", async () => {
    const agent = await agentToken();
    const { journal } = await openPullRequest(agent);
    w.rule.inverse = "require_approval";
    const approval = PendingApproval.parse((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).approval!.id;
    w.approvals.vote(approval, { principal: { kind: "person", id: "usr_admin0001", role: "admin" }, decision: "approve", at: new Date(1_800_000_000_000).toISOString() });
    w.pulls.get(17)!.head = "other";
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "changed_since", fields: ["/result/data/head/ref"] });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toEqual([]);
  });
});

describe("an owner or admin cleaning up after an agent (ADR 0032, amended)", () => {
  it("lets an admin take back an agent's call, running the inverse as the admin, and says so on the bus", async () => {
    const { journal } = await openPullRequest();
    const admin = await personToken("admin", "usr_admin0001");
    const r = await w.tool(admin, "admetos_undo", { call: journal });
    expect(r.structuredContent).toMatchObject({ call: journal, status: "compensated", by: { kind: "person", id: "usr_admin0001" } });
    expect(w.pulls.get(17)!.state).toBe("closed");
    // As the admin, never as the agent: the admin's own reach, put to policy as taking back the agent's call.
    expect(w.calls.filter((c) => c.name === "github_close_pull_request").map((c) => c.sub)).toEqual(["usr_admin0001"]);
    const asked = w.policy.requests.find((q) => q.action.tool === "github_close_pull_request")!;
    expect(asked.principal).toMatchObject({ kind: "person", id: "usr_admin0001", role: "admin" });
    expect(asked.context.compensates).toEqual({ call: journal, principal: { kind: "agent", id: AGENT.id } });
    expect(w.journal.entries.get(journal)).toMatchObject({ status: "compensated", undoneBy: { kind: "person", id: "usr_admin0001" } });
    expect(w.logs.find((l) => l.event === "mcp.call_compensated")).toMatchObject({ by: "usr_admin0001", of: AGENT.id, outcome: "compensated" });

    // call.compensated: ids only, about the call, once.
    expect(w.events.published).toHaveLength(1);
    const e = w.events.published[0]!;
    expect(e).toMatchObject({ type: MCP_EVENT_TYPES.callCompensated, source: "adm://mcp", subject: `urn:admetos:mcp:call:${journal}`, orgid: ACME.id, actortype: "system", actorid: "mcp", idempotencykey: journal });
    expect(CallCompensatedData.parse(e.data)).toEqual({
      org: ACME.id,
      call: journal,
      app: "connections",
      tool: "github_create_pull_request",
      inverse: "github_close_pull_request",
      outcome: "compensated",
      of: { kind: "agent", id: AGENT.id },
      by: { kind: "person", id: "usr_admin0001" },
      receipt: expect.stringMatching(/^pdr_/),
    });
    expect(w.journal.entries.get(journal)!.eventPending).toBeUndefined();

    // The agent asking afterwards sees it taken back, and nothing runs twice.
    expect((await w.tool(await agentToken(), "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "compensated" });
    expect(w.calls.filter((c) => c.name === "github_close_pull_request")).toHaveLength(1);
    expect(w.events.published).toHaveLength(1);
  });

  it("lets the agent's owner do it without being an admin", async () => {
    const { journal } = await openPullRequest();
    w.owners.set(AGENT.id, "usr_bob00001");
    const r = await w.tool(await personToken("member", "usr_bob00001"), "admetos_undo", { call: journal });
    expect(r.structuredContent).toMatchObject({ status: "compensated", by: { kind: "person", id: "usr_bob00001" } });
  });

  it("keeps the event pending when the bus is down, and sends the same event on the next ask", async () => {
    const agent = await agentToken();
    const { journal } = await openPullRequest(agent);
    w.events.failNext = 1;
    expect((await w.tool(agent, "admetos_undo", { call: journal })).structuredContent).toMatchObject({ status: "compensated" });
    expect(w.events.published).toEqual([]);
    expect(w.journal.entries.get(journal)!.eventPending).toBe(true);
    expect(w.logs.some((l) => l.event === "mcp.event_unpublished")).toBe(true);
    await w.tool(agent, "admetos_undo", { call: journal });
    expect(w.events.published.map((e) => e.id)).toEqual([`cmp_${journal.slice(4)}`]);
    expect(w.journal.entries.get(journal)!.eventPending).toBeUndefined();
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

  it("fences a released and reclaimed inverse, stale approvals and expired entries", async () => {
    const journal = memoryJournal();
    const start = Date.parse(entry().at);
    const id = entry().id;
    expect(await journal.put(entry())).toBe(true);
    expect(await journal.claim(id, Date.parse(entry().expiresAt))).toBeUndefined();
    expect(await journal.hold(id, "current")).toBeDefined();
    expect(await journal.claim(id, start)).toBeUndefined();
    expect(await journal.claim(id, start, "old")).toBeUndefined();
    const run = (await journal.claim(id, start, "current"))!;
    await journal.release(id, run.compensatingSince!);
    const later = (await journal.claim(id, start, "current"))!;
    expect(later.compensatingSince).toBeGreaterThan(start);
    await journal.release(id, start);
    expect((await journal.finish(id, start, { status: "failed" })).finished).toBe(false);
    expect((await journal.finish(id, later.compensatingSince!, { status: "compensated" })).finished).toBe(true);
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
    }, undefined, { now: () => Date.parse("2027-02-14T08:00:00.000Z") });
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

  it("retries a pending call.compensated from its own alarm, backing off, until it is sent", async () => {
    const data = new Map<string, unknown>();
    const alarms: number[] = [];
    let clock = Date.parse("2027-01-15T09:00:00.000Z");
    const events = memoryCallEvents();
    const logged: Record<string, unknown>[] = [];
    const { JournalEntryStore, durableObjectJournal, EVENT_RETRY_FIRST_MS } = await import("../src/journal.js");
    const store = new JournalEntryStore(
      {
        storage: {
          get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
          put: async (k: string, v: unknown) => void data.set(k, structuredClone(v)),
          setAlarm: async (at: number) => void alarms.push(at),
          deleteAll: async () => data.clear(),
        },
      },
      undefined,
      { events, now: () => clock, log: (e) => void logged.push(e) },
    );
    const journal = durableObjectJournal({ idFromName: (n) => n, get: () => ({ fetch: (url, init) => store.fetch(new Request(url, init)) }) });
    await journal.put(entry());
    await journal.claim(entry().id, 1000);
    // The inverse ran; the gateway's own try failed, so the event is still pending.
    await journal.finish(entry().id, 1000, { status: "compensated", undoneBy: { kind: "person", id: "usr_admin" }, eventPending: true });
    expect(alarms.at(-1)).toBe(clock + EVENT_RETRY_FIRST_MS);

    // The bus is down for three alarms: each waits twice as long as the last.
    events.failNext = 3;
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      clock = alarms.at(-1)!;
      await store.alarm();
      waits.push(alarms.at(-1)! - clock);
    }
    expect(waits).toEqual([60_000, 120_000, 240_000]);
    expect((await journal.get(entry().id))).toMatchObject({ eventPending: true, eventAttempts: 3 });
    expect(events.published).toEqual([]);

    // Then it is up: one event, the same one the gateway would have sent, and the entry stops asking.
    clock = alarms.at(-1)!;
    await store.alarm();
    expect(events.published).toHaveLength(1);
    expect(events.published[0]).toMatchObject({ id: `cmp_${entry().id.slice(4)}`, idempotencykey: entry().id, type: "com.admetos.mcp.call.compensated", data: { outcome: "compensated", by: { kind: "person", id: "usr_admin" } } });
    const after = await journal.get(entry().id);
    expect(after).toMatchObject({ status: "compensated" });
    expect(after).not.toHaveProperty("eventPending");
    expect(after).not.toHaveProperty("eventAttempts");
    // The next alarm is the expiry, and nothing is sent twice.
    expect(alarms.at(-1)).toBe(Date.parse(entry().expiresAt));
    expect(logged.map((l) => l.event)).toEqual(["mcp.event_unpublished", "mcp.event_unpublished", "mcp.event_unpublished", "mcp.event_published"]);
  });

  it("gives up after a bounded number of tries and never retries past the entry's expiry", async () => {
    const { journalAlarm, EVENT_MAX_ATTEMPTS, EVENT_RETRY_MAX_MS, eventRetryDelay } = await import("../src/journal.js");
    expect(eventRetryDelay(20)).toBe(EVENT_RETRY_MAX_MS);
    const pending = { ...entry(), status: "compensated" as const, eventPending: true };
    const data = new Map<string, unknown>([["entry", { ...pending, eventAttempts: EVENT_MAX_ATTEMPTS - 1 }]]);
    const alarms: number[] = [];
    const storage = {
      get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
      put: async (k: string, v: unknown) => void data.set(k, structuredClone(v)),
      setAlarm: async (at: number) => void alarms.push(at),
      deleteAll: async () => data.clear(),
    };
    const events = memoryCallEvents();
    events.failNext = 99;
    const logged: Record<string, unknown>[] = [];
    const now = Date.parse("2027-01-20T00:00:00.000Z");
    await journalAlarm(storage, { events, now: () => now, log: (e) => void logged.push(e) });
    expect(logged.at(-1)).toMatchObject({ event: "mcp.event_abandoned", attempts: EVENT_MAX_ATTEMPTS });
    expect(alarms.at(-1)).toBe(Date.parse(pending.expiresAt));
    // A later alarm before expiry tries nothing more; at expiry the entry goes.
    await journalAlarm(storage, { events, now: () => now + 1000, log: (e) => void logged.push(e) });
    expect(logged).toHaveLength(1);
    expect(data.get("entry")).toMatchObject({ eventPending: true });
    // A retry that would land after the expiry is moved to the expiry.
    data.set("entry", { ...pending, eventAttempts: 0 });
    const late = Date.parse(pending.expiresAt) - 1000;
    await journalAlarm(storage, { events, now: () => late, log: () => undefined });
    expect(alarms.at(-1)).toBe(Date.parse(pending.expiresAt));
    await journalAlarm(storage, { events, now: () => Date.parse(pending.expiresAt), log: () => undefined });
    expect(data.size).toBe(0);
  });
});
