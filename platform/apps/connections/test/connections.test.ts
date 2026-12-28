import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_TYPES, AppManifest, CONNECTIONS_EVENT_TYPES, declaredArguments, manifestProblems } from "@admetos/contracts";
import { connectionsClient } from "@admetos/sdk/connections";
import { checkConnectionsProvider } from "@admetos/conformance";
import { ADMIN, AGENT, ALICE, BOB, CALLBACK, ORG_A, ORG_B, agentToken, gatewayPersonToken, harness, lifecycleToken, manageToken, productPersonToken, productToken } from "./harness.js";
import { migrationFiles, testD1 } from "./d1.js";
import { connectionsManifest } from "../src/manifest.js";

const outbox = (raw: ReturnType<typeof harness>["raw"]) => raw.prepare("SELECT type, data FROM outbox ORDER BY created_at, rowid").all() as { type: string; data: string }[];

describe("connecting, in Accounts", () => {
  it("connects a toolkit for the person and activates it once the provider says so", async () => {
    const h = harness();
    const r = await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "gmail", owner: "person", callbackUrl: CALLBACK });
    expect(r.status).toBe(201);
    expect(r.json.redirectUrl).toMatch(/^https:\/\//);
    expect(r.json.connection).toMatchObject({ toolkit: "gmail", owner: { kind: "person", id: ALICE }, status: "pending" });
    const account = [...h.provider.accounts.values()][0]!;
    expect(account.userId).toBe(`adm:${ORG_A}:${ALICE}`);
    h.provider.complete(account.id);
    const state = await h.call("GET", "/v1/manage/state", manageToken());
    expect(state.json.connections).toEqual([expect.objectContaining({ id: r.json.connection.id, status: "active" })]);
    expect(outbox(h.raw).map((e) => e.type)).toEqual([CONNECTIONS_EVENT_TYPES.connected]);
  });

  it("lets only an owner or admin connect for the workspace, and never an Instant toolkit", async () => {
    const h = harness();
    expect((await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "slack", owner: "org", callbackUrl: CALLBACK })).status).toBe(403);
    const ok = await h.call("POST", "/v1/manage/connections", manageToken({ user: ADMIN, role: "admin" }), { toolkit: "slack", owner: "org", callbackUrl: CALLBACK });
    expect(ok.status).toBe(201);
    expect([...h.provider.accounts.values()][0]!.userId).toBe(`adm:${ORG_A}:org`);
    expect((await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "exa", owner: "person", callbackUrl: CALLBACK })).json.error).toBe("unknown_toolkit");
    expect((await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "gmail", owner: "person", callbackUrl: "http://evil.example/cb" })).status).toBe(400);
  });

  it("is reached only with Accounts' own token", async () => {
    const h = harness();
    expect((await h.call("GET", "/v1/manage/state", productToken())).status).toBe(403);
    expect((await h.call("GET", "/v1/manage/state", productPersonToken())).status).toBe(403);
    expect((await h.call("GET", "/v1/manage/state", manageToken({ scope: "connections:lifecycle" }))).status).toBe(403);
    expect((await h.call("GET", "/v1/manage/state", null)).status).toBe(401);
  });

  it("shows members the org's connections and their own, never another member's", async () => {
    const h = harness();
    await h.connected("gmail", "person", { user: BOB });
    await h.connected("slack", "org");
    const alice = await h.call("GET", "/v1/manage/state", manageToken());
    expect(alice.json.connections.map((c: { toolkit: string }) => c.toolkit)).toEqual(["slack"]);
    const admin = await h.call("GET", "/v1/manage/state", manageToken({ user: ADMIN, role: "admin" }));
    expect(admin.json.connections).toHaveLength(2);
  });

  it("keeps a person's connection to products and agents, never other people", async () => {
    const h = harness();
    const id = await h.connected("gmail", "person");
    expect((await h.call("PUT", `/v1/manage/connections/${id}/grants/members`, manageToken())).json.error).toBe("invalid_grant");
    expect((await h.call("PUT", `/v1/manage/connections/${id}/grants/person:${BOB}`, manageToken())).json.error).toBe("invalid_grant");
    expect((await h.call("PUT", `/v1/manage/connections/${id}/grants/app:podium`, manageToken({ user: BOB }))).status).toBe(403);
    const ok = await h.call("PUT", `/v1/manage/connections/${id}/grants/app:podium`, manageToken());
    expect(ok.json.connection.grants).toEqual([{ kind: "app", id: "podium" }]);
  });

  it("disconnects at the provider and forgets the account", async () => {
    const h = harness();
    const id = await h.connected("gmail", "person");
    expect((await h.call("DELETE", `/v1/manage/connections/${id}`, manageToken({ user: BOB }))).status).toBe(403);
    expect((await h.call("DELETE", `/v1/manage/connections/${id}`, manageToken())).status).toBe(204);
    expect(h.provider.accounts.size).toBe(0);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM connections").get()).toEqual({ n: 0 });
    expect(outbox(h.raw).map((e) => e.type)).toEqual([CONNECTIONS_EVENT_TYPES.connected, CONNECTIONS_EVENT_TYPES.disconnected]);
  });
});

