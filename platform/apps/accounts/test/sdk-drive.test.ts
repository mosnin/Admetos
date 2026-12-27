import { describe, expect, it } from "vitest";
import { DRIVE_APP_SCOPE, DRIVE_AUDIENCE } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { install, removeInstallation } from "../src/installations.js";
import {
  Browser,
  ISSUER,
  consent,
  exchange,
  manifest,
  org,
  register,
  setup,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  verifier,
} from "./helpers.js";

async function product() {
  const env = await setup();
  const acme = await org(env, "acme");
  const scopes = ["openid", "context:read", "drive:read", DRIVE_APP_SCOPE, "events:publish"];
  const app = await register(env, manifest({ scopes }));
  const db = (await env.auth.$context).adapter;
  const grant = { orgId: acme.id, appId: app.appId, by: acme.owner.id };
  await install(db, { ...grant, declared: scopes });
  const resource = DRIVE_AUDIENCE;
  const fields = { grant_type: "client_credentials", org: acme.id, resource };
  const request = (patch: Record<string, string>) => tokenRequest(env, app, new URLSearchParams({ ...fields, ...patch }));
  const token = (signal?: AbortSignal) =>
    appToken({
      issuer: ISSUER,
      clientId: app.clientId,
      clientSecret: app.clientSecret!,
      org: acme.id,
      scopes: [DRIVE_APP_SCOPE],
      resource,
      signal,
      fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
    });
  return { env, db, acme, scopes, app, grant, request, token };
}

describe("installed product file space (ADR 0053)", () => {
  it("issues the app's one Drive scope for the registered backend and installing workspace", async () => {
    const { env, app, acme, request, token } = await product();
    const exact = await request({ scope: DRIVE_APP_SCOPE });
    expect(exact.status, String(exact.json.error ?? "")).toBe(200);
    expect(exact.json.refresh_token).toBeUndefined();
    expect(exact.json.id_token).toBeUndefined();
    const access = await token();
    const claims = await (await verifier(env, DRIVE_AUDIENCE)).verifyAccessToken(access.access_token);
    expect(claims).toMatchObject({
      app: app.appId,
      client_id: app.clientId,
      sub: app.clientId,
      scope: DRIVE_APP_SCOPE,
      org: { id: acme.id, role: "app" },
      aud: DRIVE_AUDIENCE,
    });
    expect(claims.sid).toBeUndefined();
    expect((await request({})).json.scope).toBe(DRIVE_APP_SCOPE);
    await expect((await verifier(env, app.audience)).verifyAccessToken(access.access_token)).rejects.toThrow();
  });

  it("keeps sign-in and the user's refresh at the product, with no cross-product Drive grant", async () => {
    const env = await setup();
    const scopes = ["openid", "offline_access", "drive:read", "drive:write", DRIVE_APP_SCOPE];
    const app = await register(env, manifest({ scopes }));
    expect(app.driveAudience).toBe(DRIVE_AUDIENCE);
    const browser = new Browser(env);
    const pending = await startAuthorize(app, { scopes });
    const other = new URL(pending.url);
    other.searchParams.set("resource", DRIVE_AUDIENCE);
    expect(await (await browser.fetch(other.href)).json()).toMatchObject({ error: "invalid_target" });
    const device = await env.app.request(ISSUER + "/device/code", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: app.clientId, resource: DRIVE_AUDIENCE, scope: "drive:read" }).toString(),
    });
    expect(await device.json()).toMatchObject({ error: "invalid_target" });
    const step = await signUpThroughPages(env, browser, pending, { email: "ada@example.com", org: "reports" });
    const code = new URL(await consent(browser, step.url)).searchParams.get("code")!;
    const tokens = await exchange(env, app, code, pending.verifier);
    expect(tokens.status).toBe(200);
    const grant = { grant_type: "refresh_token", refresh_token: String(tokens.json.refresh_token) };
    const rejected = await tokenRequest(env, app, new URLSearchParams({ ...grant, resource: DRIVE_AUDIENCE }));
    expect(rejected.json.error).toBe("invalid_target");
    const refreshed = await tokenRequest(env, app, new URLSearchParams(grant));
    expect(refreshed.status).toBe(200);
    const person = await (await verifier(env, app.audience)).verifyAccessToken(String(refreshed.json.access_token));
    expect(person.org.role).not.toBe("app");
  });

  it.each([true, false])("preserves Drive's product grant with Drive registered first = %s", async (first) => {
    const env = await setup();
    const product = () => register(env, manifest({ scopes: ["openid", DRIVE_APP_SCOPE] }));
    if (!first) await product();
    const scopes = ["openid", "drive:read", "drive:write", DRIVE_APP_SCOPE];
    const drive = await register(env, manifest({ id: "drive", firstParty: true, scopes }));
    if (first) await product();
    expect(drive.driveAudience).toBeUndefined();
    expect(drive.audience).toBe(DRIVE_AUDIENCE);
    const browser = new Browser(env);
    const pending = await startAuthorize(drive, { scopes: ["openid", "drive:read"] });
    const step = await signUpThroughPages(env, browser, pending, { email: "drive@example.com", org: "drive-test" });
    const code = new URL(step.url).searchParams.get("code");
    expect(code).toBeTruthy();
    const signed = await exchange(env, drive, code!, pending.verifier);
    expect(signed.status).toBe(200);
    const person = await (await verifier(env, DRIVE_AUDIENCE)).verifyAccessToken(String(signed.json.access_token));
    expect(person.org.role).toBe("owner");
    expect(person.scope.split(" ")).toContain("drive:read");
  });

  it("keeps the machine scope separate from files owned by people and agents", async () => {
    const { env, acme, app, request } = await product();
    for (const scope of ["drive:read", "drive:write", "drive:app drive:read", "events:publish"]) {
      expect((await request({ scope })).json.error).toBe("invalid_scope");
    }
    const together = new URLSearchParams({ grant_type: "client_credentials", org: acme.id, resource: DRIVE_AUDIENCE });
    together.append("resource", app.audience);
    expect((await tokenRequest(env, app, together)).json.error).toBe("invalid_target");
  });

  it("requires a current declaration, grant and installation even after a successful use", async () => {
    const { env, db, scopes, grant, request } = await product();
    const ask = () => request({ scope: DRIVE_APP_SCOPE });
    expect((await ask()).status).toBe(200);
    const without = scopes.filter((s) => s !== DRIVE_APP_SCOPE);
    await install(db, { ...grant, declared: without });
    expect((await ask()).status).toBeGreaterThanOrEqual(400);
    await install(db, { ...grant, declared: scopes });
    expect((await ask()).status).toBe(200);
    await register(env, manifest({ scopes: without }));
    expect((await ask()).status).toBeGreaterThanOrEqual(400);
    await register(env, manifest({ scopes }));
    expect((await ask()).status).toBe(200);
    await removeInstallation(db, grant);
    expect((await ask()).status).toBeGreaterThanOrEqual(400);
  });
});
