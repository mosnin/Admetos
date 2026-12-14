import { describe, expect, it } from "vitest";
import { decodeJwt } from "jose";
import { ACCOUNTS_AUDIENCE, EVENTS_AUDIENCE, MemberRoleView, WEB_APP } from "@admetos/contracts";
import type { RegisteredApp } from "../src/clients.js";
import { MEMBER_ROLE_READS_PER_MINUTE } from "../src/security.js";
import { ISSUER, follow, location, manifest, org, queryOf, register, setup, startAuthorize, tokenRequest, type Browser, type Env } from "./helpers.js";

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

/** Sign `who` in to `app` in acme, as its Worker does, and answer the person's real refresh token. */
async function personRefresh(w: Awaited<ReturnType<typeof world>>, app: RegisteredApp, who: { browser: Browser }, scopes: string[]): Promise<string> {
  const pending = await startAuthorize(app, { scopes, orgHint: "acme" });
  let step = await follow(who.browser, pending.url);
  if (new URL(step.url).pathname.startsWith("/select-org")) {
    step = await follow(who.browser, location(await who.browser.post("/select-org", { organizationId: w.acme.id, oauth_query: queryOf(step.url) })));
  }
  const code = new URL(step.url).searchParams.get("code");
  expect(code, step.url).toBeTruthy();
  const tokens = await tokenRequest(w.env, app, new URLSearchParams({ grant_type: "authorization_code", code: code!, code_verifier: pending.verifier, redirect_uri: `https://${app.appId}.example.com/callback` }));
  expect(tokens.status, JSON.stringify(tokens.json)).toBe(200);
  expect(typeof tokens.json.refresh_token).toBe("string");
  return tokens.json.refresh_token as string;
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

  it("does not give the agent layer a person's accounts token, for a real refresh token", async () => {
    const w = await world();
    const refresh = await personRefresh(w, w.agents, w.acme.owner, ["openid", "offline_access", "org:read"]);
    // Linked to the audience for its machine token, the agent layer still cannot trade a person's refresh token for it.
    const res = await tokenRequest(w.env, w.agents, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, resource: ACCOUNTS_AUDIENCE }));
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_target");
    expect(res.json.access_token).toBeUndefined();
    // The refusal is about the audience: the same refresh token still refreshes without it.
    const plain = await tokenRequest(w.env, w.agents, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh }));
    expect(plain.status, JSON.stringify(plain.json)).toBe(200);
  });

  it("refuses a person's real accounts token from the Admetos app's refresh exchange", async () => {
    const w = await world();
    const refresh = await personRefresh(w, w.web, w.acme.owner, ["openid", "profile", "email", "offline_access", "org:read"]);
    const res = await tokenRequest(w.env, w.web, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, resource: ACCOUNTS_AUDIENCE }));
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const token = res.json.access_token as string;
    expect(decodeJwt(token).aud).toBe(ACCOUNTS_AUDIENCE);
    const answer = await read(w.env, `/v1/orgs/acme/members/${w.acme.member.id}/role`, token);
    expect(answer.status).toBe(403);
    expect(audit(w.env)).toHaveLength(0);
  });

  it("asks for the app's client as it is now: a disabled client, or one no longer first party, reads nothing", async () => {
    const w = await world();
    const token = await roleToken(w.env, w.agents, "acme");
    const path = `/v1/orgs/acme/members/${w.acme.owner.id}/role`;
    const row = w.env.sqlite.prepare(`select "metadata" from "oauthClient" where "clientId" = ?`).get(w.agents.clientId) as { metadata: string };
    const meta = JSON.parse(row.metadata);
    const firstParty = (on: boolean) => {
      const next = structuredClone(meta);
      next.admetos.firstParty = on;
      w.env.sqlite.prepare(`update "oauthClient" set "metadata" = ? where "clientId" = ?`).run(JSON.stringify(next), w.agents.clientId);
    };
    firstParty(false);
    expect((await read(w.env, path, token)).status).toBe(403);
    firstParty(true);
    expect((await read(w.env, path, token)).status).toBe(200);
    w.env.sqlite.prepare(`update "oauthClient" set "disabled" = 1 where "clientId" = ?`).run(w.agents.clientId);
    expect((await read(w.env, path, token)).status).toBe(403);
    w.env.sqlite.prepare(`delete from "oauthClient" where "clientId" = ?`).run(w.agents.clientId);
    expect((await read(w.env, path, token)).status).toBe(403);
    expect(audit(w.env)).toHaveLength(1);
  });

  // Three hundred real requests: seconds on an idle machine, so it gets its own time.
  it("limits each app's reads per workspace, before anything is read or audited", async () => {
    const w = await world();
    const acme = await roleToken(w.env, w.agents, "acme");
    const globex = await roleToken(w.env, w.agents, "globex");
    const path = `/v1/orgs/acme/members/${w.acme.owner.id}/role`;
    for (let i = 0; i < MEMBER_ROLE_READS_PER_MINUTE; i++) expect((await read(w.env, path, acme)).status).toBe(200);
    const over = await read(w.env, path, acme);
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: string }).error).toBe("rate_limited");
    expect(audit(w.env)).toHaveLength(MEMBER_ROLE_READS_PER_MINUTE);
    // Another workspace's count is its own.
    expect((await read(w.env, `/v1/orgs/globex/members/${w.globex.owner.id}/role`, globex)).status).toBe(200);
  }, 120_000);
});
