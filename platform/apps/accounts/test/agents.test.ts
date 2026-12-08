import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, type JSONWebKeySet } from "jose";
import { AGENT_TOKEN_GRANT, AGENT_TOKEN_TTL_SECONDS, EVENTS_AUDIENCE } from "@admetos/contracts";
import { admetosVerifier, mintAgentToken, TokenRequestError, verifyAgentToken } from "@admetos/sdk";
import { setAgentStatus } from "../src/agents.js";
import { installFirstPartyApp, type RegisteredApp } from "../src/clients.js";
import { ISSUER, appAudience, manifest, org, register, setup, tokenRequest, type Env } from "./helpers.js";

const GOVERN_SCOPES = ["openid", "profile", "email", "offline_access", "org:read", "events:publish", "agents:read", "agents:act"];
const OPERATE_SCOPES = ["openid", "profile", "email", "org:read", "context:read", "context:write", "events:publish"];
const AGENT = { id: "agt_live_abc12345", name: "Ledger bot" };

async function world() {
  const env = await setup();
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: GOVERN_SCOPES }));
  const operate = await register(env, manifest({ id: "operate", firstParty: true, scopes: OPERATE_SCOPES, agentScopes: ["org:read", "context:read", "context:write"] }));
  const stored = await register(env, manifest({ id: "stored", firstParty: true, scopes: OPERATE_SCOPES }));
  const acme = await org(env, "acme");
  const seed = (appId: string, slug = "acme") => installFirstPartyApp(env.auth, env.config, { org: slug, appId }, { headers: env.operator });
  await seed("govern");
  await seed("operate");
  await seed("stored");
  return { env, govern, operate, stored, acme, seed };
}

function agentGrant(env: Env, client: RegisteredApp, fields: Record<string, string>) {
  return tokenRequest(env, client, new URLSearchParams({ grant_type: AGENT_TOKEN_GRANT, org: "acme", agent_id: AGENT.id, agent_name: AGENT.name, resource: appAudience("operate"), ...fields }));
}

