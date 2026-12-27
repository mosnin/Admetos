import { describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import {
  ACCESS_TOKEN_TYPE,
  AGENTS_AUDIENCE,
  AGENTS_GATEWAY_SCOPE,
  EVENTS_AUDIENCE,
  MCP_AUDIENCE,
  MCP_ORIGIN,
  MCP_STATELESS_VERSION,
  TOKEN_EXCHANGE_GRANT,
} from "@admetos/contracts";
import { admetosVerifier } from "@admetos/sdk";
import { installFirstPartyApp, type RegisteredApp } from "../src/clients.js";
import { Browser, ISSUER, appAudience, follow, location, manifest, operatorBrowser, org, queryOf, register, setup, startAuthorize, tokenRequest, type Env } from "./helpers.js";

/**
 * ADR 0027, A4: a specialist a person summoned reads a product as that person.
 * The agent layer refreshes that person's dock session for the gateway's
 * audience, narrowed to `AGENTS_GATEWAY_SCOPE`, and the gateway exchanges the
 * token as it would any person's.
 */

const DOCK_SCOPES = ["openid", "offline_access", "org:read", AGENTS_GATEWAY_SCOPE];
const AGENT_LAYER_SCOPES = ["openid", "profile", "offline_access", "org:read", AGENTS_GATEWAY_SCOPE, "events:subscribe"];
const APP_SCOPES = ["openid", "profile", "email", "org:read", "context:read", "context:write", "events:publish"];
const CALLBACK = "https://agents.example.com/callback";

async function world(opts: Parameters<typeof setup>[0] = {}) {
  const env = await setup(opts);
  const agents = await register(env, manifest({ id: "agents", firstParty: true, scopes: AGENT_LAYER_SCOPES }));
  const intruder = await register(env, manifest({ id: "intruder", firstParty: true, scopes: AGENT_LAYER_SCOPES }));
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  await register(env, { ...(manifest({ id: "operate", firstParty: true, scopes: APP_SCOPES }) as object), mcp: { url: "https://operate.example.com/api/mcp" } });
  const acme = await org(env, "acme");
  await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "operate" }, { headers: env.operator });
  return { env, agents, intruder, gateway, acme };
}

type World = Awaited<ReturnType<typeof world>>;

/** A person opens the dock: the agent layer's sign-in for the agents audience, in acme, as the dock does it. */
async function dockSignIn(w: World, who: { browser: Browser }, app: RegisteredApp = w.agents, scopes = DOCK_SCOPES, resource: string | null = AGENTS_AUDIENCE) {
  const pending = await startAuthorize(app, { scopes, orgHint: "acme" });
  let step = await follow(who.browser, resource ? `${pending.url}&resource=${encodeURIComponent(resource)}` : pending.url);
  if (new URL(step.url).pathname.startsWith("/select-org")) {
    const picked = await who.browser.post("/select-org", { organizationId: w.acme.id, oauth_query: queryOf(step.url) });
    step = await follow(who.browser, location(picked));
  }
  const code = new URL(step.url).searchParams.get("code");
  expect(code, step.url).toBeTruthy();
  const res = await tokenRequest(w.env, app, form({ grant_type: "authorization_code", code: code!, code_verifier: pending.verifier, redirect_uri: `https://${app.appId}.example.com/callback` }, ...(resource ? [resource] : [])));
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return { access: res.json.access_token as string, refresh: res.json.refresh_token as string };
}

function form(body: Record<string, string>, ...resources: string[]): URLSearchParams {
  const params = new URLSearchParams(body);
  for (const r of resources) params.append("resource", r);
  return params;
}

function gatewayRefresh(w: World, refresh: string, extra: Record<string, string> = {}, app: RegisteredApp = w.agents, ...resources: string[]) {
  return tokenRequest(w.env, app, form({ grant_type: "refresh_token", refresh_token: refresh, scope: AGENTS_GATEWAY_SCOPE, ...extra }, ...(resources.length ? resources : [MCP_AUDIENCE])));
}