describe("products calling tools", () => {
  it("uses the SDK to list and run only the connections granted to the product in this workspace", async () => {
    const h = harness();
    const id = await h.connected("gmail", "org");
    const client = (orgId: string) => connectionsClient({
      token: () => productToken({ orgId }),
      fetch: (async (input, init) => h.app.request(String(input), init)) as typeof fetch,
    });
    const run = (orgId: string) => client(orgId).execute({ tool: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "test@example.com" } });
    expect((await run(ORG_A)).error?.code).toBe("not_connected");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/app:podium`, manageToken({ user: ADMIN, role: "admin" }));
    expect((await client(ORG_A).toolkits()).find((t) => t.slug === "gmail")?.usable).toBe(true);
    expect((await client(ORG_A).tools(["gmail"])).length).toBeGreaterThan(0);
    expect(await run(ORG_A)).toMatchObject({ ok: true, source: "connection", connection: id });
    expect((await run(ORG_B)).error?.code).toBe("not_connected");
    expect(h.provider.calls).toHaveLength(1);
  });

  it("uses an org connection only once it is granted to the product", async () => {
    const h = harness();
    const id = await h.connected("gmail", "org");
    const args = { recipient_email: "someone@example.com", subject: "Private subject line", body: "Secret body text" };
    const before = await h.call("POST", "/v1/execute", productToken(), { tool: "GMAIL_SEND_EMAIL", arguments: args });
    expect(before.json).toMatchObject({ ok: false, error: { code: "not_connected" } });
    await h.call("PUT", `/v1/manage/connections/${id}/grants/app:podium`, manageToken({ user: ADMIN, role: "admin" }));
    const after = await h.call("POST", "/v1/execute", productToken(), { tool: "GMAIL_SEND_EMAIL", arguments: args });
    expect(after.json).toMatchObject({ ok: true, source: "connection", connection: id });
    expect(h.provider.calls.at(-1)).toMatchObject({ tool: "GMAIL_SEND_EMAIL", userId: `adm:${ORG_A}:org` });
    // Another product, and another org, still see nothing.
    expect((await h.call("POST", "/v1/execute", productToken({ app: "marketer" }), { tool: "GMAIL_SEND_EMAIL", arguments: args })).json.error.code).toBe("not_connected");
    expect((await h.call("POST", "/v1/execute", productToken({ orgId: ORG_B }), { tool: "GMAIL_SEND_EMAIL", arguments: args })).json.error.code).toBe("not_connected");
    // Receipts and events hold a hash, never the arguments.
    const dump = JSON.stringify([h.raw.prepare("SELECT * FROM calls").all(), h.raw.prepare("SELECT * FROM outbox").all()]);
    for (const secret of Object.values(args)) expect(dump).not.toContain(secret);
    expect(h.raw.prepare("SELECT arguments_hash FROM calls LIMIT 1").get()).toEqual({ arguments_hash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
  });

  it("uses a person's own connection only on that person's behalf", async () => {
    const h = harness();
    const id = await h.connected("github", "person");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/app:podium`, manageToken());
    const call = (token: Promise<string>, actor?: unknown) => h.call("POST", "/v1/execute", token, { tool: "GITHUB_CREATE_AN_ISSUE", arguments: {}, ...(actor ? { actor } : {}) });
    expect((await call(productToken())).json.error.code).toBe("not_connected");
    expect((await call(productToken(), { kind: "person", id: BOB })).json.error.code).toBe("not_connected");
    expect((await call(productToken(), { kind: "person", id: ALICE })).json.ok).toBe(true);
    // A person's own token from the product names them, whatever the body says.
    expect((await call(productPersonToken({ user: ALICE }))).json.ok).toBe(true);
    expect((await call(productPersonToken({ user: BOB }), { kind: "person", id: ALICE })).json.error.code).toBe("not_connected");
    expect(h.raw.prepare("SELECT actor FROM calls WHERE outcome = 'ok' ORDER BY created_at LIMIT 1").get()).toEqual({ actor: `person:${ALICE}` });
  });

  it("lists what the product can use, and refuses agent tokens and missing scopes", async () => {
    const h = harness();
    const id = await h.connected("slack", "org");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/app:podium`, manageToken({ user: ADMIN, role: "admin" }));
    const kits = await h.call("GET", "/v1/toolkits", productToken());
    expect(kits.json.toolkits.filter((t: { usable: boolean }) => t.usable).map((t: { slug: string }) => t.slug)).toEqual(["slack"]);
    const tools = await h.call("GET", "/v1/tools?toolkits=slack,gmail", productToken());
    expect(tools.json.tools.map((t: { slug: string }) => t.slug).sort()).toEqual(["SLACK_FETCH_CONVERSATION_HISTORY", "SLACK_SEND_MESSAGE"]);
    expect((await h.call("POST", "/v1/execute", productToken({ scope: "connections:read" }), { tool: "SLACK_SEND_MESSAGE" })).status).toBe(403);
    expect((await h.call("POST", "/v1/execute", agentToken({ aud: "urn:admetos:connections" }), { tool: "SLACK_SEND_MESSAGE" })).status).toBe(401);
    expect((await h.call("POST", "/v1/execute", productToken(), { tool: "ROGUE_TOOL" })).json.error.code).toBe("unknown_tool");
  });

  it("says why a call failed in a closed code, never in the provider's words", async () => {
    const h = harness();
    const id = await h.connected("notion", "org");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/app:podium`, manageToken({ user: ADMIN, role: "admin" }));
    h.provider.failNext("provider_error");
    const r = await h.call("POST", "/v1/execute", productToken(), { tool: "NOTION_CREATE_NOTION_PAGE" });
    expect(r.json).toMatchObject({ ok: false, error: { code: "provider_error", message: "the tool failed" } });
    expect(typeof r.json.receipt).toBe("string");
  });

  it("answers provider_unavailable when no provider is configured", async () => {
    const h = harness({ provider: false });
    const r = await h.call("POST", "/v1/execute", productToken(), { tool: "GMAIL_SEND_EMAIL" });
    expect(r.json.error.code).toBe("provider_unavailable");
    expect((await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "gmail", owner: "person", callbackUrl: CALLBACK })).status).toBe(503);
  });
});

