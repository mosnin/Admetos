import { expect, it, vi } from "vitest";
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from "jose";
import {
  ACCESS_TOKEN_TYPE, AGENT_TOKEN_GRANT, MCP_AGENT_READ_AUDIENCE, MCP_AGENT_READ_TOKEN_BYTES, MCP_AUDIENCE,
  MCP_STATELESS_VERSION, TOKEN_EXCHANGE_GRANT, mcpAgentReadClaims, mcpListRequest, packMcpAgentReads,
  mcpFixedReadInputs, mcpFixedReadProof, mcpPermit, formatMcpReadList, parseMcpReadList, type McpReadRow,
} from "@admetos/contracts";
import { mintAgentReadToken, mintAgentToken, verifyAgentReadToken, verifyAgentToken, type AgentReadOptions } from "@admetos/sdk";
import { setAgentStatus } from "../src/agents.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { installFirstPartyApp } from "../src/clients.js";
import { gatewayRequest } from "../src/mcp-gateway-binding.js";
import type { CatalogEntry } from "../src/mcp-directory.js";
import { Browser, ISSUER, appAudience, manifest, org, register, setup, tokenRequest } from "./helpers.js";

const agent = { id: "agt_live_mcp12345", name: "Ledger bot" };
const list = "admetos.read-list/v1 agent\nnotes_summary context:read\n";
const resource = MCP_AGENT_READ_AUDIENCE;
const basic = ["openid", "profile", "email", "org:read"];
const value = "context:read";
const read = { scopes: [value], principals: ["person", "agent"] };

async function world() {
  const env = await setup({ keyRecheck: "compare", publicRecheck: "compare" });
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: [...basic, "agents:read", "agents:act"] }));
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const acme = await org(env, "acme");
  const seed = (appId: string) => installFirstPartyApp(env.auth, env.config, { org: acme.id, appId }, { headers: env.operator });
  await seed("govern");
  async function add(id: string, tools: object[] = [
    { name: "summary", effect: "read", access: read }, { name: "detail", effect: "read", access: read },
    { name: "personal", effect: "read", access: { ...read, principals: ["person"] } },
    { name: "save", effect: "write", access: { ...read, scopes: ["context:write"] } },
  ]) {
    const agentScopes = [value, "context:write"];
    const app = await register(env, {
      ...manifest({ id, firstParty: true, scopes: [...basic, ...agentScopes], agentScopes }) as object,
      mcp: { url: "https://" + id + ".example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, tools },
    });
    await seed(id);
    return app;
  }
  await add("notes");
  const form = {
    grant_type: AGENT_TOKEN_GRANT, org: acme.slug, agent_id: agent.id,
    agent_name: agent.name, resource, admetos_reads: packMcpAgentReads(list),
  };
  const mint = (extra: Record<string, string> = {}) => tokenRequest(env, govern, new URLSearchParams({ ...form, ...extra }));
  async function privateRequest(req: Request) {
    return gatewayRequest(req, ISSUER, async () => env.app.request(req));
  }
  const catalog = (token: string, suffix = "app=notes&access=1") =>
    privateRequest(new Request(ISSUER + "/mcp/apps?" + suffix, { headers: { authorization: "Admetos-Subject " + token } }));
  const exchange = (token: string, permit?: object, delegated = true) => {
    const req = new Request(ISSUER + "/oauth2/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: "Basic " + btoa(gateway.clientId + ":" + gateway.clientSecret),
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE, resource: appAudience("notes"),
        ...(permit && { admetos_mcp: JSON.stringify(permit) }),
      }),
    });
    return delegated ? privateRequest(req) : env.app.request(req);
  };
  const keys = async () => createLocalJWKSet(await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
  return { env, govern, gateway, acme, add, form, mint, catalog, exchange, keys };
}