async function jwks(env: Env) {
  return createLocalJWKSet((await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);
}

function principals(env: Env) {
  return env.sqlite.prepare(`select "agentId", "organizationId", "name", "status", "appId" from "agentPrincipal"`).all();
}

describe("agent tokens", () => {
  it("mints an agent token Govern asks for, which the app verifies offline against the one JWKS", async () => {
    const { env, govern, acme } = await world();
    const tokens = await mintAgentToken({
      issuer: ISSUER,
      clientId: govern.clientId,
      clientSecret: govern.clientSecret!,
      org: "acme",
      agent: AGENT,
      appId: "operate",
      fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
    });
    expect(tokens.expires_in).toBe(AGENT_TOKEN_TTL_SECONDS);
    expect(decodeProtectedHeader(tokens.access_token)).toMatchObject({ typ: "at+jwt", alg: "ES256" });

    const claims = await verifyAgentToken(tokens.access_token, { issuer: ISSUER, audience: appAudience("operate"), jwks: await jwks(env), needs: ["context:read"] });
    expect(claims).toMatchObject({
      sub: `agent:${AGENT.id}`,
      aud: appAudience("operate"),
      client_id: govern.clientId,
      app: "govern",
      org: { id: acme.id, slug: "acme", role: "agent" },
      agent: AGENT,
    });
    // The app's agent scopes ∩ what its installation granted: org:read context:read context:write.
    expect(claims.scope.split(" ").sort()).toEqual(["context:read", "context:write", "org:read"]);
    expect(claims.exp - claims.iat).toBe(AGENT_TOKEN_TTL_SECONDS);
    expect(decodeJwt(tokens.access_token).sid).toBeUndefined();

    // Not at another app, and not where a person or app is expected.
    await expect(verifyAgentToken(tokens.access_token, { issuer: ISSUER, audience: appAudience("stored"), jwks: await jwks(env) })).rejects.toThrow();
    const people = admetosVerifier({ issuer: ISSUER, audience: appAudience("operate"), jwks: await jwks(env) });
    await expect(people.verifyAccessToken(tokens.access_token)).rejects.toThrow(/agent token/);

    expect(principals(env)).toEqual([{ agentId: AGENT.id, organizationId: acme.id, name: AGENT.name, status: "active", appId: "govern" }]);
  });

  it("narrows scopes on request, and refuses scopes the app does not grant agents", async () => {
    const { env, govern } = await world();
    const narrow = await agentGrant(env, govern, { scope: "context:read" });
    expect(narrow.status).toBe(200);
    expect(narrow.json.scope).toBe("context:read");
    const wider = await agentGrant(env, govern, { scope: "events:publish wallet:charge" });
    expect(wider.status).toBe(400);
    expect(wider.json.error).toBe("invalid_scope");
  });

  it("refuses any client but Govern's, and Govern's with a wrong secret", async () => {
    const { env, govern, operate } = await world();
    const other = await agentGrant(env, operate, {});
    expect(other.status).toBeGreaterThanOrEqual(400);
    expect(other.json.error).toBe("unauthorized_client");
    const wrong = await agentGrant(env, { ...govern, clientSecret: "not-the-secret" }, {});
    expect(wrong.json.error).toBe("invalid_client");
    expect(principals(env)).toEqual([]);
  });

  it("refuses an org where Govern is not installed, or is installed without agents:act", async () => {
    const { env, govern, seed } = await world();
    await org(env, "globex");
    await seed("operate", "globex");
    const res = await agentGrant(env, govern, { org: "globex" });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_grant");
    expect((await agentGrant(env, govern, { org: "nowhere" })).json.error).toBe("invalid_grant");

    env.sqlite.prepare(`update "appInstallation" set "scopes" = '["org:read"]' where "appId" = 'govern'`).run();
    expect((await agentGrant(env, govern, {})).json.error).toBe("invalid_grant");
  });

  it("refuses an audience that is not installed, declares no agent scopes, or is not one app", async () => {
    const { env, govern } = await world();
    await register(env, manifest({ id: "notes", scopes: OPERATE_SCOPES, agentScopes: ["context:read"] }));
    for (const resource of [appAudience("notes"), appAudience("stored"), appAudience("missing"), EVENTS_AUDIENCE]) {
      const res = await agentGrant(env, govern, { resource });
      expect(res.json.error, resource).toBe("invalid_target");
    }
    const none = await tokenRequest(env, govern, new URLSearchParams({ grant_type: AGENT_TOKEN_GRANT, org: "acme", agent_id: AGENT.id, agent_name: AGENT.name }));
    expect(none.json.error).toBe("invalid_target");
  });

  it("binds an agent id to its first org, refuses a revoked one, and keeps its name current", async () => {
    const { env, govern, seed } = await world();
    expect((await agentGrant(env, govern, {})).status).toBe(200);
    await org(env, "globex");
    await seed("govern", "globex");
    await seed("operate", "globex");
    const moved = await agentGrant(env, govern, { org: "globex" });
    expect(moved.json.error).toBe("invalid_grant");

    const renamed = await agentGrant(env, govern, { agent_name: "Ledger bot 2" });
    expect(renamed.status).toBe(200);
    expect(decodeJwt(renamed.json.access_token as string).agent).toEqual({ id: AGENT.id, name: "Ledger bot 2" });

    await setAgentStatus((await env.auth.$context).adapter, AGENT.id, "revoked");
    expect((await agentGrant(env, govern, {})).json.error).toBe("invalid_grant");
  });

  it("lists an org's agents on its console page, to every member, and nowhere else", async () => {
    const { env, govern, acme } = await world();
    const page = async (who: typeof acme.owner) => (await (await who.browser.fetch("/orgs/acme")).text());
    expect(await page(acme.owner)).not.toContain('id="agents-h"');

    expect((await agentGrant(env, govern, {})).status).toBe(200);
    expect(await page(acme.member)).toContain(`id="agents-h">Agents</h2><div class="ui-card rounded-surface"><ul class="ui-rows" role="list"><li class="ui-row"><span class="ui-row-main"><span class="ui-row-title">${AGENT.name}</span></span></li></ul>`);

    await setAgentStatus((await env.auth.$context).adapter, AGENT.id, "revoked");
    expect(await page(acme.owner)).toContain(`<span class="ui-row-title">${AGENT.name}</span></span><span class="ui-row-val"><span class="ui-state" data-tone="bad">Revoked</span></span>`);

    const other = await org(env, "globex");
    expect(await (await other.owner.browser.fetch("/orgs/globex")).text()).not.toContain(AGENT.name);
  });

  it("refuses a malformed agent id or a missing name", async () => {
    const { env, govern } = await world();
    expect((await agentGrant(env, govern, { agent_id: "usr_abc12345" })).json.error).toBe("invalid_request");
    expect((await agentGrant(env, govern, { agent_name: " " })).json.error).toBe("invalid_request");
  });

  it("raises refusals through the SDK", async () => {
    const { env, govern } = await world();
    const err = await mintAgentToken({
      issuer: ISSUER,
      clientId: govern.clientId,
      clientSecret: govern.clientSecret!,
      org: "acme",
      agent: AGENT,
      appId: "stored",
      fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TokenRequestError);
    expect((err as TokenRequestError).code).toBe("invalid_target");
  });
});
