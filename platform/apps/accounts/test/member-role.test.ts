import { describe, expect, it } from "vitest";
import { decodeJwt } from "jose";
import { ACCOUNTS_AUDIENCE, EVENTS_AUDIENCE, MemberRoleView, WEB_APP } from "@admetos/contracts";
import type { RegisteredApp } from "../src/clients.js";
import { ISSUER, manifest, org, register, setup, tokenRequest, type Env } from "./helpers.js";

/**
 * A member's role, read by the agent layer's machine token (ADR 0076 decision 14, src/member-role.ts).
 */

const AGENT_LAYER_SCOPES = ["openid", "profile", "offline_access", "org:read", "events:subscribe"];

async function world() {
  const env = await setup();
  const agents = await register(env, manifest({ id: "agents", firstParty: true, scopes: AGENT_LAYER_SCOPES }));
  const operate = await register(env, manifest({ id: "operate", firstParty: true, scopes: ["openid", "org:read", "events:subscribe"] }));
  const web = await register(env, manifest({ id: WEB_APP, firstParty: true, scopes: ["openid", "profile", "email", "offline_access", "org:read"] }));
  const acme = await org(env, "acme");
  const globex = await org(env, "globex");
  for (const app of ["agents", "operate"]) await acme.owner.browser.post("/install", { app, organizationId: acme.id });
  await globex.owner.browser.post("/install", { app: "agents", organizationId: globex.id });
  return { env, agents, operate, web, acme, globex };
}

function machine(env: Env, app: RegisteredApp, fields: Record<string, string>) {
  return tokenRequest(env, app, new URLSearchParams({ grant_type: "client_credentials", ...fields }));
}

async function roleToken(env: Env, app: RegisteredApp, orgSlug: string): Promise<string> {
  const res = await machine(env, app, { org: orgSlug, resource: ACCOUNTS_AUDIENCE });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json.access_token as string;
}