it("signs a private, expiring selection, refuses a public bearer and rechecks both authorities", async () => {
  const { env, govern, mint, catalog, exchange, keys } = await world();
  const { status, json } = await mint({ admetos_ttl: "90" });
  expect(status, String(json.error_description)).toBe(200);
  expect(json).toMatchObject({ scope: value, token_type: "Bearer" });
  const token = json.access_token as string;
  const verify = await keys();
  const { payload } = await jwtVerify(token, verify, { issuer: ISSUER, audience: resource, algorithms: ["ES256"], typ: "at+jwt" });
  const claims = mcpAgentReadClaims(payload)!;
  expect(claims.agent).toEqual(agent);
  expect(claims.exp - claims.iat).toBeLessThanOrEqual(90);
  expect(claims.admetos_agent_reads.apps).toMatchObject([{ app: "notes", slots: [3] }]);
  expect(JSON.stringify(payload)).not.toMatch(/summary|personal|detail/);
  expect((await env.app.request(ISSUER + "/mcp/apps?access=1", { headers: { authorization: "Bearer " + token } })).status).toBe(401);
  const res = await catalog(token);
  expect(res.status).toBe(200);
  const { apps } = await res.json() as { apps: CatalogEntry[] };
  expect(apps).toMatchObject([{ id: "notes", restricted: true, scopes: [value], tools: [{ name: "summary" }] }]);
  const permit = await mcpListRequest(apps[0]!);
  expect((await exchange(token, permit, false)).status).toBe(400);
  expect((await exchange(token)).status).toBe(400);
  const listed = await exchange(token, permit);
  expect(listed.status).toBe(200);
  const ticket = decodeJwt((await listed.json() as { access_token: string }).access_token);
  expect(ticket.exp).toBeLessThanOrEqual(claims.exp);
  expect(ticket).not.toHaveProperty("admetos_agent_reads");
  expect(ticket.admetos_mcp).toMatchObject({ purpose: "list" });
  const update = env.sqlite.prepare("update oauthClient set disabled=? where clientId=?");
  update.run(1, govern.clientId);
  expect((await catalog(token)).ok).toBe(false);
  expect((await exchange(token, permit)).ok).toBe(false);
  update.run(0, govern.clientId);
  expect((await catalog(token)).status).toBe(200);
  await setAgentStatus((await env.auth.$context).adapter, agent.id, "revoked");
  expect((await catalog(token)).ok).toBe(false);
  expect((await mint()).status).toBe(400);
});

it("requires every name and scope, rejects ambiguous requests before first use and keeps the old grant separate", async () => {
  const { env, form, govern, gateway, mint } = await world();
  const row = (body: string) => packMcpAgentReads(formatMcpReadList(parseMcpReadList(list + body)!));
  const invalid: Record<string, string>[] = [
    { resource: MCP_AUDIENCE }, { resource: appAudience("notes") }, { scope: value }, { audience: resource },
    { admetos_reads: list }, { admetos_reads: row("other_summary context:read\n") },
    { admetos_reads: row("notes_personal context:read\n") }, { admetos_reads: row("notes_missing context:read\n") },
    { admetos_reads: row("notes_save context:read\n") }, { admetos_reads: row("notes_detail drive:read\n") },
    { admetos_inputs: "{}" }, { admetos_inputs: '{"notes_summary":{"id":"abc"}}' },
    ...["0", "-1", "01", "301", "1.0", "", "2e2"].map(admetos_ttl => ({ admetos_ttl })),
  ];
  for (const extra of invalid) expect((await mint(extra)).status).toBe(400);
  for (const key of Object.keys(form)) {
    const dup = new URLSearchParams(form);
    dup.append(key, dup.get(key)!);
    expect((await tokenRequest(env, govern, dup)).status).toBe(400);
  }
  expect((await tokenRequest(env, gateway, new URLSearchParams(form))).status).toBe(400);
  expect(env.sqlite.prepare("select count(*) as n from agentPrincipal").get()).toEqual({ n: 0 });
  const { admetos_reads: _, ...general } = form;
  const ordinary = await tokenRequest(env, govern, new URLSearchParams({ ...general, resource: MCP_AUDIENCE }));
  expect(ordinary.status).toBe(200);
  expect(decodeJwt(ordinary.json.access_token as string)).not.toHaveProperty("admetos_agent_reads");
  expect((await mint({ agent_name: "Changed", admetos_reads: row("other_unknown context:read\n") })).status).toBe(400);
  expect(env.sqlite.prepare("select name from agentPrincipal").get()).toEqual({ name: agent.name });
});

