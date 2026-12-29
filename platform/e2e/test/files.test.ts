import { afterEach, expect, it, vi } from "vitest";
import { Browser, ISSUER, follow, location, manifest, org, queryOf, register, setup } from "@admetos/accounts/test/helpers.js";
import { install } from "@admetos/accounts/src/installations.js";
import webManifest from "../../apps/web/admetos-app.json";
import web, { type Env, SessionVault, SESSION_COOKIE } from "../../apps/web/worker/index";
import { memoryStorage } from "../../apps/web/worker/vault";
import { world } from "../../apps/drive/test/harness.js";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));
afterEach(() => vi.unstubAllGlobals());

/** Complement the loopback R2 tests with a real Accounts sign-in, app manifest,
 * OAuth code exchange, session vault and installation directory. Everything is
 * in process. Only mail and the persistence adapters are test doubles. */
it("opens Files as the signed-in Admetos person and verifies the destination again before attaching", async () => {
  const accounts = await setup();
  const app = await register(accounts, webManifest);
  const product = await register(accounts, manifest({ id: "papers", scopes: ["openid", "org:read", "drive:read", "drive:app"] }));
  const studio = await org(accounts, "studio");
  const sessions = new Map<string, SessionVault>();
  const store = world();
  const home = webManifest.homepage;
  const env = {
    APP_ORIGIN: home,
    ISSUER,
    CLIENT_ID: app.clientId,
    CLIENT_SECRET: app.clientSecret,
    SESSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
    DRIVE: store.service,
    VAULT: {
      idFromName: (sid: string) => sid,
      get: (sid: string) => {
        if (!sessions.has(sid)) {
          const storage = { ...memoryStorage(), deleteAlarm: async () => undefined };
          sessions.set(sid, new SessionVault({ storage } as unknown as ConstructorParameters<typeof SessionVault>[0], env));
        }
        return sessions.get(sid);
      },
    },
  } as unknown as Env;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (new URL(req.url).origin !== ISSUER) throw new Error("Unexpected origin");
    return accounts.app.request(req);
  });
  const cookie = (res: Response, key: string) => {
    const pair = res.headers.getSetCookie().find((c) => c.startsWith(key + "="));
    if (!pair) throw new Error("Missing test cookie for " + key);
    return pair.split(";")[0]!;
  };
  const call = (path: string, jar = "", body?: object | string) => {
    const headers = new Headers({ cookie: jar, origin: home });
    const init: RequestInit = { headers };
    if (body !== undefined) {
      init.method = "POST";
      headers.set("content-type", typeof body === "string" ? "application/octet-stream" : "application/json");
      init.body = typeof body === "string" ? body : JSON.stringify(body);
    }
    return web.fetch(new Request(home + path, init), env);
  };
  const signIn = async (browser: Browser) => {
    const login = await call("/auth/login?return_to=%2Ffiles&org=studio");
    expect(login.status).toBe(302);
    let auth = await follow(browser, location(login));
    if (new URL(auth.url).pathname.startsWith("/select-org")) {
      auth = await follow(browser, location(await browser.post("/select-org", { organizationId: studio.id, oauth_query: queryOf(auth.url) })));
    }
    const callback = new URL(auth.url);
    expect(callback.origin + callback.pathname).toBe(home + "/auth/callback");
    const result = await call(callback.pathname + callback.search, cookie(login, "__Host-admetos-flow"));
    expect(result.status).toBe(302);
    expect(result.headers.get("location")).toBe("/files");
    return cookie(result, SESSION_COOKIE);
  };
  const owner = await signIn(studio.owner.browser);
  const member = await signIn(studio.member.browser);
  expect(await (await call("/api/session", owner)).json()).toMatchObject({
    person: { id: studio.owner.id },
    workspace: { id: studio.id, role: "owner" },
  });
  expect((await call("/api/drive")).status).toBe(401);
  const started = await call("/api/drive/uploads", owner, { folder: null, space: "private", name: "minutes.txt", bytes: 6 });
  expect(started.status).toBe(201);
  const { handle } = (await started.json()) as { handle: string };
  const path = "/api/drive/uploads/" + handle;
  expect((await call(path + "/parts/1", member, "secret")).status).toBe(404);
  expect((await call(path + "/parts/1", owner, "secret")).ok).toBe(true);
  const file = (await (await call(path + "/complete", owner, {})).json()) as { id: string; versionId: string };
  const bytes = "/api/drive/files/" + file.id + "/content";
  expect(await (await call(bytes, owner)).text()).toBe("secret");
  expect((await call(bytes, member)).status).toBe(404);

  const grants = "/api/drive/items/" + file.id + "/shares";
  const access = await call(grants, owner, { to: { kind: "person", id: studio.member.id }, role: "viewer" });
  expect(access.status).toBe(200);
  const { share } = (await access.json()) as { share: { id: string; name: string } };
  expect(share.name).toBe("member");
  const shared = await call("/api/drive?view=shared", member);
  expect(await shared.json()).toMatchObject({ items: [{ id: file.id, sharedSpace: true, readOnly: true, by: { name: "owner" } }] });
  expect(await (await call(bytes, member)).text()).toBe("secret");
  expect((await call("/api/drive/items/" + file.id + "/rename", member, { name: "denied" })).status).toBe(403);
  expect((await call("/api/drive/shares/" + share.id + "/revoke", owner, {})).ok).toBe(true);
  expect((await call(bytes, member)).status).toBe(404);
  expect(await (await call("/api/drive?view=search&q=type:document", member)).json()).toMatchObject({ items: [] });

  const target = { workspace: studio.id, app: product.appId, origin: "https://papers.example.com", mode: "copy" };
  const pick = "/api/drive/picker";
  expect((await call(pick, owner, target)).status).toBe(403);
  await install((await accounts.auth.$context).adapter, {
    orgId: studio.id,
    appId: product.appId,
    declared: ["org:read", "drive:app"],
    by: studio.owner.id,
  });
  expect((await call(pick, owner, target)).status).toBe(200);
  const confirm = { ...target, file: { id: file.id, versionId: file.versionId } };
  expect((await call(pick, member, confirm)).status).toBe(404);
  const sent = await call(pick, owner, confirm);
  expect(sent.status).toBe(200);
  const reply = (await sent.json()) as { file: { id: string } };
  expect(reply.file.id).not.toBe(file.id);
  expect((await store.service.usage({ orgId: studio.id, userId: studio.owner.id, role: "owner", personal: false })).bytes).toBe(6);
  accounts.sqlite.prepare('UPDATE "appInstallation" SET status=? WHERE appId=?').run("removed", product.appId);
  expect((await call(pick, owner, confirm)).status).toBe(403);
  // Confirm desktop access through the actual session vault and the Accounts
  // members endpoint. A signed-out browser must end native reads as well.
  const actor = { workspace: studio.id, person: studio.owner.id };
  const desktop = "/api/drive/desktop";
  const root = ((await (await call("/api/drive/folders", owner, { space: "private", name: "Meetings" })).json()) as { id: string }).id;
  expect((await call("/api/drive/items/" + file.id + "/move", owner, { folder: root })).ok).toBe(true);
  expect((await call(desktop, owner, { op: "policy", enabled: true, revision: 0, actor })).status).toBe(200);
  const issued = await call(desktop, owner, { op: "connect", hours: 1, actor, root, label: "Workstation", confirmed: true });
  expect(issued.status).toBe(200);
  const { setup: connection } = (await issued.json()) as { setup: { url: string; username: string; password: string } };
  const native = () =>
    web.fetch(
      new Request(connection.url + "minutes.txt", {
        headers: { authorization: "Basic " + btoa(connection.username + ":" + connection.password) },
      }),
      env,
    );
  expect(await (await native()).text()).toBe("secret");
  env.FILES_DESKTOP = "off";
  expect((await native()).status).toBe(404);
  delete env.FILES_DESKTOP;
  expect((await call("/auth/logout", owner, {})).status).toBe(303);
  expect((await call(bytes, owner)).status).toBe(401);
  expect((await native()).status).toBe(401);
}, 30000);
