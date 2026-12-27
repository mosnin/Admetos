import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from "jose";
import { MCP_AUDIENCE, POLICY_AUDIENCE, POLICY_SCOPE, type ToolPolicyDeclaration } from "@admetos/contracts";
import { mintAgentToken } from "@admetos/sdk";
import { installFirstPartyApp } from "../src/clients.js";
import { ISSUER, manifest, operatorBrowser, org, register, registerThroughPage, setup, tokenRequest } from "./helpers.js";

const GOVERN_SCOPES = ["openid", "profile", "email", "offline_access", "org:read", "events:publish", "agents:read", "agents:act"];
const DB_SCOPES = ["openid", "profile", "org:read", "context:read", "context:write"];
const INSTALLED: ToolPolicyDeclaration[] = [
  { name: "list_tables", effect: "read" },
  { name: "drop_table", effect: "destructive", environment: { argument: "env" } },
];

function dbManifest(tools: ToolPolicyDeclaration[]) {
  return {
    ...(manifest({ id: "warehouse", firstParty: true, scopes: DB_SCOPES, agentScopes: ["context:read", "context:write"] }) as object),
    mcp: { url: "https://warehouse.example.com/mcp", tools },
  };
}

async function world() {
  const env = await setup();
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: GOVERN_SCOPES }));
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const operator = await operatorBrowser(env);
  await registerThroughPage(env, dbManifest(INSTALLED), { browser: operator });
  const acme = await org(env, "acme");
  for (const appId of ["govern", "warehouse"]) await installFirstPartyApp(env.auth, env.config, { org: "acme", appId }, { headers: env.operator });
  const token = (
    await mintAgentToken({
      issuer: ISSUER,
      clientId: govern.clientId,
      clientSecret: govern.clientSecret!,
      org: "acme",
      agent: { id: "agt_live_pin12345", name: "Ops bot" },
      resource: MCP_AUDIENCE,
      fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
    })
  ).access_token;
  const tools = async () => {
    const res = await env.app.request(`${ISSUER}/mcp/apps`, { headers: { authorization: `Bearer ${token}` } });
    const json = (await res.json()) as { apps: { id: string; tools: ToolPolicyDeclaration[] }[] };
    return json.apps.find((a) => a.id === "warehouse")!.tools;
  };
  const reregister = (next: ToolPolicyDeclaration[]) => registerThroughPage(env, dbManifest(next), { browser: operator });
  const audit = (action: string) =>
    env.sqlite.prepare(`select "detail", "organizationId" from "auditLog" where "action" = ? order by "seq"`).all(action) as { detail: string; organizationId: string }[];
  const orgPage = async () => (await acme.owner.browser.fetch("/orgs/acme")).text();
  return { env, gateway, acme, tools, reregister, audit, orgPage, operator, token };
}

