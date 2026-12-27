import { expect, it } from "vitest";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import {
  Browser, ISSUER, consent, manifest, register, setup, signUpThroughPages,
} from "@admetos/accounts/test/helpers.js";
import { AppManifest } from "@admetos/contracts";
import { signIn, type SignInOptions } from "@admetos/sdk/signin";
import { memoryStore } from "@admetos/sdk/storage";

async function accounts() {
  const env = await setup();
  const product = AppManifest.parse(manifest({ scopes: ["openid", "profile"] }));
  const app = await register(env, product);
  const redirectUri = product.auth.redirectUris[0]!;
  const options: SignInOptions = {
    issuer: ISSUER, manifest: product, clientId: app.clientId, clientSecret: app.clientSecret!, redirectUri,
    store: memoryStore(), scopes: ["openid"],
    fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
    jwks: async (header, token) => {
      const response = await env.app.request(ISSUER + "/.well-known/jwks.json");
      return createLocalJWKSet(await response.json() as JSONWebKeySet)(header, token);
    },
  };
  const browser = new Browser(env);
  async function authorize(response: Response) {
    const url = response.headers.get("location")!;
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    const pending = await signUpThroughPages(env, browser, { url }, { email: "ada@example.com", org: "acme" });
    const callback = await consent(browser, pending.url);
    expect(callback.startsWith(redirectUri + "?")).toBe(true);
    return new Request(callback, { headers: { cookie } });
  }
  async function end() {
    const r = await browser.fetch("/sign-out", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: "{}",
    });
    expect(r.status).toBe(200);
    expect(env.deliveries).toHaveLength(1);
    const { uri, token } = env.deliveries[0]!;
    expect(uri).toBe(product.auth.backchannelLogoutUri);
    return token;
  }
  return { options, authorize, end, env };
}

it("matches the real web callback, workspace and subsequent Accounts end notice", async () => {
  const { options, authorize, end } = await accounts();
  const login = signIn(options);
  const callback = await authorize(await login.begin());
  const who = await login.finish(callback);
  expect(who.access.org.slug).toBe("acme");
  expect(who.access.sid).toBeTruthy();
  expect(who.identity.sid).toBe(who.access.sid);
  const notice = await login.verifyLogoutToken(await end());
  expect(notice.sid).toBe(who.access.sid);
  expect(notice.sub).toBe(who.access.sub);
}, 60_000);