it("checks the exact proof at exchange and signs only the selected proof into a product ticket", async () => {
  const { env, mint, catalog, exchange } = await world();
  const nonce = crypto.randomUUID();
  const args = { query: "private-selector", max: 4 };
  const inputs = await mcpFixedReadInputs(JSON.stringify({ notes_summary: args }), ["notes_summary"], nonce);
  const raw = JSON.stringify(inputs);
  for (const admetos_inputs of [" " + raw, raw + " ", raw.replace('{"v":1', '{"v":1,"v":1')]) {
    expect((await mint({ admetos_inputs })).status).toBe(400);
  }
  const { status, json } = await mint({ admetos_inputs: raw });
  expect(status).toBe(200);
  const token = json.access_token as string;
  const { apps } = await (await catalog(token)).json() as { apps: CatalogEntry[] };
  const params = { name: "summary", arguments: args };
  const permit = async (name: string, query: string, salt = nonce) => mcpPermit(apps[0]!, {
    params, fixedInput: await mcpFixedReadProof(salt, "notes", name, { ...args, query }),
  });
  for (const request of [await mcpPermit(apps[0]!, { params }), await permit("detail", args.query),
    await permit("summary", "other"), await permit("summary", args.query, crypto.randomUUID())]) {
    expect((await exchange(token, request)).status).toBe(400);
  }
  const requested = await permit("summary", args.query);
  const good = await exchange(token, requested);
  expect(good.status).toBe(200);
  const ticket = decodeJwt((await good.json() as { access_token: string }).access_token);
  expect(ticket.admetos_agent_input).toBe(true);
  expect(ticket.admetos_mcp).toMatchObject({ tool: "summary", fixedInput: { nonce, digest: inputs!.hashes[0] } });
  const audit = env.sqlite.prepare("select detail,outcome from auditLog where action='agent.mcp_reads'").all();
  expect(audit).toContainEqual(expect.objectContaining({ outcome: "success", detail: expect.stringContaining('"fixed":true') }));
  expect(JSON.stringify(audit)).not.toMatch(/sha256|notes_summary|query|nonce|private-selector/);
  expect(JSON.stringify([decodeJwt(token), ticket])).not.toContain(args.query);
});

it("stops listing after stale installation data or a policy change and honors a required, saved agent selection", async () => {
  const { env, acme, mint, catalog, exchange } = await world();
  const token = (await mint()).json.access_token as string;
  const apps = async () => (await (await catalog(token)).json() as { apps: CatalogEntry[] }).apps;
  const signed = mcpAgentReadClaims(decodeJwt(token))!.admetos_agent_reads.apps[0]!;
  const permit = await mcpListRequest((await apps())[0]!);
  const db = env.auth.security.db;
  const workspace = { kind: "workspace" as const };
  const target = { kind: "agent" as const, agentId: agent.id };
  expect(await saveBoundary(db, acme.id, acme.owner.id, workspace, 0,
    { version: 1, mode: "inherit", requireSelection: true })).toBe(true);
  expect((await mint()).status).toBe(400);
  expect(await apps()).toEqual([]);
  const expiresAt = Math.floor(Date.now() / 1000) + 80;
  const scope = [value] as (typeof value)[];
  expect(await saveBoundary(db, acme.id, acme.owner.id, target, 0,
    { version: 1, mode: "custom", expiresAt, graph: false, apps: [
      { app: "notes", binding: signed.binding, tools: ["summary"], scopes: scope },
    ] })).toBe(true);
  expect(await apps()).toHaveLength(1);
  expect(decodeJwt((await mint()).json.access_token as string).exp).toBe(expiresAt);
  expect((await mint({ admetos_reads: packMcpAgentReads("admetos.read-list/v1 agent\nnotes_detail context:read\nnotes_summary context:read\n") })).status).toBe(400);
  env.sqlite.prepare("update appInstallation set scopes=? where appId='notes'").run(JSON.stringify([value]));
  expect(await apps()).toEqual([]);
  expect((await exchange(token, permit)).ok).toBe(false);
  expect((await mint()).status).toBe(400);
});

it("never returns the credential if the durable audit append is suppressed", async () => {
  const { env, mint } = await world();
  env.sqlite.exec("create trigger drop_run before insert on auditLog when new.action='agent.mcp_reads' begin select raise(ignore); end");
  const response = await mint();
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.json).not.toHaveProperty("access_token");
});

