// Offline test only. Run via checks/accounts.sh against a pinned platform checkout.
import { it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, type JSONWebKeySet } from "jose";
import { AppManifest } from "@admetos/contracts";
import { mintAgentToken } from "@admetos/sdk";
import { principalVerifier } from "@admetos/sdk/app";
import { signIn } from "@admetos/sdk/signin";
import { memoryStore } from "@admetos/sdk/storage";
import { installFirstPartyApp } from "../src/clients.js";
import { Browser, ISSUER, consent, manifest, org, register, setup, signUpThroughPages } from "./helpers.js";

const scopes = ["openid", "profile", "email", "org:read", "context:read", "context:write", "events:publish"];
const agentScopes = ["org:read", "context:read", "context:write"];

async function check(app: ReturnType<typeof AppManifest.parse>, kind: "person" | "agent",
                     jwks: JSONWebKeySet, token: string) {
  const principal = await principalVerifier(app, { jwks: createLocalJWKSet(jwks) }).verify(token);
  expect(principal.kind).toBe(kind);
  const claims = decodeJwt(token);
  const header = decodeProtectedHeader(token);
  const orgClaim = claims.org as Record<string, unknown>;
  const shape = { kind, algorithm: header.alg, header: Object.keys(header).sort(),
    claims: Object.keys(claims).sort(), workspace: Object.keys(orgClaim).sort(),
    keys: jwks.keys.map(key => Object.keys(key).sort()),
    minutes: (Number(claims.exp) - Number(claims.iat)) / 60,
    audiences: Array.isArray(claims.aud) ? claims.aud.length : 1 };
  const input = JSON.stringify({ issuer: ISSUER, now: Math.floor(Date.now()/1000),
    app: app.id, offered: app.auth.scopes, agents: app.auth.agents?.scopes ?? [],
    jwks, token, actor: { id: principal.id, kind: principal.kind, role: principal.role,
        workspace: principal.org.id, scopes: principal.scopes, version: principal.membershipVersion ?? null,
        teams: principal.teams ?? [] } });
  const proof = spawnSync("/native-check", ["compare"], {
    input, encoding: "utf8", stdio: ["pipe","pipe","pipe"], maxBuffer: 8192, timeout: 60000
  });
  expect(proof.status).toBe(0);
  expect(proof.stdout).toBe(kind+" matched\n");
  expect(proof.stderr).toBe("");
  console.info("__ISSUER_MATCH__"+JSON.stringify(shape));
}

it("agrees on an Accounts user after a completed local browser flow", async () => {
  const env = await setup();
  const app = AppManifest.parse(manifest({ scopes }));
  const client = await register(env, app);
  const jwks = await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet;
  const browser = new Browser(env);
  const login = signIn({
    manifest: app, store: memoryStore(), scopes: app.auth.scopes,
    clientId: client.clientId, clientSecret: client.clientSecret!, redirectUri: app.auth.redirectUris[0]!,
    jwks: createLocalJWKSet(jwks), fetch: async (input, init) => {
      expect(input).toBe(ISSUER + "/oauth2/token");
      return env.app.request(String(input), init);
    },
  });
  const start = await login.begin();
  const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const url = start.headers.get("location")!;
  const user = await signUpThroughPages(env, browser, { url }, { email: "owner@example.com", org: "demo" });
  const callback = await consent(browser, user.url);
  const receipt = await login.finish(new Request(callback, { headers: { cookie } }));
  await check(app, "person", jwks, receipt.credentials().accessToken);
});

it("agrees on a direct agent minted for an installed application by Govern", async () => {
  const env = await setup();
  const govern = await register(env, manifest({ id: "govern", firstParty: true,
    scopes: ["openid", "profile", "email", "offline_access", "org:read", "events:publish", "agents:read", "agents:act"] }));
  const app = AppManifest.parse(manifest({ id: "operate", firstParty: true, scopes, agentScopes }));
  await register(env, app);
  await org(env, "acme");
  for (const appId of ["govern", app.id]) {
    await installFirstPartyApp(env.auth, env.config, { org: "acme", appId }, { headers: env.operator });
  }
  const tokens = await mintAgentToken({
    issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, org: "acme",
    agent: { id: "agt_live_abc12345", name: "Test agent" }, appId: app.id,
    fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
  });
  const jwks = await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet;
  await check(app, "agent", jwks, tokens.access_token);
});