function read(env: Env, path: string, token?: string) {
  return env.app.request(`${ISSUER}${path}`, { headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
}

function audit(env: Env) {
  return env.sqlite.prepare(`select "organizationId", "userId", "actorType", "actorId", "target", "detail" from "auditLog" where "action" = 'member.role_read' order by "seq"`).all() as {
    organizationId: string;
    userId: string | null;
    actorType: string;
    actorId: string;
    target: string;
    detail: string;
  }[];
}

describe("a member's role for the agent layer's machine token", () => {
  it("is a machine token at Accounts' audience: org:read alone, the installation's workspace, role app", async () => {
    const w = await world();
    const token = await roleToken(w.env, w.agents, "acme");
    const claims = decodeJwt(token);
    expect(claims.aud).toBe(ACCOUNTS_AUDIENCE);
    expect(claims.scope).toBe("org:read");
    expect(claims.app).toBe("agents");
    expect(claims.org).toMatchObject({ id: w.acme.id, role: "app" });
    expect(claims.sub).toBe(w.agents.clientId);
  });

  it("answers owner, member and null, and audits every read", async () => {
    const w = await world();
    const token = await roleToken(w.env, w.agents, "acme");
    const owner = await read(w.env, `/v1/orgs/acme/members/${w.acme.owner.id}/role`, token);
    expect(owner.status).toBe(200);
    expect(owner.headers.get("cache-control")).toBe("no-store");
    expect(MemberRoleView.parse(await owner.json())).toEqual({ role: "owner" });
    expect(await (await read(w.env, `/v1/orgs/${w.acme.id}/members/${w.acme.member.id}/role`, token)).json()).toEqual({ role: "member" });
    // Someone in another workspace, and an id that names nobody, read the same: not a member.
    expect(await (await read(w.env, `/v1/orgs/acme/members/${w.globex.owner.id}/role`, token)).json()).toEqual({ role: null });
    expect(await (await read(w.env, "/v1/orgs/acme/members/usr_nobody/role", token)).json()).toEqual({ role: null });

    const rows = audit(w.env);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ organizationId: w.acme.id, userId: w.acme.owner.id, actorType: "app", actorId: "agents", target: w.acme.owner.id });
    expect(JSON.parse(rows[0]!.detail)).toEqual({ role: "owner" });
    expect(rows[2]).toMatchObject({ organizationId: w.acme.id, userId: null, target: w.globex.owner.id });
    expect(JSON.parse(rows[2]!.detail)).toEqual({ role: null });
  });

  it("follows a role change at once", async () => {
    const w = await world();
    const token = await roleToken(w.env, w.agents, "acme");
    w.env.sqlite.prepare(`update "member" set "role" = 'admin' where "userId" = ? and "organizationId" = ?`).run(w.acme.member.id, w.acme.id);
    expect(await (await read(w.env, `/v1/orgs/acme/members/${w.acme.member.id}/role`, token)).json()).toEqual({ role: "admin" });
  });

  it("is scoped to the token's workspace", async () => {
    const w = await world();
    const token = await roleToken(w.env, w.agents, "acme");
    for (const path of [`/v1/orgs/globex/members/${w.globex.owner.id}/role`, `/v1/orgs/${w.globex.id}/members/${w.globex.owner.id}/role`, `/v1/orgs/nowhere/members/${w.acme.owner.id}/role`]) {
      const res = await read(w.env, path, token);
      expect(res.status, path).toBe(403);
    }
    expect(audit(w.env)).toHaveLength(0);
  });

  it("stops with the installation, not with the token", async () => {
    const w = await world();
    const token = await roleToken(w.env, w.agents, "acme");
    await w.acme.owner.browser.post("/orgs/acme/apps/remove", { app: "agents" });
    expect((await read(w.env, `/v1/orgs/acme/members/${w.acme.owner.id}/role`, token)).status).toBe(403);
    const again = await machine(w.env, w.agents, { org: "acme", resource: ACCOUNTS_AUDIENCE });
    expect(again.json.error).toBe("invalid_grant");
  });

  it("is never issued to another app, beside another audience, or with another scope", async () => {
    const w = await world();
    const other = await machine(w.env, w.operate, { org: "acme", resource: ACCOUNTS_AUDIENCE });
    expect(other.json.error).toBe("invalid_target");
    const web = await machine(w.env, w.web, { org: "acme", resource: ACCOUNTS_AUDIENCE });
    expect(web.json.error).toBe("invalid_target");
    const mixed = await tokenRequest(w.env, w.agents, new URLSearchParams([["grant_type", "client_credentials"], ["org", "acme"], ["resource", ACCOUNTS_AUDIENCE], ["resource", EVENTS_AUDIENCE]]));
    expect(mixed.json.error).toBe("invalid_target");
    const wider = await machine(w.env, w.agents, { org: "acme", resource: ACCOUNTS_AUDIENCE, scope: "org:read events:subscribe" });
    expect(wider.json.error).toBe("invalid_scope");
    const noOrg = await machine(w.env, w.agents, { resource: ACCOUNTS_AUDIENCE });
    expect(noOrg.status).toBe(400);
  });

  it("refuses no token, a person's token and another app's machine token", async () => {
    const w = await world();
    expect((await read(w.env, `/v1/orgs/acme/members/${w.acme.owner.id}/role`)).status).toBe(401);
    expect((await read(w.env, `/v1/orgs/acme/members/${w.acme.owner.id}/role`, "not-a-token")).status).toBe(401);
    // Operate's own machine token is not an accounts token at all.
    const operate = await machine(w.env, w.operate, { org: "acme" });
    expect(operate.status, JSON.stringify(operate.json)).toBe(200);
    expect((await read(w.env, `/v1/orgs/acme/members/${w.acme.owner.id}/role`, operate.json.access_token as string)).status).toBe(401);
    expect(audit(w.env)).toHaveLength(0);
  });

  it("does not give the agent layer a person's accounts token", async () => {
    const w = await world();
    // Linked to the audience for its machine token, the agent layer still cannot trade a person's refresh token for it.
    const res = await tokenRequest(w.env, w.agents, new URLSearchParams({ grant_type: "refresh_token", refresh_token: "anything", resource: ACCOUNTS_AUDIENCE }));
    expect(res.json.error).toBe("invalid_target");
  });
});