it("uses one bounded twelve-product snapshot to sign a 64-read run", async () => {
  const { add, mint, catalog } = await world();
  const rows: McpReadRow[] = [];
  for (let i = 0; i < 12; i++) {
    const app = "read" + String(i).padStart(2, "0");
    const tools = Array.from({ length: i < 4 ? 7 : 6 }, (_, j) => ({
      name: "metric" + j, effect: "read", access: read,
    }));
    await add(app, tools);
    for (const t of tools.slice(1)) rows.push({ name: app + "_" + t.name, scopes: [value] });
  }
  const text = formatMcpReadList({ principal: "agent", rows });
  expect(rows).toHaveLength(64);
  const { status, json } = await mint({ admetos_reads: packMcpAgentReads(text) });
  expect(status).toBe(200);
  const token = json.access_token as string;
  expect(token.length).toBeLessThanOrEqual(MCP_AGENT_READ_TOKEN_BYTES);
  const payload = mcpAgentReadClaims(decodeJwt(token));
  expect(payload?.admetos_agent_reads.apps).toHaveLength(12);
  for (const id of ["read00", "read11", "notes"]) {
    const { apps } = await (await catalog(token, "access=1&app=" + id)).json() as { apps: CatalogEntry[] };
    expect(apps.flatMap(a => a.tools.map(t => id + "_" + t.name)).sort()).toEqual(rows.filter(r => r.name.startsWith(id)).map(r => r.name));
  }
}, 30_000);

it("lets Govern verify a returned run against its exact intent without sending arguments to Accounts", async () => {
  const { acme, govern, env, keys } = await world();
  const forms: URLSearchParams[] = [];
  const opts: AgentReadOptions = {
    issuer: ISSUER, agent, orgId: acme.id, clientId: govern.clientId, clientSecret: govern.clientSecret!,
    readList: list, readInputs: '{"notes_summary":{"query":"private-selector"}}', ttlSeconds: 80,
    fetch: async (input, init) => {
      const req = new Request(input, init);
      if (req.method === "POST") {
        expect(req.redirect).toBe("manual");
        const raw = await req.clone().text();
        expect(raw).not.toMatch(/private-selector|query/);
        forms.push(new URLSearchParams(raw));
      }
      return env.app.request(req);
    },
  };
  const first = await mintAgentReadToken(opts);
  const jwks = await keys();
  const second = await mintAgentReadToken({ ...opts, jwks, readList: parseMcpReadList(list)! });
  expect(forms).toHaveLength(2);
  expect(forms[0]!.get("admetos_inputs")).not.toBe(forms[1]!.get("admetos_inputs"));
  const a = await verifyAgentReadToken(first.access_token, { jwks, issuer: ISSUER });
  const b = await verifyAgentReadToken(second.access_token, { jwks, issuer: ISSUER });
  expect(a.admetos_agent_reads.digest).not.toBe(b.admetos_agent_reads.digest);
  expect(a.jti).not.toBe(b.jti);
  for (const audience of [resource, MCP_AUDIENCE, appAudience("notes")]) {
    await expect(verifyAgentToken(first.access_token, { audience, jwks, issuer: ISSUER })).rejects.toThrow();
  }
  await expect(verifyAgentReadToken(first.access_token, { issuer: "https://elsewhere.example", jwks })).rejects.toThrow();
  const general = { agent, org: acme.id, clientId: opts.clientId, clientSecret: opts.clientSecret, resource, fetch: opts.fetch };
  await expect(mintAgentToken(general)).rejects.toThrow();
  for (const override of [
    { ttlSeconds: 301 }, { ttlSeconds: 1.1 }, { readInputs: "{}" }, { readList: list.trim() },
    { readList: list.replace("agent", "person") }, { issuer: "http://accounts.example" }, { scope: value },
    { readInputs: '{"notes_summary":{"token":"unwanted"}}' },
  ]) await expect(mintAgentReadToken({ ...opts, ...override })).rejects.toThrow();
  expect(forms).toHaveLength(2);
  const broad = await mintAgentToken({ ...general, resource: MCP_AUDIENCE });
  await expect(verifyAgentReadToken(broad.access_token, { jwks })).rejects.toThrow();
  const request = { ...opts, jwks, readInputs: undefined };
  const sample = await mintAgentReadToken(request);
  const send = (json: unknown) => async () => Response.json(json);
  for (const reply of [broad, first, { ...sample, token_type: "DPoP" }, { ...sample, refresh_token: "no" },
    { ...sample, expires_in: 301 }, { ...sample, scope: "wallet:charge" }]) {
    await expect(mintAgentReadToken({ ...request, fetch: send(reply) })).rejects.toThrow();
  }
  for (const override of [
    { orgId: "other" }, { clientId: "other" }, { ttlSeconds: 1 }, { agent: { ...agent, id: "agt_live_else1234" } },
    { readList: list.replace("_summary", "_detail") }, { readInputs: opts.readInputs },
  ]) await expect(mintAgentReadToken({ ...request, fetch: send(sample), ...override })).rejects.toThrow();
});