describe("the MCP endpoint, behind the gateway", () => {
  it("lists a person only the declared tools of toolkits they can use", async () => {
    const h = harness();
    expect((await h.rpc(gatewayPersonToken(), "initialize", { protocolVersion: "2025-06-18" })).json.result.protocolVersion).toBe("2025-06-18");
    expect((await h.rpc(gatewayPersonToken(), "tools/list")).json.result.tools).toEqual([]);
    await h.connected("gmail", "person");
    const tools = (await h.rpc(gatewayPersonToken(), "tools/list")).json.result.tools;
    expect(tools.map((t: { name: string }) => t.name)).toContain("gmail_send_email");
    expect(tools.every((t: { name: string }) => t.name.startsWith("gmail_"))).toBe(true);
    const trash = tools.find((t: { name: string }) => t.name === "gmail_move_to_trash");
    expect(trash._meta["com.admetos/scopes"]).toEqual(["connections:use"]);
    expect(trash.inputSchema.properties.message_id).toEqual({ type: "string" });
    // Bob sees none of Alice's.
    expect((await h.rpc(gatewayPersonToken({ user: BOB }), "tools/list")).json.result.tools).toEqual([]);
  });

  it("gives an agent only what is granted to it, and runs the call", async () => {
    const h = harness();
    const id = await h.connected("linear", "org");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/members`, manageToken({ user: ADMIN, role: "admin" }));
    expect((await h.rpc(agentToken(), "tools/list")).json.result.tools).toEqual([]);
    const refused = await h.rpc(agentToken(), "tools/call", { name: "linear_create_linear_issue", arguments: { title: "x" } });
    expect(refused.json.result.isError).toBe(true);
    expect(refused.json.result.structuredContent.error.code).toBe("not_connected");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, manageToken({ user: ADMIN, role: "admin" }));
    const ok = await h.rpc(agentToken(), "tools/call", { name: "linear_create_linear_issue", arguments: { title: "x" } });
    expect(ok.json.result.isError).toBe(false);
    expect(h.raw.prepare("SELECT principal_kind, principal_id, app FROM calls WHERE outcome = 'ok'").get()).toEqual({ principal_kind: "agent", principal_id: AGENT, app: "mcp" });
  });

  it("runs only declared tools, and refuses tokens for anything but this app", async () => {
    const h = harness();
    await h.connected("gmail", "person");
    const undeclared = await h.rpc(gatewayPersonToken(), "tools/call", { name: "gmail_delete_message", arguments: {} });
    expect(undeclared.json.result.structuredContent.error.code).toBe("unknown_tool");
    expect((await h.rpc(productToken(), "tools/list")).status).toBe(401);
    expect((await h.rpc(agentToken({ aud: "urn:admetos:app:podium" }), "tools/list")).status).toBe(401);
    const noUse = await h.rpc(gatewayPersonToken({ scope: "connections:read" }), "tools/call", { name: "gmail_fetch_emails", arguments: {} });
    expect(noUse.json.error.code).toBe(-32001);
  });
});

describe("Instant tools", () => {
  const instantOn = async (h: ReturnType<typeof harness>) => h.call("PUT", "/v1/manage/instant", manageToken({ user: ADMIN, role: "admin" }), { enabled: true });

  it("are off until an admin turns them on", async () => {
    const h = harness();
    expect((await h.call("POST", "/v1/execute", productToken(), { tool: "EXA_SEARCH", arguments: { query: "q" } })).json.error.code).toBe("instant_off");
    expect((await h.call("PUT", "/v1/manage/instant", manageToken(), { enabled: true })).status).toBe(403);
    await instantOn(h);
    expect((await h.call("POST", "/v1/execute", productToken(), { tool: "EXA_SEARCH", arguments: { query: "q" } })).json.ok).toBe(true);
  });

  it("hold the bound, then charge what the provider reports, capped at the bound", async () => {
    const h = harness({ balances: { [ORG_A]: 1_000 } });
    await instantOn(h);
    h.provider.instantChargeMicros = 7_500;
    const r = await h.rpc(agentToken(), "tools/call", { name: "exa_search", arguments: { query: "q" } });
    expect(r.json.result.isError).toBe(false);
    expect(r.json.result._meta["com.admetos/credits"]).toBe(8);
    expect(h.wallet.balanceMicros(ORG_A)).toBe(1_000_000 - 7_500);
    h.provider.instantChargeMicros = 999_999;
    await h.call("POST", "/v1/execute", productToken(), { tool: "FIRECRAWL_SCRAPE", arguments: { url: "https://example.com" } });
    expect(h.wallet.captured.at(-1)!.micros).toBe(50_000);
    expect(h.wallet.open()).toBe(0);
    expect(h.provider.calls.at(-1)).toMatchObject({ account: { kind: "instant", toolkit: "firecrawl" }, userId: `adm:${ORG_A}:org` });
  });

  it("charge the whole bound when a call that ran reports nothing, and nothing when it failed", async () => {
    const h = harness();
    await instantOn(h);
    h.provider.instantChargeMicros = undefined;
    await h.call("POST", "/v1/execute", productToken(), { tool: "TAVILY_SEARCH", arguments: {} });
    expect(h.wallet.captured.at(-1)!.micros).toBe(50_000);
    const before = h.wallet.balanceMicros(ORG_A);
    h.provider.failNext("provider_error");
    expect((await h.call("POST", "/v1/execute", productToken(), { tool: "TAVILY_SEARCH", arguments: {} })).json.error.code).toBe("provider_error");
    expect(h.wallet.balanceMicros(ORG_A)).toBe(before);
  });

  it("refuse when the wallet cannot cover the bound, or is not there", async () => {
    const h = harness({ balances: { [ORG_A]: 10 } });
    await instantOn(h);
    expect((await h.call("POST", "/v1/execute", productToken(), { tool: "EXA_SEARCH" })).json.error.code).toBe("payment_required");
    expect(h.provider.calls).toHaveLength(0);
    const none = harness({ wallet: false });
    await instantOn(none);
    expect((await none.call("POST", "/v1/execute", productToken(), { tool: "EXA_SEARCH" })).json.error.code).toBe("wallet_unavailable");
  });
});

describe("lifecycle from Accounts", () => {
  const deliver = (h: ReturnType<typeof harness>, type: string, data: Record<string, unknown>, id = `evt_${type}_${Math.random()}`, orgId = ORG_A) =>
    h.call("POST", "/v1/lifecycle", lifecycleToken({ orgId }), { events: [{ id, type, orgid: orgId, data: { org: orgId, ...data } }] });

  it("revokes a removed member's connections and grants, once", async () => {
    const h = harness();
    await h.connected("gmail", "person");
    const org = await h.connected("slack", "org");
    await h.call("PUT", `/v1/manage/connections/${org}/grants/person:${ALICE}`, manageToken({ user: ADMIN, role: "admin" }));
    const r = await deliver(h, ACCOUNTS_EVENT_TYPES.memberRemoved, { memberId: "mem_1", userId: ALICE, role: "member", reason: "removed", by: ADMIN }, "evt_removed_0001");
    expect(r.json.applied).toBe(1);
    expect(h.provider.accounts.size).toBe(1);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM grants").get()).toEqual({ n: 0 });
    expect((await deliver(h, ACCOUNTS_EVENT_TYPES.memberRemoved, { userId: ALICE }, "evt_removed_0001")).json.applied).toBe(0);
    expect(outbox(h.raw).some((e) => e.type === CONNECTIONS_EVENT_TYPES.disconnected && JSON.parse(e.data).reason === ACCOUNTS_EVENT_TYPES.memberRemoved)).toBe(true);
  });

  it("forgets an erased person in receipts", async () => {
    const h = harness();
    const id = await h.connected("github", "person");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/app:podium`, manageToken());
    await h.call("POST", "/v1/execute", productPersonToken(), { tool: "GITHUB_CREATE_AN_ISSUE" });
    await deliver(h, ACCOUNTS_EVENT_TYPES.personErased, { userId: ALICE, by: ALICE });
    expect(JSON.stringify(h.raw.prepare("SELECT * FROM calls").all())).not.toContain(ALICE);
    expect(JSON.stringify(h.raw.prepare("SELECT * FROM connections").all())).not.toContain(ALICE);
  });

  it("drops an agent's and an uninstalled product's grants; deleting the org or Connections revokes everything", async () => {
    const h = harness();
    const id = await h.connected("slack", "org");
    for (const g of [`agent:${AGENT}`, "app:podium", "members"]) await h.call("PUT", `/v1/manage/connections/${id}/grants/${g}`, manageToken({ user: ADMIN, role: "admin" }));
    await h.call("PUT", "/v1/manage/instant", manageToken({ user: ADMIN, role: "admin" }), { enabled: true });
    await deliver(h, ACCOUNTS_EVENT_TYPES.agentRevoked, { agentId: AGENT, by: ADMIN });
    await deliver(h, ACCOUNTS_EVENT_TYPES.installationRemoved, { appId: "podium", installationId: "ins_1", by: ADMIN });
    expect(h.raw.prepare("SELECT grantee FROM grants").all()).toEqual([{ grantee: "members" }]);
    await deliver(h, ACCOUNTS_EVENT_TYPES.installationRemoved, { appId: "connections", installationId: "ins_2", by: ADMIN });
    expect(h.provider.accounts.size).toBe(0);
    expect(h.raw.prepare("SELECT instant_enabled FROM org_settings").get()).toEqual({ instant_enabled: 0 });
  });

  it("acts only on events for the token's own org, and only from Accounts", async () => {
    const h = harness();
    await h.connected("gmail", "person");
    const other = await h.call("POST", "/v1/lifecycle", lifecycleToken(), { events: [{ id: "evt_other_0001", type: ACCOUNTS_EVENT_TYPES.organizationDeleted, orgid: ORG_B, data: { org: ORG_B } }] });
    expect(other.json.applied).toBe(0);
    expect(h.provider.accounts.size).toBe(1);
    expect((await h.call("POST", "/v1/lifecycle", productToken(), { events: [{ id: "evt_x_000001", type: ACCOUNTS_EVENT_TYPES.organizationDeleted, orgid: ORG_A, data: { org: ORG_A } }] })).status).toBe(403);
    expect((await h.call("POST", "/v1/lifecycle", lifecycleToken({ scope: "connections:manage" }), { events: [{ id: "evt_x_000002", type: ACCOUNTS_EVENT_TYPES.organizationDeleted, orgid: ORG_A, data: { org: ORG_A } }] })).status).toBe(403);
  });
});

