import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from "jose";
import { AGENTS_AUDIENCE, AGENTS_TOKEN_TTL_SECONDS, POLICY_AUDIENCE, SPECIALISTS_AUDIENCE, SPECIALISTS_SCOPE } from "@admetos/contracts";
import type { RegisteredApp } from "../src/clients.js";
import { Browser, ISSUER, consent, manifest, register, setup, signUpThroughPages, startAuthorize, tokenRequest, type Env } from "./helpers.js";

const AGENT_LAYER_SCOPES = ["openid", "profile", "offline_access", "org:read", "events:subscribe"];

async function world() {
  const env = await setup();
  const agents = await register(env, manifest({ id: "agents", firstParty: true, scopes: AGENT_LAYER_SCOPES }));
  const intruder = await register(env, manifest({ id: "intruder", firstParty: true, scopes: AGENT_LAYER_SCOPES }));
  const keys = createLocalJWKSet((await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);
  return { env, agents, intruder, keys };
}

/** A person signs in to `app` through the real pages, asking for the agents audience at authorize, as the dock will. */
async function signIn(env: Env, app: RegisteredApp, resource?: string) {
  const browser = new Browser(env);
  const pending = await startAuthorize(app, { scopes: AGENT_LAYER_SCOPES.filter((s) => s !== "events:subscribe") });
  if (resource) pending.url = `${pending.url}&resource=${encodeURIComponent(resource)}`;
  const step = await signUpThroughPages(env, browser, pending, { email: "ada@example.com", org: "acme" });
  const redirect = step.url.includes("/consent") ? await consent(browser, step.url) : step.url;
  const code = new URL(redirect).searchParams.get("code");
  return { code, verifier: pending.verifier, redirect };
}

function withResource(body: Record<string, string>, ...resources: string[]): URLSearchParams {
  const params = new URLSearchParams(body);
  for (const r of resources) params.append("resource", r);
  return params;
}

describe("the agent layer's service token at Govern (ADR 0027, A1 and A2)", () => {
  it("is client credentials for the agent layer alone: the specialists audience, one scope, no org, 5 minutes", async () => {
    const w = await world();
    const res = await tokenRequest(w.env, w.agents, withResource({ grant_type: "client_credentials" }, SPECIALISTS_AUDIENCE));
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const { payload } = await jwtVerify(res.json.access_token as string, w.keys, { issuer: ISSUER, audience: SPECIALISTS_AUDIENCE });
    expect(payload.aud).toBe(SPECIALISTS_AUDIENCE);
    expect(payload.scope).toBe(SPECIALISTS_SCOPE);
    expect(payload.app).toBe("agents");
    expect(payload.org).toBeUndefined();
    expect(payload.agent).toBeUndefined();
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBeLessThanOrEqual(300);

    // An org named in the request is dropped: the token speaks for the agent layer, not an installation.
    const named = await tokenRequest(w.env, w.agents, withResource({ grant_type: "client_credentials", org: "acme" }, SPECIALISTS_AUDIENCE));
    expect(decodeJwt(named.json.access_token as string).org).toBeUndefined();
  });

  it("refuses a wider scope, a second audience, and every other client", async () => {
    const w = await world();
    const wider = await tokenRequest(w.env, w.agents, withResource({ grant_type: "client_credentials", scope: `${SPECIALISTS_SCOPE} org:read` }, SPECIALISTS_AUDIENCE));
    expect(wider.json.error).toBe("invalid_scope");
    const mixed = await tokenRequest(w.env, w.agents, withResource({ grant_type: "client_credentials" }, SPECIALISTS_AUDIENCE, POLICY_AUDIENCE));
    expect(mixed.json.error).toBe("invalid_target");
    const other = await tokenRequest(w.env, w.intruder, withResource({ grant_type: "client_credentials" }, SPECIALISTS_AUDIENCE));
    expect(other.status).toBe(400);
    expect(other.json.error).toBe("invalid_target");
    // The agent layer cannot reach the gateway's decision point either.
    const policy = await tokenRequest(w.env, w.agents, withResource({ grant_type: "client_credentials" }, POLICY_AUDIENCE));
    expect(policy.json.error).toBe("invalid_target");
  });

  it("is refused to a third-party manifest that calls itself agents", async () => {
    const env = await setup();
    await expect(register(env, manifest({ id: "agents", firstParty: false, scopes: AGENT_LAYER_SCOPES }))).rejects.toThrow(/reserved/);
  });
});

describe("a person's token at the agent layer (ADR 0027, A3)", () => {
  it("is an ordinary person token for the agents audience: one org, org:read only, at most 5 minutes", async () => {
    const w = await world();
    const { code, verifier } = await signIn(w.env, w.agents, AGENTS_AUDIENCE);
    expect(code).toBeTruthy();
    const res = await tokenRequest(
      w.env,
      w.agents,
      withResource({ grant_type: "authorization_code", code: code!, code_verifier: verifier, redirect_uri: "https://agents.example.com/callback" }, AGENTS_AUDIENCE),
    );
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const { payload, protectedHeader } = await jwtVerify(res.json.access_token as string, w.keys, { issuer: ISSUER, audience: AGENTS_AUDIENCE, typ: "at+jwt" });
    // Like every person token: the one audience asked for, plus the userinfo URL when `openid` was granted.
    expect([payload.aud].flat().filter((a) => a !== `${ISSUER}/oauth2/userinfo`)).toEqual([AGENTS_AUDIENCE]);
    expect(protectedHeader.alg).toBe("ES256");
    expect(String(payload.sub)).toMatch(/^usr_/);
    expect(payload.scope).toBe("org:read");
    expect(payload.app).toBe("agents");
    expect(payload.org).toMatchObject({ slug: "acme", role: "owner" });
    expect(payload.agent).toBeUndefined();
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBeLessThanOrEqual(AGENTS_TOKEN_TTL_SECONDS);

    // A refresh keeps the audience, the person and the org, and the lifetime.
    const refreshed = await tokenRequest(w.env, w.agents, withResource({ grant_type: "refresh_token", refresh_token: res.json.refresh_token as string }, AGENTS_AUDIENCE));
    expect(refreshed.status, JSON.stringify(refreshed.json)).toBe(200);
    const again = (await jwtVerify(refreshed.json.access_token as string, w.keys, { issuer: ISSUER, audience: AGENTS_AUDIENCE })).payload;
    expect(again).toMatchObject({ sub: payload.sub, org: payload.org });
    expect((again.exp ?? 0) - (again.iat ?? 0)).toBeLessThanOrEqual(AGENTS_TOKEN_TTL_SECONDS);
  });

  it("is never issued to another client, from client credentials, or beside another audience", async () => {
    const w = await world();
    // Another first-party app's sign-in cannot ask for it.
    const { code, verifier } = await signIn(w.env, w.intruder);
    const intruded = await tokenRequest(
      w.env,
      w.intruder,
      withResource({ grant_type: "authorization_code", code: code!, code_verifier: verifier, redirect_uri: "https://intruder.example.com/callback" }, AGENTS_AUDIENCE),
    );
    expect(intruded.status).toBe(400);
    expect(intruded.json.error).toBe("invalid_target");

    // No person, no token: the agent layer's own machine credentials do not reach the audience.
    const machine = await tokenRequest(w.env, w.agents, withResource({ grant_type: "client_credentials", org: "acme" }, AGENTS_AUDIENCE));
    expect(machine.json.error).toBe("invalid_target");

    // Alone only.
    const mixed = await tokenRequest(w.env, w.agents, withResource({ grant_type: "client_credentials" }, AGENTS_AUDIENCE, SPECIALISTS_AUDIENCE));
    expect(mixed.json.error).toBe("invalid_target");
  });
});
