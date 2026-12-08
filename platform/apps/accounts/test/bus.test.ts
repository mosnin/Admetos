import { describe, expect, it } from "vitest";
import { decodeJwt } from "jose";
import { EVENTS_AUDIENCE } from "@admetos/contracts";
import { busToken, TokenRequestError } from "@admetos/sdk/auth";
import type { RegisteredApp } from "../src/clients.js";
import {
  Browser,
  ISSUER,
  appAudience,
  consent,
  exchange,
  manifest,
  register,
  setup,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  verifier,
  type Env,
} from "./helpers.js";

const BUS_SCOPES = ["openid", "profile", "email", "offline_access", "org:read", "context:read", "events:publish", "events:subscribe"];

/** Sign a user in to `app` through the real pages and return the code exchange's tokens. */
async function signIn(env: Env, app: RegisteredApp, scopes: string[], user = { email: "ada@example.com", org: "acme" }) {
  const browser = new Browser(env);
  const pending = await startAuthorize(app, { scopes });
  const step = await signUpThroughPages(env, browser, pending, user);
  const code = new URL(await consent(browser, step.url)).searchParams.get("code")!;
  const tokens = await exchange(env, app, code, pending.verifier);
  expect(tokens.status).toBe(200);
  return { browser, pending, tokens: tokens.json as { access_token: string; refresh_token: string; id_token: string } };
}

function refresh(env: Env, app: RegisteredApp, refreshToken: string, extra: Record<string, string> = {}) {
  return tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, ...extra }));
}

/** The SDK helper, talking to this provider in-process. */
function sdkBusToken(env: Env, app: RegisteredApp, refreshToken: string) {
  return busToken({
    issuer: ISSUER,
    clientId: app.clientId,
    ...(app.clientSecret !== undefined ? { clientSecret: app.clientSecret } : {}),
    refreshToken,
    fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
  });
}