describe("the manifest and the provider port", () => {
  it("is a valid first-party manifest whose declarations match the tools it lists", async () => {
    const m = AppManifest.parse(connectionsManifest("https://connections.admetos.org"));
    expect(manifestProblems(m)).toEqual([]);
    const h = harness();
    for (const k of ["gmail", "googlecalendar"]) await h.connected(k, "person");
    const listed = new Map(((await h.rpc(gatewayPersonToken(), "tools/list")).json.result.tools as { name: string; inputSchema: { properties?: Record<string, unknown> } }[]).map((t) => [t.name, t]));
    for (const d of m.mcp!.tools.filter((t) => listed.has(t.name))) {
      for (const { argument } of declaredArguments(d)) expect(listed.get(d.name)!.inputSchema.properties ?? {}, `${d.name}: ${argument}`).toHaveProperty(argument);
    }
  });

  it("passes the provider conformance checks with the fake", async () => {
    const h = harness();
    const results = await checkConnectionsProvider({ provider: h.provider, complete: (id) => h.provider.complete(id), toolkit: "gmail", tool: "GMAIL_FETCH_EMAILS", instant: { toolkit: "exa", tool: "EXA_SEARCH" } });
    expect(results.filter((r) => !r.passed)).toEqual([]);
    expect(results.length).toBeGreaterThanOrEqual(8);
  });

  it("applies its migrations to an empty database", () => {
    expect(migrationFiles()).toEqual(["0001_init.sql", "0002_direct_connectors.sql", "0003_slack_channels.sql"]);
    const { raw } = testD1();
    const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
    expect(tables).toEqual(["calls", "connections", "grants", "lifecycle_events", "link_states", "org_settings", "outbox", "provider_deliveries", "slack_channels"]);
  });
});
