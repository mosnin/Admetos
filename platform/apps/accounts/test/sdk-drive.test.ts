import { describe, expect, it } from "vitest";
import { DRIVE_APP_SCOPE, DRIVE_AUDIENCE } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { install, removeInstallation } from "../src/installations.js";
import { ISSUER, manifest, org, register, setup, tokenRequest, verifier } from "./helpers.js";

async function product() {
  const env = await setup();
  const acme = await org(env, "acme");
  const scopes = ["openid", "context:read", "drive:read", DRIVE_APP_SCOPE, "events:publish"];
  const app = await register(env, manifest({ scopes }));
  const db = (await env.auth.$context).adapter;
  const grant = { orgId: acme.id, appId: app.appId, by: acme.owner.id };
  await install(db, { ...grant, declared: scopes });
  const resource = DRIVE_AUDIENCE;
  const fields = { grant_type:"client_credentials", org:acme.id, resource };
  const request = (patch:Record<string,string>) => tokenRequest(env,app,new URLSearchParams({ ...fields,...patch }));
  const token = (signal?:AbortSignal) => appToken({
    issuer: ISSUER, clientId: app.clientId, clientSecret: app.clientSecret!, org: acme.id,
    scopes: [DRIVE_APP_SCOPE], resource, signal,
    fetch: (input,init) => Promise.resolve(env.app.request(input as string,init)),
  });
  return { env, db, acme, scopes, app, grant, request, token };
}

describe("installed product file space (ADR 0053)", () => {
  it("issues the app's one Drive scope for the registered backend and installing workspace", async () => {
    const { env, app, acme, request, token } = await product();
    const exact = await request({ scope:DRIVE_APP_SCOPE });
    expect(exact.status, String(exact.json.error ?? "")).toBe(200);
    expect(exact.json.refresh_token).toBeUndefined();
    expect(exact.json.id_token).toBeUndefined();
    const access = await token();
    const claims = await (await verifier(env, DRIVE_AUDIENCE)).verifyAccessToken(access.access_token);
    expect(claims).toMatchObject({
      app:app.appId, client_id:app.clientId, sub:app.clientId, scope:DRIVE_APP_SCOPE,
      org:{ id:acme.id, role:"app" }, aud:DRIVE_AUDIENCE,
    });
    expect(claims.sid).toBeUndefined();
    expect((await request({})).json.scope).toBe(DRIVE_APP_SCOPE);
    await expect((await verifier(env, app.audience)).verifyAccessToken(access.access_token)).rejects.toThrow();
  });

  it("requires a current declaration, grant and installation even after a successful use", async () => {
    const { env, db, scopes, grant, request } = await product();
    const ask = () => request({ scope:DRIVE_APP_SCOPE });
    expect((await ask()).status).toBe(200);
    const without = scopes.filter(s => s!==DRIVE_APP_SCOPE);
    await install(db, { ...grant, declared:without });
    expect((await ask()).status).toBeGreaterThanOrEqual(400);
    await install(db, { ...grant, declared:scopes });
    expect((await ask()).status).toBe(200);
    await register(env, manifest({ scopes:without }));
    expect((await ask()).status).toBeGreaterThanOrEqual(400);
    await register(env, manifest({ scopes }));
    expect((await ask()).status).toBe(200);
    await removeInstallation(db,grant);
    expect((await ask()).status).toBeGreaterThanOrEqual(400);
  });
});