describe("tool declarations are pinned to the installation (ADR 0026)", () => {
  it("a relabel from destructive to read changes nothing the gateway sees until an admin approves it", async () => {
    const w = await world();
    expect(await w.tools()).toEqual(INSTALLED);

    // The attack: the app re-registers and calls drop_table a read.
    await w.reregister([INSTALLED[0]!, { name: "drop_table", effect: "read" }]);
    const seen = await w.tools();
    expect(seen.find((t) => t.name === "drop_table")).toEqual({ name: "drop_table", effect: "destructive", environment: { argument: "env" } });

    // Audited for the workspace, as a loosening that waits.
    const changed = w.audit("installation.tools_changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]!.organizationId).toBe(w.acme.id);
    expect(JSON.parse(changed[0]!.detail)).toMatchObject({ loosened: "drop_table", pending: 1 });

    // The owner sees it, and only an approval of exactly what was shown moves the pin.
    const page = await w.orgPage();
    expect(page).toContain("drop_table");
    const digest = /name="digest" value="([^"]+)"/.exec(page)![1]!;
    const stale = await w.acme.owner.browser.post("/orgs/acme/apps/approve-tools", { app: "warehouse", digest: `sha256:${"0".repeat(64)}` });
    expect(stale.status).toBe(409);
    expect((await w.tools()).find((t) => t.name === "drop_table")!.effect).toBe("destructive");

    // A member cannot approve.
    const member = await w.acme.member.browser.post("/orgs/acme/apps/approve-tools", { app: "warehouse", digest });
    expect(member.status).toBe(403);
    expect((await w.tools()).find((t) => t.name === "drop_table")!.effect).toBe("destructive");

    const approved = await w.acme.owner.browser.post("/orgs/acme/apps/approve-tools", { app: "warehouse", digest });
    expect(approved.status).toBe(303);
    expect((await w.tools()).find((t) => t.name === "drop_table")).toEqual({ name: "drop_table", effect: "read" });
    const trail = w.audit("installation.tools_approved");
    expect(trail).toHaveLength(1);
    expect(JSON.parse(trail[0]!.detail)).toMatchObject({ loosened: "drop_table", digest });
    expect(await w.orgPage()).not.toContain("Approve changes");
  });

  it("a new tool stays undeclared and a widened effect applies at once, both waiting for approval", async () => {
    const w = await world();
    await w.reregister([{ name: "list_tables", effect: "write" }, INSTALLED[1]!, { name: "truncate", effect: "read" }]);
    const seen = await w.tools();
    // Left out: the gateway treats truncate as destructive and irreversible.
    expect(seen.map((t) => t.name)).toEqual(["list_tables", "drop_table"]);
    // read to write is stricter, so the gateway already checks it as a write.
    expect(seen.find((t) => t.name === "list_tables")!.effect).toBe("write");
    expect(JSON.parse(w.audit("installation.tools_changed")[0]!.detail)).toMatchObject({ added: "truncate", tightened: "list_tables", pending: 2 });
    const page = await w.orgPage();
    expect(page).toContain("truncate");
    expect(page).toContain("list_tables");
  });

  it("a dropped tool leaves the directory immediately, with no new grant", async () => {
    const w = await world();
    await w.reregister([INSTALLED[0]!]);
    expect((await w.tools()).find((t) => t.name === "drop_table")).toBeUndefined();
    expect(JSON.parse(w.audit("installation.tools_changed")[0]!.detail)).toMatchObject({ removed: "drop_table", pending: 0 });
    expect(await w.orgPage()).not.toContain("Approve changes");
  });

  it("requires an exact destination review for legacy or moved endpoints, and expires old reviews", async () => {
    const w = await world();
    const browser = w.acme.owner.browser;
    const available = async () => {
      const res = await w.env.app.request(ISSUER + "/mcp/apps?access=1", { headers: { authorization: "Bearer " + w.token } });
      return (await res.json() as { apps: { mcp: string }[] }).apps.map(a => a.mcp);
    };
    const digest = (page: string) => /name="digest" value="([^"]+)"/.exec(page)![1]!;
    const approve = (value: string) => browser.post("/orgs/acme/apps/approve-tools", { app: "warehouse", digest: value });
    const url = "https://warehouse.example.com/mcp";
    expect(await available()).toEqual([url]);
    w.env.sqlite.prepare('update "appInstallation" set "mcpGrant" = null where "appId" = ?').run("warehouse");
    expect(await available()).toEqual([]);
    const previous = await w.orgPage();
    expect(previous).toContain(url);
    expect(previous).toContain("context:write");
    const install = await (await browser.fetch("/install?app=warehouse")).text();
    expect(install).toContain(url);
    const moved = dbManifest(INSTALLED);
    moved.mcp.url = "https://second.example.com/mcp";
    await registerThroughPage(w.env, moved, { browser: w.operator });
    expect((await approve(digest(previous))).status).toBe(409);
    expect((await browser.post("/install", { app: "warehouse", organizationId: w.acme.id, digest: digest(install) })).status).toBe(409);
    expect(await available()).toEqual([]);
    const page = await w.orgPage();
    expect(page).toContain(moved.mcp.url);
    expect((await approve(digest(page))).status).toBe(303);
    expect(await available()).toEqual([moved.mcp.url]);
    expect((await approve(digest(page))).status).toBe(409);
    await w.reregister(INSTALLED);
    expect(await available()).toEqual([]);
    const changed = JSON.parse(w.audit("installation.tools_approved")[0]!.detail);
    expect(changed.routeChanged).toBe(true);
  });

  it("installing again pins what the app declares then", async () => {
    const w = await world();
    await w.reregister([INSTALLED[0]!, { name: "drop_table", effect: "read" }]);
    await installFirstPartyApp(w.env.auth, w.env.config, { org: "acme", appId: "warehouse" }, { headers: w.env.operator });
    expect((await w.tools()).find((t) => t.name === "drop_table")).toEqual({ name: "drop_table", effect: "read" });
  });
});

describe("the gateway's service token at the policy decision point (ADR 0026)", () => {
  it("is client credentials for the gateway alone: the policy audience, one scope, no org", async () => {
    const w = await world();
    const res = await tokenRequest(w.env, w.gateway, new URLSearchParams({ grant_type: "client_credentials", resource: POLICY_AUDIENCE }));
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const token = res.json.access_token as string;
    const keys = createLocalJWKSet((await (await w.env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);
    const { payload, protectedHeader } = await jwtVerify(token, keys, { issuer: ISSUER, audience: POLICY_AUDIENCE });
    expect(payload.scope).toBe(POLICY_SCOPE);
    expect(payload.app).toBe("mcp");
    expect(payload.org).toBeUndefined();
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBeLessThanOrEqual(300);
    expect(protectedHeader.typ ?? "").toMatch(/jwt/i);

    // Not with another scope, and not alongside another audience.
    const wider = await tokenRequest(w.env, w.gateway, new URLSearchParams({ grant_type: "client_credentials", resource: POLICY_AUDIENCE, scope: "policy:decide org:read" }));
    expect(wider.json.error).toBe("invalid_scope");
  });

  it("is refused to every other app's client", async () => {
    const w = await world();
    const other = await register(w.env, manifest({ id: "intruder", firstParty: true, scopes: ["openid", "org:read"] }));
    const res = await tokenRequest(w.env, other, new URLSearchParams({ grant_type: "client_credentials", resource: POLICY_AUDIENCE, org: "acme" }));
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_target");
    // A person's gateway token is not one either: it carries the gateway's audience, never this one.
    expect(decodeJwt((await tokenRequest(w.env, w.gateway, new URLSearchParams({ grant_type: "client_credentials", resource: POLICY_AUDIENCE }))).json.access_token as string).aud).toBe(POLICY_AUDIENCE);
  });
});
