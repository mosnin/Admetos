import { expect, it } from "vitest";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { AppManifest } from "@admetos/contracts";
import { principalVerifier } from "@admetos/sdk/app";
import { signIn } from "@admetos/sdk/signin";
import { memoryStore } from "@admetos/sdk/storage";
import { Browser, ISSUER, consent, manifest, register, setup, signUpThroughPages } from "./helpers.js";

it("completes the SDK's confidential browser flow against Accounts once, even with concurrent callbacks", async () => {
  const env = await setup();
  const details = AppManifest.parse(manifest());
  const client = await register(env, details);
  const keys = await env.app.request(ISSUER + "/.well-known/jwks.json");
  const browser = new Browser(env);
  let exchanges = 0;
  const jwks = createLocalJWKSet(await keys.json() as JSONWebKeySet);
  const login = signIn({
    manifest: details, store: memoryStore(), scopes: details.auth.scopes,
    clientId: client.clientId, clientSecret: client.clientSecret!, redirectUri: details.auth.redirectUris[0]!,
    jwks,
    fetch: async (input, init) => {
      exchanges++;
      expect(input).toBe(ISSUER + "/oauth2/token");
      expect(init?.redirect).toBe("manual");
      return env.app.request(String(input), init);
    },
  });
  const start = await login.begin();
  expect(start.status).toBe(303);
  const url = start.headers.get("location")!;
  const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
  expect(cookie.startsWith("__Host-")).toBe(true);
  expect(start.headers.get("set-cookie")).toContain("Path=/; Secure; HttpOnly; SameSite=Lax");
  const signUp = await signUpThroughPages(env, browser, { url }, { email: "owner@example.com", org: "demo" });
  expect(new URL(signUp.url).pathname).toBe("/consent");
  const callback = await consent(browser, signUp.url);
  const request = () => new Request(callback, { headers: { cookie } });
  await expect(login.finish(new Request(callback))).rejects.toMatchObject({ code: "unauthenticated" });
  expect(exchanges).toBe(0);
  const pair = await Promise.allSettled([login.finish(request()), login.finish(request())]);
  expect(exchanges).toBe(1);
  expect(pair.filter((r) => r.status === "rejected")).toHaveLength(1);
  const success = pair.find((r) => r.status === "fulfilled")!;
  expect(success.value.identity.email).toBe("owner@example.com");
  expect(success.value.access.org).toMatchObject({ slug: "demo", role: "owner", membershipVersion: 1 });
  expect(success.value.credentials().refreshToken).toBeTruthy();
  const principal = await principalVerifier(details, { jwks }).verify(success.value.credentials().accessToken);
  expect(principal).toMatchObject({ kind: "person", id: success.value.identity.sub, role: "owner" });
  expect(JSON.stringify(success.value)).not.toContain(success.value.credentials().accessToken);
  expect(login.clearCookie).toContain("Max-Age=0");
  await expect(login.finish(request())).rejects.toMatchObject({ code: "unauthenticated" });
  expect(exchanges).toBe(1);
}, 15_000);
