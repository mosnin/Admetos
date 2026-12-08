import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from "jose";
import type { RegisteredApp } from "../src/clients.js";
import { KEY_RETENTION_SECONDS } from "../src/keys.js";
import { runRetention } from "../src/retention.js";
import {
  Browser,
  ISSUER,
  appAudience,
  consent,
  exchange,
  manifest,
  operatorBrowser,
  person,
  register,
  setup,
  signUpThroughPages,
  startAuthorize,
  verifier,
  type Env,
} from "./helpers.js";

/** Sign someone in to `app` through the real pages; the code exchange's tokens. */
async function signIn(env: Env, app: RegisteredApp, email: string) {
  const browser = new Browser(env);
  const pending = await startAuthorize(app, { scopes: ["openid", "profile", "email"] });
  const step = await signUpThroughPages(env, browser, pending, { email, org: email.split("@")[0]! });
  const code = new URL(await consent(browser, step.url)).searchParams.get("code")!;
  const tokens = await exchange(env, app, code, pending.verifier);
  expect(tokens.status).toBe(200);
  return tokens.json as { access_token: string; id_token: string };
}

async function published(env: Env): Promise<JSONWebKeySet> {
  return (await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet;
}

const kids = async (env: Env) => (await published(env)).keys.map((k) => k.kid);
const kidOf = (token: string) => decodeProtectedHeader(token).kid;
const rotations = (env: Env) =>
  env.sqlite.prepare(`select "actorType", "actorId", "target", "detail" from "auditLog" where "action" = 'signing_key.rotated' order by "seq"`).all() as {
    actorType: string;
    actorId: string;
    target: string;
    detail: string;
  }[];

async function rotate(env: Env, operator: Browser): Promise<string> {
  const res = await operator.post("/operator/keys", {});
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("Rotated.");
  return rotations(env).at(-1)!.target;
}

describe("rotating the signing key (/operator/keys)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("makes a new key current, keeps verifying tokens the old one signed, and audits both kids", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const before = await signIn(env, app, "ada@example.com");
    const oldKid = kidOf(before.access_token);
    expect(kidOf(before.id_token)).toBe(oldKid);

    const operator = await operatorBrowser(env);
    const listed = await (await operator.fetch("/operator/keys")).text();
    expect(listed).toContain(oldKid);
    expect(listed).toContain("current");

    const newKid = await rotate(env, operator);
    expect(newKid).not.toBe(oldKid);
    expect(await kids(env)).toEqual(expect.arrayContaining([oldKid, newKid]));

    // A token signed before the rotation still verifies after it.
    const claims = await (await verifier(env, appAudience("notes"))).verifyAccessToken(before.access_token);
    expect(claims.sub).toBe(decodeJwt(before.access_token).sub);
    await jwtVerify(before.id_token, createLocalJWKSet(await published(env)), { issuer: ISSUER, audience: app.clientId });

    // Everything signed from now on carries the new kid.
    const after = await signIn(env, app, "grace@example.com");
    expect(kidOf(after.access_token)).toBe(newKid);
    expect(kidOf(after.id_token)).toBe(newKid);
    await (await verifier(env, appAudience("notes"))).verifyAccessToken(after.access_token);

    const [row] = rotations(env);
    expect(rotations(env)).toHaveLength(1);
    expect(row).toMatchObject({ actorType: "operator", actorId: env.config.OPERATOR_USER_IDS, target: newKid });
    expect(JSON.parse(row!.detail)).toEqual({ previousKid: oldKid, newKid });
  });

  it("retires the old key once every token it signed has expired, and the cron deletes it", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const before = await signIn(env, app, "ada@example.com");
    const oldKid = kidOf(before.id_token);
    const rotatedAt = Date.now();
    const newKid = await rotate(env, await operatorBrowser(env));
    const signedAt = new Date(decodeJwt(before.id_token).iat! * 1000);
    // The longest-lived token it signed (an ID token) is still inside its lifetime when the key is still published.
    expect(decodeJwt(before.id_token).exp! - decodeJwt(before.id_token).iat!).toBeLessThan(KEY_RETENTION_SECONDS);

    vi.useFakeTimers({ toFake: ["Date"], now: rotatedAt + (KEY_RETENTION_SECONDS - 60) * 1000 });
    expect(await kids(env)).toEqual(expect.arrayContaining([oldKid, newKid]));
    expect((await runRetention((await env.auth.$context).adapter, env.auth.security)).signingKeys).toBe(0);

    vi.setSystemTime(rotatedAt + (KEY_RETENTION_SECONDS + 60) * 1000);
    expect(await kids(env)).toEqual([newKid]);
    // Retired: the key is gone, so even judged at the moment it was signed the token no longer verifies.
    await expect(
      jwtVerify(before.id_token, createLocalJWKSet(await published(env)), { issuer: ISSUER, audience: app.clientId, currentDate: signedAt }),
    ).rejects.toMatchObject({ code: "ERR_JWKS_NO_MATCHING_KEY" });
    await expect((await verifier(env, appAudience("notes"))).verifyAccessToken(before.access_token)).rejects.toThrow();

    expect((await runRetention((await env.auth.$context).adapter, env.auth.security)).signingKeys).toBe(1);
    expect(env.sqlite.prepare(`select "id" from "jwks"`).all()).toEqual([{ id: newKid }]);
  });

  it("is hidden from everyone but operators, refuses another origin, and changes nothing when refused", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const before = await signIn(env, app, "ada@example.com");
    const someone = await person(env, "someone@example.com");
    expect((await someone.browser.fetch("/operator/keys")).status).toBe(404);
    expect((await someone.browser.post("/operator/keys", {})).status).toBe(404);

    const operator = await operatorBrowser(env);
    const crossSite = await operator.fetch("/operator/keys", { method: "POST", headers: { origin: "https://evil.example.net" } });
    expect(crossSite.status).toBe(403);

    expect(await kids(env)).toEqual([kidOf(before.access_token)]);
    expect(rotations(env)).toHaveLength(0);
  });
});
