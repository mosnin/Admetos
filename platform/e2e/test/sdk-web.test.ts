import { expect, it } from "vitest";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import {
  Browser, ISSUER, consent, manifest, register, setup, signUpThroughPages,
} from "@admetos/accounts/test/helpers.js";
import { AppManifest } from "@admetos/contracts";
import { defineApp, z } from "@admetos/sdk/app";
import { lifecycle } from "@admetos/sdk/lifecycle";
import { webSessions } from "@admetos/sdk/web";
import { signIn, type SignInOptions } from "@admetos/sdk/signin";
import { memoryStore } from "@admetos/sdk/storage";

async function accounts() {
  const env = await setup();
  const notes = defineApp({
    manifest: {
      ...AppManifest.parse(manifest({ scopes: ["openid", "profile", "context:read"] })),
      mcp: { url: "https://notes.example.com/mcp" },
    },
    tools: {
      count: { description: "Count notes.", policy: { effect: "read" }, scopes: ["context:read"],
        input: z.strictObject({}), output: z.strictObject({ count: z.number().int() }) },
    },
  });
  const product = notes.manifest;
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
  // Exercise the real owner approval screen. Only this in-process test can read
  // Accounts' DB. A deployed product uses its trusted grant and roster source.
  async function install(registry: ReturnType<typeof lifecycle>) {
    const member = env.sqlite.prepare(`select o.id as orgId, m.userId, m.role, v.version as membershipVersion
      from organization o join member m on m.organizationId = o.id
      join membershipVersion v on v.organizationId = o.id and v.userId = m.userId
      where o.slug = 'acme'`).get() as { orgId: string; userId: string; role: "owner"; membershipVersion: number };
    expect(member.role).toBe("owner");
    const review = await browser.fetch("/install?app=notes");
    const reviewedGrant = /name="reviewedGrant" value="([^"]+)"/.exec(await review.text())?.[1];
    const result = await browser.post("/install", { app: "notes", organizationId: member.orgId,
      ...(reviewedGrant ? { reviewedGrant } : {}) });
    expect(result.status).toBe(303);
    const approval = env.sqlite.prepare(`select id, scopes from appInstallation where
      organizationId = ? and appId = 'notes' and status = 'active'`).get(member.orgId) as { id: string; scopes: string };
    expect(JSON.parse(approval.scopes)).toEqual(["context:read"]);
    options.store.transaction(tx => {
      registry.install(tx, { orgId: member.orgId, accountsId: approval.id, scopes: ["context:read"], expectedRevision: 0 });
      expect(registry.enroll(tx, member)).toBe(true);
    });
    return member;
  }
  return { options, authorize, end, install, registry: lifecycle(notes) };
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

const origin = "https://notes.example.com";
const post = (cookie = "") => new Request(origin + "/login", { method: "POST", headers: { origin, cookie } });

it("binds local use to a real active installation, member and verified logout notice", async () => {
  const { options, authorize, end, install, registry } = await accounts();
  const web = webSessions({ ...options, returnTo: origin + "/", current: registry.authorize });
  const callback = await authorize(await web.begin(post()));
  const member = await install(registry);
  const reply = await web.finish(callback);
  expect(reply.status).toBe(303);
  const cookie = reply.headers.getSetCookie().find(c => c.startsWith("__Host-admetos-notes-session="))!.split(";")[0]!;
  const page = () => new Request(origin, { headers: { cookie } });
  const viewer = await web.read(page());
  expect(viewer?.principal).toMatchObject({
    kind: "person", id: member.userId, role: member.role, membershipVersion: member.membershipVersion,
    org: { id: member.orgId, slug: "acme" }, scopes: ["openid"],
  });
  expect(viewer!.expiresAtMs - Date.now()).toBeLessThanOrEqual(900_000);
  const change = () => web.change(post(cookie), viewer!.csrf(), (tx, { principal }) => {
    if (principal.role !== "owner") throw new Error("Owner required");
    tx.put("app/preferences", "compact");
    return "saved";
  });
  expect(await change()).toBe("saved");
  const token = await end();
  const notify = () => web.backchannel(new Request(options.manifest.auth.backchannelLogoutUri!, {
    method: "POST", body: new URLSearchParams({ logout_token: token }),
  }));
  expect((await notify()).status).toBe(200);
  expect((await notify()).status).toBe(200);
  expect(await web.read(page())).toBeNull();
  await expect(change()).rejects.toMatchObject({ code: "unauthenticated" });
}, 60_000);

it("keeps consent separate from product admission", async () => {
  const { options, authorize, registry } = await accounts();
  const web = webSessions({ ...options, returnTo: origin + "/", current: registry.authorize });
  const callback = await authorize(await web.begin(post()));
  await expect(web.finish(callback)).rejects.toMatchObject({ code: "forbidden" });
  expect(options.store.transaction(web.nextExpiry)).toBeUndefined();
}, 60_000);