it("enforces a reviewed workspace client policy on active agents and protects previews across edits", async () => {
  const { env, acme, form, govern, mint, catalog } = await world();
  const { admetos_reads: _, ...general } = form;
  const broad = (await tokenRequest(env, govern, new URLSearchParams({ ...general, resource: MCP_AUDIENCE }))).json.access_token as string;
  const listed = (await mint()).json.access_token as string;
  const exact = { admetos_inputs: JSON.stringify(await mcpFixedReadInputs('{"notes_summary":{}}', ["notes_summary"], crypto.randomUUID())) };
  const fixed = (await mint(exact)).json.access_token as string;
  const visible = async (token: string) => {
    const response = await catalog(token);
    expect(response.status).toBe(200);
    const { apps } = await response.json() as { apps: CatalogEntry[] };
    return apps.flatMap(p => p.tools.map(t => t.name)).sort();
  };
  const post = (values: Record<string, string>, editor = acme.owner.browser) =>
    editor.fetch("/mcp-clients", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ org: "acme", list: "connected", intent: "preview", action: "settings", oauth: "all",
        dpop: "off", keys: "on", specialists: "on", ...values }).toString(),
    });
  const propose = async (revision: number, agents: string) => {
    const fields = { agents, revision: String(revision), agentPolicy: "1" };
    const response = await post(fields);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Active agent identities · 1");
    expect(html).not.toContain(agent.id);
    const confirmation = /name="confirmation" value="(v3\.[0-9]+\.[^"]+)"/.exec(html)?.[1]!;
    expect(confirmation).toBeTruthy();
    return { ...fields, intent: "save", confirmation };
  };
  expect(await visible(broad)).toEqual(["detail", "save", "summary"]);
  expect((await post({ revision: "0", agents: "selected" })).status).toBe(400);
  const selected = await propose(0, "selected");
  expect((await post(selected, acme.member.browser)).status).toBe(404);
  const second = new Browser(env);
  expect((await second.post("/login/password", { email: acme.owner.email, password: "correct horse battery" })).status).toBe(303);
  expect((await post(selected, second)).status).toBe(409);
  const [version, until, proof] = selected.confirmation.split(".");
  expect((await post({ ...selected, confirmation: [version, Number(until) - 1, proof].join(".") })).status).toBe(409);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Number(until) * 1_000);
  try { expect((await post(selected)).status).toBe(409); } finally { clock.mockRestore(); }
  expect((await post({ ...selected, agents: "off" })).status).toBe(409);
  expect((await post(selected)).status).toBe(200);
  expect((await post(selected)).status).toBe(409);
  expect((await post({ revision: "1", agents: "on" })).status).toBe(400);
  expect(await visible(broad)).toEqual([]);
  expect(await visible(listed)).toEqual(["summary"]);
  expect(await visible(fixed)).toEqual(["summary"]);
  const page = () => acme.owner.browser.fetch("/mcp-permissions/current?org=acme&target=agent:" + agent.id);
  const view = await (await page()).text();
  expect(view).toContain("General agent tokens are blocked");
  expect(view).toContain("notes_summary");
  expect(view).toContain("notes_detail");
  expect(view).not.toContain("notes_save");
  const locked = await propose(1, "fixed");
  const store = env.sqlite;
  // A changed impact count between the two views needs a fresh preview.
  store.prepare("update agentPrincipal set status='revoked' where agentId=?").run(agent.id);
  expect((await post(locked)).status).toBe(409);
  store.prepare("update agentPrincipal set status='active' where agentId=?").run(agent.id);
  expect((await post(locked)).status).toBe(200);
  expect(await visible(broad)).toEqual([]);
  expect(await visible(listed)).toEqual([]);
  expect(await visible(fixed)).toEqual(["summary"]);
  expect((await mint()).status).toBe(400);
  expect((await mint(exact)).status).toBe(200);
  expect(await (await page()).text()).toContain("Govern must fix the exact arguments");
  expect((await post(await propose(2, "off"))).status).toBe(200);
  expect(await visible(fixed)).toEqual([]);
  expect((await mint(exact)).status).toBe(400);
  expect((await post(await propose(3, "on"))).status).toBe(200);
  expect(await visible(broad)).toEqual(["detail", "save", "summary"]);
  const changes = store.prepare("select detail from auditLog where action='mcp_clients.changed' order by seq").all() as { detail: string }[];
  expect(changes.map(r => JSON.parse(r.detail).agentReads)).toEqual(["selected", "fixed", "off", "general"]);
  expect(JSON.stringify(changes)).not.toMatch(/notes|sha256|agt_live|nonce/);
});