describe("event bus audience", () => {
  it("exchanges a refresh token for a bus token the events verifier accepts, with the same org, user and session", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: BUS_SCOPES }));
    expect(app.eventsAudience).toBe(EVENTS_AUDIENCE);
    const { tokens } = await signIn(env, app, BUS_SCOPES);

    const appClaims = await (await verifier(env, appAudience("notes"))).verifyAccessToken(tokens.access_token);
    // The code exchange still yields the app's own audience only.
    await expect((await verifier(env, EVENTS_AUDIENCE)).verifyAccessToken(tokens.access_token)).rejects.toThrow();

    const bus = await sdkBusToken(env, app, tokens.refresh_token);
    const busClaims = await (await verifier(env, EVENTS_AUDIENCE)).verifyAccessToken(bus.access_token, ["events:publish", "events:subscribe"]);
    expect(decodeJwt(bus.access_token).aud).toBe(EVENTS_AUDIENCE);
    expect(busClaims.scope.split(" ").sort()).toEqual(["events:publish", "events:subscribe"]);
    expect(bus.scope.split(" ").sort()).toEqual(["events:publish", "events:subscribe"]);
    expect(busClaims).toMatchObject({ sub: appClaims.sub, sid: appClaims.sid, org: appClaims.org, client_id: app.clientId, app: "notes" });
    expect(bus.refresh_token).toBeTruthy();
    expect(bus).not.toHaveProperty("id_token");
  });

  it("keeps the app's and the bus's audiences apart", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: BUS_SCOPES }));
    const { tokens } = await signIn(env, app, BUS_SCOPES);
    const bus = await sdkBusToken(env, app, tokens.refresh_token);
    await expect((await verifier(env, appAudience("notes"))).verifyAccessToken(bus.access_token)).rejects.toThrow();
    await expect((await verifier(env, appAudience("ledger"))).verifyAccessToken(bus.access_token)).rejects.toThrow();

    // The rotated refresh token keeps every consented scope, and without a
    // resource still yields the app's audience alone, not the bus's too.
    const back = await refresh(env, app, bus.refresh_token!);
    expect(back.status).toBe(200);
    const claims = await (await verifier(env, appAudience("notes"))).verifyAccessToken(back.json.access_token as string);
    expect(claims.scope.split(" ").sort()).toEqual([...BUS_SCOPES].sort());
    expect(back.json.id_token).toBeTruthy();
    await expect((await verifier(env, EVENTS_AUDIENCE)).verifyAccessToken(back.json.access_token as string)).rejects.toThrow();

    // Both audiences in one request is refused.
    const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: back.json.refresh_token as string });
    body.append("resource", EVENTS_AUDIENCE);
    body.append("resource", appAudience("notes"));
    const mixed = await tokenRequest(env, app, body);
    expect(mixed.status).toBe(400);
    expect(mixed.json.error).toBe("invalid_target");
  });

  it("carries only consented bus scopes and honours a narrower request", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: [...BUS_SCOPES, "realtime:subscribe", "wallet:charge"] }));
    // Consent covers events:publish only, though the manifest allows more.
    const { tokens } = await signIn(env, app, ["openid", "offline_access", "wallet:charge", "events:publish"]);
    const bus = await refresh(env, app, tokens.refresh_token, { resource: EVENTS_AUDIENCE });
    expect(bus.status).toBe(200);
    expect(bus.json.scope).toBe("events:publish");
    const narrower = await refresh(env, app, bus.json.refresh_token as string, { resource: EVENTS_AUDIENCE, scope: "events:subscribe" });
    expect(narrower.status).toBe(400);
    expect(narrower.json.error).toBe("invalid_scope");
  });

  it("refuses a client that is not linked to the bus", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: ["openid", "offline_access", "org:read", "org:admin"] }));
    expect(app.eventsAudience).toBeUndefined();
    const { tokens } = await signIn(env, app, ["openid", "offline_access", "org:read", "org:admin"]);
    const res = await refresh(env, app, tokens.refresh_token, { resource: EVENTS_AUDIENCE });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_target");
    await expect(sdkBusToken(env, app, tokens.refresh_token)).rejects.toMatchObject({ code: "invalid_target" });
    await expect(sdkBusToken(env, app, tokens.refresh_token)).rejects.toBeInstanceOf(TokenRequestError);
    // The refusal did not spend the refresh token.
    expect((await refresh(env, app, tokens.refresh_token)).status).toBe(200);
  });

  it("unlinks the bus when the manifest drops its events scopes, and links it back", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: BUS_SCOPES }));
    const { tokens } = await signIn(env, app, BUS_SCOPES);
    const first = await sdkBusToken(env, app, tokens.refresh_token);

    const dropped = await register(env, manifest({ scopes: ["openid", "profile", "email", "offline_access", "org:read", "context:read"] }));
    expect(dropped.eventsAudience).toBeUndefined();
    const refused = await refresh(env, app, first.refresh_token!, { resource: EVENTS_AUDIENCE });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toBe("invalid_target");

    const again = await register(env, manifest({ scopes: BUS_SCOPES }));
    expect(again.eventsAudience).toBe(EVENTS_AUDIENCE);
    const links = env.sqlite.prepare(`select count(*) as n from "oauthClientResource" where "clientId" = ? and "resourceId" = ?`).get(app.clientId, EVENTS_AUDIENCE) as { n: number };
    expect(links.n).toBe(1);
    expect((await refresh(env, app, first.refresh_token!, { resource: EVENTS_AUDIENCE })).status).toBe(200);
  });

  it("links the native client too", async () => {
    const env = await setup();
    const m = manifest({ scopes: BUS_SCOPES }) as { auth: Record<string, unknown> };
    m.auth.native = { redirectUris: ["http://127.0.0.1/callback"] };
    const app = await register(env, m);
    const linked = (clientId: string) =>
      env.sqlite.prepare(`select count(*) as n from "oauthClientResource" where "clientId" = ? and "resourceId" = ?`).get(clientId, EVENTS_AUDIENCE) as { n: number };
    expect(linked(app.clientId).n).toBe(1);
    expect(linked(app.native!.clientId).n).toBe(1);
    const resource = env.sqlite.prepare(`select "allowedScopes" from "oauthResource" where "identifier" = ?`).get(EVENTS_AUDIENCE) as { allowedScopes: string };
    expect(JSON.parse(resource.allowedScopes).sort()).toEqual(["events:publish", "events:read", "events:subscribe", "org:admin", "realtime:subscribe"]);
    const nativeOnly = manifest({ scopes: ["openid", "offline_access"] }) as { auth: Record<string, unknown> };
    nativeOnly.auth.native = { redirectUris: ["http://127.0.0.1/callback"] };
    await register(env, nativeOnly);
    expect(linked(app.native!.clientId).n).toBe(0);
  });

  it("issues the bus audience only from a refresh token", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: BUS_SCOPES }));
    const browser = new Browser(env);
    const pending = await startAuthorize(app, { scopes: BUS_SCOPES });
    const step = await signUpThroughPages(env, browser, pending, { email: "bo@example.com", org: "bo-co" });
    const code = new URL(await consent(browser, step.url)).searchParams.get("code")!;
    const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: "https://notes.example.com/callback", code_verifier: pending.verifier, resource: EVENTS_AUDIENCE });
    const res = await tokenRequest(env, app, body);
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_target");
    // The refusal happened before the provider, so the code is still good.
    expect((await exchange(env, app, code, pending.verifier)).status).toBe(200);
  });

  it("refuses another app's refresh token", async () => {
    const env = await setup();
    const notes = await register(env, manifest({ scopes: BUS_SCOPES }));
    const ledger = await register(env, manifest({ id: "ledger", scopes: BUS_SCOPES }));
    const { tokens } = await signIn(env, notes, BUS_SCOPES);
    const res = await refresh(env, ledger, tokens.refresh_token, { resource: EVENTS_AUDIENCE });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_grant");
    expect((await refresh(env, notes, tokens.refresh_token)).status).toBe(200);
  });

  it("still refuses a spent refresh token, and reuse ends the family", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: BUS_SCOPES }));
    const { tokens } = await signIn(env, app, BUS_SCOPES);
    const bus = await sdkBusToken(env, app, tokens.refresh_token);
    const replay = await refresh(env, app, tokens.refresh_token, { resource: EVENTS_AUDIENCE });
    expect(replay.status).toBe(400);
    expect(replay.json.error).toBe("invalid_grant");
    // The rotated token was revoked with the family when the spent one came back.
    const after = await refresh(env, app, bus.refresh_token!);
    expect(after.status).toBe(400);
    expect(after.json.error).toBe("invalid_grant");
  });

  it("ends the family when a spent refresh token that was never bound to the bus asks for it", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: BUS_SCOPES }));
    const { tokens } = await signIn(env, app, BUS_SCOPES);
    const next = await refresh(env, app, tokens.refresh_token);
    expect(next.status).toBe(200);
    const replay = await refresh(env, app, tokens.refresh_token, { resource: EVENTS_AUDIENCE });
    expect(replay.status).toBe(400);
    expect(replay.json.error).toBe("invalid_grant");
    expect((await refresh(env, app, next.json.refresh_token as string)).json.error).toBe("invalid_grant");
  });
});
