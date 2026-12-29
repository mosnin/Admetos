import { expect, it } from "vitest";
import { AGENT_AUTHORITY_APP, DRIVE_AUDIENCE, EVENTS_AUDIENCE } from "@admetos/contracts";
import { bindAgent, setAgentStatus } from "../src/agents.js";
import { filesPrincipal } from "../src/files-authority.js";
import { filesIdentity } from "../src/files-identity.js";
import { install } from "../src/installations.js";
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
import filesManifest from "../../drive/admetos.app.json";

const scopes = ["openid", "offline_access", "org:read", "drive:app", "drive:read", "drive:write", "events:publish"];

it("restricts the Files attachment audience to a linked web client with an active installation and the one granted scope", async () => {
  const env = await setup();
  const db = (await env.auth.$context).adapter;
  const workspace = await org(env, "illustration");
  const product = manifest({ scopes }) as { auth: { native?: unknown } };
  product.auth.native = { redirectUris: ["http://127.0.0.1/callback"] };
  const app = await register(env, product);
  const links = (id: string) =>
    (
      env.sqlite.prepare('SELECT count(*) AS n FROM "oauthClientResource" WHERE "clientId"=? AND "resourceId"=?').get(id, DRIVE_AUDIENCE) as {
        n: number;
      }
    ).n;
  expect(links(app.clientId)).toBe(1);
  expect(links(app.native!.clientId)).toBe(0);
  const resource = await register(env, filesManifest);
  expect(links(resource.clientId)).toBe(1);
  const machine = (scope?: string, org = workspace.id, other?: string) => {
    const query = new URLSearchParams({ grant_type: "client_credentials", org, resource: DRIVE_AUDIENCE });
    if (scope !== undefined) query.set("scope", scope);
    if (other) query.append("resource", other);
    return tokenRequest(env, app, query);
  };
  expect((await machine("drive:app")).status).not.toBe(200);
  await install(db, { appId: app.appId, orgId: workspace.id, by: workspace.owner.id, declared: ["org:read"] });
  expect((await machine("drive:app")).status).not.toBe(200);
  await install(db, {
    appId: app.appId,
    orgId: workspace.id,
    by: workspace.owner.id,
    declared: ["org:read", "drive:app", "drive:read", "drive:write", "events:publish"],
  });
  for (const forbidden of ["drive:read", "drive:write", "drive:app drive:read", "org:read", "drive:app events:publish"]) {
    expect((await machine(forbidden)).json.error).toBe("invalid_scope");
  }
  expect((await machine("drive:app", workspace.id, EVENTS_AUDIENCE)).json.error).toBe("invalid_target");
  expect((await machine("drive:app", "other")).status).not.toBe(200);
  const check = await verifier(env, DRIVE_AUDIENCE);
  for (const scope of ["drive:app", undefined]) {
    const { status, json } = await machine(scope);
    expect(status).toBe(200);
    expect(await check.verifyAccessToken(json.access_token as string)).toMatchObject({
      app: app.appId,
      client_id: app.clientId,
      sub: app.clientId,
      scope: "drive:app",
      org: { role: "app", id: workspace.id },
    });
  }
  const query = { kind: "app" as const, id: app.appId, org: workspace.id, client: app.clientId };
  expect(await filesPrincipal(db, query)).toEqual({ kind: "app", personal: false });
  expect(await filesPrincipal(db, { ...query, client: app.native!.clientId })).toBeNull();
  const publicGrant = await env.app.request(ISSUER + "/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: app.native!.clientId,
      resource: DRIVE_AUDIENCE,
      scope: "drive:app",
      org: workspace.id,
    }),
  });
  expect(publicGrant.ok).toBe(false);
  // Re-registering the product removes the binding and the old installation
  // cannot continue using a stale client-credentials token.
  await register(env, manifest({ scopes: ["openid", "org:read"] }));
  expect(links(app.clientId)).toBe(0);
  expect(links(resource.clientId)).toBe(1);
  expect(await filesPrincipal(db, query)).toBeNull();
  expect((await machine("drive:app")).status).not.toBe(200);
});

it("prevents a product from turning a person's code or refresh grant into a Files audience", async () => {
  const env = await setup();
  const app = await register(env, manifest({ scopes }));
  const browser = new Browser(env);
  const pending = await startAuthorize(app, { scopes });
  const wrong = new URL(pending.url);
  wrong.searchParams.set("resource", DRIVE_AUDIENCE);
  expect((await browser.fetch(wrong.toString())).status).toBe(400);
  const signed = await signUpThroughPages(env, browser, pending, { email: "person@example.com" });
  const code = new URL(await consent(browser, signed.url)).searchParams.get("code")!;
  const rejected = await tokenRequest(
    env,
    app,
    new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: pending.verifier, resource: DRIVE_AUDIENCE }),
  );
  expect(rejected.json.error).toBe("invalid_target");
  const own = await exchange(env, app, code, pending.verifier);
  expect(own.status).toBe(200);
  const refresh = await tokenRequest(
    env,
    app,
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: String(own.json.refresh_token),
      resource: DRIVE_AUDIENCE,
      scope: "drive:read",
    }),
  );
  expect(refresh.json.error).toBe("invalid_target");
});

it("checks the person, workspace, expiry and verified email together and denies a revoked agent", async () => {
  const env = await setup();
  const db = (await env.auth.$context).adapter;
  const studio = await org(env, "studio");
  const row = env.sqlite.prepare('SELECT id FROM "session" WHERE "userId"=?').get(studio.owner.id) as { id: string };
  const current = { person: studio.owner.id, workspace: studio.id, email: studio.owner.email, session: row.id };
  const resolve = (input: typeof current) => filesIdentity(env.auth.security.db, input);
  expect(await resolve(current)).toMatchObject({ workspace: { id: studio.id }, verified: true });
  expect(await resolve({ ...current, email: studio.member.email })).toMatchObject({ verified: false });
  expect(await resolve({ ...current, person: studio.member.id })).toBeNull();
  expect(await resolve({ ...current, workspace: "unrelated" })).toBeNull();
  expect(await filesIdentity(env.auth.security.db, current, Date.now() + 366 * 86400000)).toBeNull();
  const person = { kind: "person" as const, id: studio.owner.id, org: studio.id, session: row.id };
  expect(await filesPrincipal(db, person)).toMatchObject({ role: "owner", personal: false });
  expect(await filesPrincipal(db, { ...person, id: studio.member.id })).toBeNull();
  const agent = { kind: "agent" as const, id: "agt_filesreview", org: studio.id };
  await bindAgent(db, { agentId: agent.id, orgId: studio.id, appId: AGENT_AUTHORITY_APP, name: "Review" });
  expect(await filesPrincipal(db, agent)).toBeNull();
  await install(db, { appId: AGENT_AUTHORITY_APP, orgId: studio.id, by: studio.owner.id, declared: ["agents:act"] });
  expect(await filesPrincipal(db, agent)).toEqual({ kind: "agent" });
  await setAgentStatus(db, agent.id, "revoked");
  expect(await filesPrincipal(db, agent)).toBeNull();
});