function exchange(w: World, subject: string) {
  return tokenRequest(
    w.env,
    w.gateway,
    new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT, subject_token: subject, subject_token_type: ACCESS_TOKEN_TYPE, resource: appAudience("operate") }),
  );
}

async function catalog(env: Env, token: string) {
  return (await env.app.request(`${ISSUER}/mcp/apps`, { headers: { authorization: `Bearer ${token}` } })).status;
}

async function jwks(env: Env) {
  return createLocalJWKSet((await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);
}

describe("the agent layer at the gateway, as the person who summoned (ADR 0027, A4)", () => {
  it("lets a member select specialist reads under mandatory individual enrollment", async () => {
    const w = await world();
    await register(w.env, { ...manifest({ id: "notes", firstParty: true, scopes: APP_SCOPES }) as object, mcp: {
      url: "https://notes.example.com/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name: "list_notes", effect: "read", access: { scopes: ["context:read"], principals: ["person"] } },
        { name: "change_note", effect: "write", access: { scopes: ["context:write"], principals: ["person"] } },
      ],
    } });
    await installFirstPartyApp(w.env.auth, w.env.config, { org: "acme", appId: "notes" }, { headers: w.env.operator });
    const dock = await dockSignIn(w, w.acme.member);
    const gateway = await gatewayRefresh(w, dock.refresh);
    expect(gateway.status).toBe(200);
    expect(w.env.sqlite.prepare("select count(*) as n from oauthConsent where clientId=? and userId=? and referenceId=?")
      .get(w.agents.clientId, w.acme.member.id, w.acme.id)).toEqual({ n: 0 });
    const visible = async () => {
      const response = await w.env.app.request(ISSUER + "/mcp/apps?access=1", {
        headers: { authorization: "Bearer " + gateway.json.access_token },
      });
      expect(response.status).toBe(200);
      const { apps } = await response.json() as { apps: { id: string; tools: { name: string }[] }[] };
      return apps.flatMap(a => a.tools.map(t => a.id + "_" + t.name));
    };
    const browser = w.acme.member.browser;
    const save = (target: string, preset: string, fields: Record<string, string>) =>
      browser.fetch("/mcp-permissions", { method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ org: "acme", target, revision: "0", preset, ...fields }).toString() });
    expect(await visible()).toEqual(["notes_list_notes"]);
    expect((await save("me", "inherit", { enrollment: "require" })).status).toBe(200);
    expect(await visible()).toEqual([]);
    const chosen = "specialists:" + w.agents.clientId;
    const review = async () => {
      const res = await browser.fetch("/mcp-permissions/current?org=acme&target=" + encodeURIComponent(chosen));
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("live dock session");
      expect(html).not.toContain("notes_change_note");
      return html;
    };
    expect(await review()).toContain("A higher level requires an individual selection");
    const hub = await (await browser.fetch("/mcp-permissions?org=acme")).text();
    expect(hub).toContain(chosen);
    expect(hub).not.toContain("specialists:" + w.intruder.clientId);
    expect((await save("specialists:" + w.intruder.clientId, "inherit", {})).status).toBe(404);
    const page = await browser.fetch("/mcp-permissions?org=acme&target=" + encodeURIComponent(chosen));
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Admetos specialists");
    expect(html).not.toContain("notes_change_note");
    expect(html).not.toContain('name="graph"');
    const binding = /name="binding\.notes" value="(sha256:[a-f0-9]{64})"/.exec(html)?.[1];
    expect(binding).toBeTruthy();
    expect((await save(chosen, "custom", {
      "binding.notes": binding!, scope: "notes/context:read", tool: "notes_list_notes",
    })).status).toBe(200);
    expect(await visible()).toEqual(["notes_list_notes"]);

    const { saveBoundary } = await import("../src/mcp-boundaries.js");
    const rules = { oauth: "approved" as const, approved: [], keys: false, agents: true, specialists: false };
    const control = (revision: number, specialists: boolean) =>
      saveBoundary(w.env.auth.security.db, w.acme.id, w.acme.owner.id, { kind: "workspace" }, revision,
        { version: 1, mode: "inherit", clients: { ...rules, specialists } });
    expect(await review()).toContain("notes_list_notes");
    expect(await control(0, false)).toBe(true);
    expect(await review()).not.toContain("notes_list_notes");
    expect(await visible()).toEqual([]);
    const blocked = await browser.fetch("/mcp-permissions?org=acme&target=" + encodeURIComponent(chosen));
    expect(await blocked.text()).toContain("Workspace client rules block");
    expect(await control(1, true)).toBe(true);
    expect(await visible()).toEqual(["notes_list_notes"]);
  });

  it("refreshes a dock session for the gateway: that person, that org, context:read alone, then exchanged as the person", async () => {
    const w = await world();
    const dock = await dockSignIn(w, w.acme.member);
    const res = await gatewayRefresh(w, dock.refresh);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const claims = decodeJwt(res.json.access_token as string);
    expect([claims.aud].flat().filter((a) => a !== `${ISSUER}/oauth2/userinfo`)).toEqual([MCP_AUDIENCE]);
    expect(claims).toMatchObject({ sub: w.acme.member.id, scope: AGENTS_GATEWAY_SCOPE, client_id: w.agents.clientId, app: "agents", org: { slug: "acme", role: "member" } });
    expect(res.json.id_token).toBeUndefined();

    // The gateway reads as the person: the catalog, and an exchange at Operate narrowed to the same scope.
    expect(await catalog(w.env, res.json.access_token as string)).toBe(200);
    const exchanged = await exchange(w, res.json.access_token as string);
    expect(exchanged.status, JSON.stringify(exchanged.json)).toBe(200);
    const v = admetosVerifier({ issuer: ISSUER, audience: appAudience("operate"), jwks: await jwks(w.env) });
    expect(await v.verifyAccessToken(exchanged.json.access_token as string, ["context:read"])).toMatchObject({
      sub: w.acme.member.id,
      scope: AGENTS_GATEWAY_SCOPE,
      org: { slug: "acme", role: "member" },
    });

    // The dock session keeps its own scopes: its refresh token (session-bound, so not rotated) still gets the dock its agents token.
    expect(res.json.refresh_token).toBeUndefined();
    const rotated = dock.refresh;
    const back = await tokenRequest(w.env, w.agents, form({ grant_type: "refresh_token", refresh_token: rotated }, AGENTS_AUDIENCE));
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    expect(decodeJwt(back.json.access_token as string)).toMatchObject({ sub: w.acme.member.id, scope: "org:read" });
    // And the gateway again from the one after that.
    expect((await gatewayRefresh(w, (back.json.refresh_token as string | undefined) ?? rotated)).status).toBe(200);
  });

  it("refuses every widening: a code, another audience beside it, another scope, client credentials, another client, a session without the scope", async () => {
    const w = await world();
    const dock = await dockSignIn(w, w.acme.member);

    // Never from a code: a sign-in straight to the gateway's audience.
    const pending = await startAuthorize(w.agents, { scopes: DOCK_SCOPES, orgHint: "acme" });
    let step = await follow(w.acme.owner.browser, `${pending.url}&resource=${encodeURIComponent(`${MCP_ORIGIN}/acme`)}`);
    if (new URL(step.url).pathname.startsWith("/select-org")) {
      step = await follow(w.acme.owner.browser, location(await w.acme.owner.browser.post("/select-org", { organizationId: w.acme.id, oauth_query: queryOf(step.url) })));
    }
    const code = new URL(step.url).searchParams.get("code")!;
    const byCode = await tokenRequest(w.env, w.agents, form({ grant_type: "authorization_code", code, code_verifier: pending.verifier, redirect_uri: CALLBACK }, MCP_AUDIENCE));
    expect(byCode.json.error).toBe("invalid_target");

    // Alone only: beside the agents audience, the bus, or an app.
    for (const other of [AGENTS_AUDIENCE, EVENTS_AUDIENCE, appAudience("operate")]) {
      const mixed = await gatewayRefresh(w, dock.refresh, {}, w.agents, MCP_AUDIENCE, other);
      expect(mixed.status).toBe(400);
      expect(mixed.json.error).toBe("invalid_target");
    }
    // context:read alone: no write, no org scope, no sign-in scope, nothing beside it.
    for (const scope of ["context:write", `${AGENTS_GATEWAY_SCOPE} context:write`, `${AGENTS_GATEWAY_SCOPE} org:read`, "openid", "org:read"]) {
      expect((await gatewayRefresh(w, dock.refresh, { scope })).json.error).toBe("invalid_scope");
    }
    // No person, no token: the agent layer's machine credentials do not reach it.
    const machine = await tokenRequest(w.env, w.agents, form({ grant_type: "client_credentials", org: "acme" }, MCP_AUDIENCE));
    expect(machine.json.error).toBe("invalid_target");
    // Nor does a token exchange: the agent layer is not the gateway.
    const traded = await tokenRequest(w.env, w.agents, new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT, subject_token: dock.access, subject_token_type: ACCESS_TOKEN_TYPE, resource: MCP_AUDIENCE }));
    expect(traded.status).toBe(400);

    // Another first-party client with the same scopes, refreshing its own sign-in, is not linked to the audience.
    const other = await dockSignIn(w, w.acme.owner, w.intruder, DOCK_SCOPES, null);
    expect(other.refresh).toBeTruthy();
    const intruded = await gatewayRefresh(w, other.refresh, {}, w.intruder);
    expect(intruded.status).toBe(400);
    expect(intruded.json.error).toBe("invalid_target");
    // Nor may it present the dock's refresh token.
    expect((await gatewayRefresh(w, dock.refresh, {}, w.intruder)).status).toBe(400);

    // A dock session that never consented to the scope cannot grow into it.
    const narrow = await dockSignIn(w, w.acme.owner, w.agents, ["openid", "offline_access", "org:read"]);
    expect((await gatewayRefresh(w, narrow.refresh)).json.error).toBe("invalid_scope");

    // After all that, the dock's own refresh token still works: nothing above spent it.
    expect((await gatewayRefresh(w, dock.refresh)).status).toBe(200);
  });

  it("binds installations, boundaries and both specialist expirations to the same statement", async () => {
    const w = await world();
    const dock = await dockSignIn(w, w.acme.member);
    const token = (await gatewayRefresh(w, dock.refresh)).json.access_token as string;
    const payload = decodeJwt(token);
    const id = payload.sid as string;
    const { sqlite, auth } = w.env;
    const { resolveAuthority } = await import("../src/mcp.js");
    const queries = vi.spyOn(sqlite, "prepare");
    try {
      const { subject, products } = await resolveAuthority(auth.security.db, payload, auth.accessKeyCheck, ["operate"]);
      expect(subject).toMatchObject({ kind: "person", specialist: true, userId: w.acme.member.id });
      expect(products?.map(p => p.id)).toEqual(["operate"]);
      expect(queries).toHaveBeenCalledTimes(1);
      const statement = queries.mock.calls[0]![0];
      expect(statement).toContain("mcpBoundary");
      expect(statement).toContain("oauthRefreshToken");
      expect(statement).toContain("appInstallation");
      expect(statement).not.toMatch(/clientSecret|[sf]\."?token|rotationReplay/);
    } finally { queries.mockRestore(); }

    const now = Math.floor(Date.now() / 1000);
    const instant = (seconds: number) => new Date(1000 * (now + seconds) + 987).toISOString();
    const session = sqlite.prepare('update session set "expiresAt" = ? where id = ?');
    const refresh = sqlite.prepare('update "oauthRefreshToken" set "expiresAt" = ? where "sessionId" = ?');
    for (const [sessionSeconds, refreshSeconds] of [[60, 120], [120, 60]] as const) {
      expect(session.run(instant(sessionSeconds), id).changes).toBe(1);
      expect(refresh.run(instant(refreshSeconds), id).changes).toBeGreaterThanOrEqual(1);
      const result = await exchange(w, token);
      expect(result.status).toBe(200);
      expect(decodeJwt(result.json.access_token as string).exp).toBe(now + 60);
    }
    refresh.run(instant(-3), id);
    expect((await exchange(w, token)).json.error).toBe("invalid_grant");
    refresh.run(instant(100), id);
    session.run(instant(-3), id);
    expect(await catalog(w.env, token)).toBe(401);
    session.run(instant(100), id);
    for (const value of [JSON.stringify([EVENTS_AUDIENCE]), JSON.stringify({ resource: MCP_AUDIENCE }), "broken"]) {
      sqlite.prepare('update "oauthRefreshToken" set resources = ? where "sessionId" = ?').run(value, id);
      expect((await exchange(w, token)).json.error).toBe("invalid_grant");
    }
  });

  it("refuses a gateway token whose dock session has been revoked, at once", async () => {
    const w = await world();
    const dock = await dockSignIn(w, w.acme.member);
    const res = await gatewayRefresh(w, dock.refresh);
    const token = res.json.access_token as string;
    expect((await exchange(w, token)).status).toBe(200);

    // The agent layer revokes the dock session's refresh token (sign-out at the dock, RFC 7009).
    const revoked = await w.env.app.request(`${ISSUER}/oauth2/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${btoa(`${w.agents.clientId}:${w.agents.clientSecret}`)}` },
      body: new URLSearchParams({ token: dock.refresh, token_type_hint: "refresh_token" }).toString(),
    });
    expect(revoked.status).toBe(200);
    expect((await exchange(w, token)).json.error).toBe("invalid_grant");
    expect(await catalog(w.env, token)).toBe(401);
    expect((await gatewayRefresh(w, dock.refresh)).status).toBe(400);
  });

  it("ends when the person leaves the org, and when they erase their account", async () => {
    const w = await world();
    const dock = await dockSignIn(w, w.acme.member);
    const res = await gatewayRefresh(w, dock.refresh);
    await w.env.auth.api.removeMember({ headers: w.acme.owner.headers, body: { memberIdOrEmail: w.acme.member.email, organizationId: w.acme.id } });
    expect((await exchange(w, res.json.access_token as string)).json.error).toBe("invalid_grant");
    expect((await gatewayRefresh(w, dock.refresh)).status).toBe(400);

    const ownerDock = await dockSignIn(w, w.acme.owner);
    const owner = await gatewayRefresh(w, ownerDock.refresh);
    expect((await exchange(w, owner.json.access_token as string)).status).toBe(200);
    // A second owner, so the first may erase their account.
    await w.env.auth.api.addMember({ body: { userId: w.acme.member.id, organizationId: w.acme.id, role: "owner" } });
    await w.env.auth.api.eraseAccount({ body: { userId: w.acme.owner.id } });
    expect((await exchange(w, owner.json.access_token as string)).json.error).toBe("invalid_grant");
    expect((await gatewayRefresh(w, ownerDock.refresh)).status).toBe(400);
  });

  it("ends when the signing key it was issued under is retired, as the session does", async () => {
    const held: (() => Promise<void>)[] = [];
    const w = await world({ later: (work) => held.push(work) });
    const dock = await dockSignIn(w, w.acme.member);
    const before = await gatewayRefresh(w, dock.refresh);
    expect(before.status).toBe(200);
    const oldKid = (JSON.parse(atob((before.json.access_token as string).split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"))) as { kid: string }).kid;

    const operator = await operatorBrowser(w.env);
    expect((await operator.post("/operator/keys", {})).status).toBe(303);
    expect((await operator.post("/operator/keys/retire", { kid: oldKid, reason: "test" })).status).toBe(303);
    for (const work of held.splice(0)) await work();

    expect((await exchange(w, before.json.access_token as string)).json.error).toBe("invalid_grant");
    expect((await gatewayRefresh(w, dock.refresh)).status).toBe(400);
  });
});
