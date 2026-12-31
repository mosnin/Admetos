import { candorDelivery } from "./files-candor.js";
import { afterEach, expect, it, vi } from "vitest";
import { Browser, ISSUER, follow, location, manifest, org, queryOf, register, setup, verifier } from "@admetos/accounts/test/helpers.js";
import { filesPrincipal } from "@admetos/accounts/src/files-authority.js";
import { DRIVE_AUDIENCE } from "@admetos/contracts";
import { fileInstallation } from "@admetos/accounts/src/files.js";
import { filesClient } from "@admetos/sdk/files";
import { appToken } from "@admetos/sdk/auth";
import { createApp as filesApi } from "../../apps/drive/src/app.js";
import { CollabServer } from "../../packages/collab/src/server.js";
import { collabHandler } from "../../packages/collab/src/http.js";
import { driveFileRooms, fileRoomId, fileAnchor } from "../../packages/collab/src/files.js";
import { memoryStore } from "../../packages/collab/src/store.js";
import { filesIdentity } from "@admetos/accounts/src/files-identity.js";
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

async function lostProductReceipt(accessToken: string, serve: (request: Request) => Promise<Response>) {
  const steps: string[] = [];
  const client = filesClient({
    accessToken: async () => accessToken,
    fetch: async (target, init) => {
      const request = new Request(target, init);
      const path = new URL(request.url).pathname.replace(/upl_[^/]+/, ":ticket");
      steps.push(request.method + " " + path);
      const response = await serve(request);
      if (response.ok && path.endsWith("/complete") && steps.length === 3) {
        await response.body?.cancel();
        throw new TypeError("Lost response after publication");
      }
      return response;
    },
  });
  const data = new Blob(["one saved copy"], { type: "text/plain" });
  const saved = await client.upload({ name: "Saved by Papers.txt", data });
  expect(steps).toEqual([
    "POST /v1/uploads",
    "PUT /v1/uploads/:ticket/parts/1",
    "POST /v1/uploads/:ticket/complete",
    "GET /v1/uploads/:ticket",
    "POST /v1/uploads/:ticket/complete",
  ]);
  expect(saved.version).toBe(1);
  expect(await (await client.read(saved.id)).text()).toEqual(await data.text());
  return data.size;
}

/** Complement the loopback R2 tests with a real Accounts sign-in, app manifest,
 * OAuth code exchange, session vault and installation directory. Everything is
 * in process. Only mail and the persistence adapters are test doubles. */
it("opens Files as the signed-in Admetos person and verifies the destination again before attaching", async () => {
  const accounts = await setup();
  const app = await register(accounts, webManifest);
  const product = await register(accounts, manifest({ id: "papers", scopes: ["openid", "org:read", "drive:read", "drive:app"] }));
  const studio = await org(accounts, "studio");
  const second = await accounts.auth.api.createOrganization({
    headers: studio.owner.headers,
    body: { name: "Publishing", slug: "publishing" },
  });
  const sessions = new Map<string, SessionVault>();
  const store = world();
  const db = (await accounts.auth.$context).adapter;
  store.drive.filePrincipal = (input) => filesPrincipal(db, input);
  store.drive.fileInstallation = (org, app, origin) => fileInstallation(db, org, app, origin);
  const collab = new CollabServer({ store: memoryStore(), files: driveFileRooms(store.service) });
  const home = webManifest.homepage;
  const env = {
    APP_ORIGIN: home,
    ISSUER,
    CLIENT_ID: app.clientId,
    CLIENT_SECRET: app.clientSecret,
    SESSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
    DRIVE: store.service,
    COLLAB: {
      async request(principal: import("../../apps/web/worker/shapes").CollabPrincipal, method: string, path: string, body?: unknown) {
        const handler = collabHandler(collab, async () => principal);
        const response = await handler(
          new Request("https://discussion.example.test" + path, { method, ...(body ? { body: JSON.stringify(body) } : {}) }),
        );
        return { status: response.status, body: await response.json() };
      },
    },
    FILES_IDENTITY: { resolve: (input: import("@admetos/contracts").FilesIdentityRequest) => filesIdentity(accounts.auth.security.db, input) },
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
  const call = (path: string, jar = "", body?: object | string, context?: string) => {
    const headers = new Headers({ cookie: jar, origin: home });
    if (context) headers.set("x-files-context", context);
    const init: RequestInit = { headers };
    if (body !== undefined) {
      init.method = "POST";
      headers.set("content-type", typeof body === "string" ? "application/octet-stream" : "application/json");
      init.body = typeof body === "string" ? body : JSON.stringify(body);
    }
    return web.fetch(new Request(home + path, init), env);
  };
  const signIn = async (browser: Browser, workspace: { id: string; slug: string } = studio) => {
    const login = await call("/auth/login?return_to=%2Ffiles&org=" + encodeURIComponent(workspace.slug));
    expect(login.status).toBe(302);
    let auth = await follow(browser, location(login));
    if (new URL(auth.url).pathname.startsWith("/select-org")) {
      auth = await follow(
        browser,
        location(await browser.post("/select-org", { organizationId: workspace.id, oauth_query: queryOf(auth.url) })),
      );
    }
    const callback = new URL(auth.url);
    expect(callback.origin + callback.pathname).toBe(home + "/auth/callback");
    const result = await call(callback.pathname + callback.search, cookie(login, "__Host-admetos-flow"));
    expect(result.status).toBe(302);
    expect(result.headers.get("location")).toBe("/files");
    return cookie(result, SESSION_COOKIE);
  };
  let owner = await signIn(studio.owner.browser);
  const member = await signIn(studio.member.browser);
  expect(await (await call("/api/session", owner)).json()).toMatchObject({
    person: { id: studio.owner.id },
    workspace: { id: studio.id, role: "owner" },
  });
  const contextOf = async (jar: string) => ((await (await call("/api/session", jar)).json()) as { filesContext: string }).filesContext;
  const directory = async (jar: string) => {
    const response = await call("/api/drive/workspaces", jar);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const result = (await response.json()) as import("@admetos/contracts").FilesWorkspaceList;
    expect(Object.keys(result).sort()).toEqual(["workspace", "workspaces"]);
    for (const w of result.workspaces) expect(Object.keys(w).sort()).toEqual(["id", "name", "personal", "role", "slug"]);
    return result;
  };
  const { workspaces } = await directory(owner);
  expect(workspaces).toMatchObject([{ personal: true }, { id: second!.id }, { id: studio.id }]);
  const solo = workspaces[0]!;
  const { workspaces: other } = await directory(member);
  expect(other).toMatchObject([{ personal: true }, { id: studio.id, role: "member" }]);
  expect(other[0]?.id).not.toBe(solo.id);
  const ownerContext = await contextOf(owner);
  expect(ownerContext).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect((await call("/api/drive", member, undefined, ownerContext)).status).toBe(409);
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
  // The very same signed product token must cease working immediately on removal.
  const filesAccess = await verifier(accounts, DRIVE_AUDIENCE);
  const productApi = filesApi({
    drive: store.drive,
    verifyAccess: (token) => filesAccess.verifyAccessToken(token),
    verifyAgent: async () => {
      throw new Error("No agent in this case");
    },
  });
  const issuedToken = await appToken({
    issuer: ISSUER,
    clientId: product.clientId,
    clientSecret: product.clientSecret!,
    org: studio.id,
    resource: DRIVE_AUDIENCE,
    scopes: ["drive:app"],
    fetch,
  });
  const readAsProduct = (id: string) =>
    productApi.request("/v1/files/" + id + "/content", { headers: { authorization: "Bearer " + issuedToken.access_token } });
  expect(await (await readAsProduct(reply.file.id)).text()).toBe("secret");
  expect((await readAsProduct(file.id)).status).toBe(404);
  const client = filesClient({
    accessToken: async () => issuedToken.access_token,
    fetch: (request, init) => Promise.resolve(productApi.request(new Request(request, init))),
  });
  const delta = await lostProductReceipt(issuedToken.access_token, (request) => Promise.resolve(productApi.request(request)));
  expect(await store.service.usage({ orgId: studio.id, userId: studio.owner.id, role: "owner", personal: false })).toMatchObject({
    bytes: 6 + delta,
    reservedBytes: 0,
  });
  await candorDelivery({
    accounts,actor:{person:studio.owner.id,workspace:studio.id},home,owner,member,file,call,
    apiWeb:request=>web.fetch(request,env),
    api:(request,init)=>Promise.resolve(productApi.request(new Request(request,init))),
  });
  const shareWithProduct = async () => {
    const grant = await call(pick, owner, {
      ...target,
      mode: "grant",
      file: { id: file.id, versionId: file.versionId, tracking: "keep", action: "read", days: 7 },
    });
    expect(grant.status).toBe(200);
    const choice = (await grant.json()) as { file: import("@admetos/contracts").FileReference };
    return choice.file.grant!.id;
  };
  const approved = await shareWithProduct();
  const found = await client.selection(approved);
  expect(found.file).toMatchObject({ name: "minutes.txt", versionId: file.versionId });
  expect(await (await client.read(found.file)).text()).toBe("secret");
  expect(await (await client.read(found.file, { range: "bytes=2-4" })).text()).toBe("cre");
  expect((await call("/api/drive/actions", owner, { op: "disconnect", id: approved })).status).toBe(200);
  await expect(client.read(found.file)).rejects.toMatchObject({ status: 404 });
  expect(await (await client.read(reply.file.id)).text()).toBe("secret");
  const secondGrant = await shareWithProduct();
  expect((await client.selection(secondGrant)).file.id).toBe(file.id);
  accounts.sqlite.prepare('UPDATE "appInstallation" SET status=? WHERE appId=?').run("removed", product.appId);
  expect((await readAsProduct(reply.file.id)).status).toBe(401);
  await expect(client.selection(secondGrant)).rejects.toMatchObject({ status: 401 });
  expect((await call(pick, owner, confirm)).status).toBe(403);
  // A role change and removal both take effect before a cached token expires
  // and before any asynchronous Accounts events are delivered.
  const role = (value: string) =>
    accounts.sqlite.prepare('UPDATE "member" SET role=? WHERE "userId"=? AND "organizationId"=?').run(value, studio.member.id, studio.id);
  const costs = () => call("/api/drive/actions", member, { op: "storageHistory" });
  expect((await costs()).status).toBe(403);
  role("admin");
  expect((await costs()).status).toBe(200);
  role("member");
  expect((await costs()).status).toBe(403);
  const again = await call(grants, owner, { to: { kind: "person", id: studio.member.id }, role: "commenter" });
  expect(again.status).toBe(200);
  expect(await (await call(bytes, member)).text()).toBe("secret");
  const room = fileRoomId(file.id)!;
  const threads = "/api/collab/v1/rooms/" + room + "/threads";
  const note = await call(threads, member, { body: "Check the first paragraph.", anchor: fileAnchor(file.versionId, { paragraph: 1 }) });
  expect(note.status).toBe(201);
  const thread = (await note.json()) as { id: string };
  const answer = "/api/collab/v1/threads/" + thread.id + "/comments";
  expect((await call(answer, owner, { body: "Reviewed." })).status).toBe(201);
  expect(await (await call(threads, member)).json()).toMatchObject({
    threads: [{ id: thread.id, comments: [{ body: "Check the first paragraph." }, { body: "Reviewed." }] }],
  });
  const activeRooms = async () =>
    ((await (await call("/api/collab/v1/rooms", member)).json()) as { rooms: { id: string }[] }).rooms.map((r) => r.id);
  expect(await activeRooms()).toContain(room);
  accounts.sqlite.prepare('DELETE FROM "member" WHERE "userId"=? AND "organizationId"=?').run(studio.member.id, studio.id);
  expect(await activeRooms()).not.toContain(room);
  expect((await call(threads, member)).status).toBe(404);
  expect((await call(answer, member, { body: "This cannot be delivered." })).status).toBe(404);
  expect((await call(threads, owner)).status).toBe(200);
  for (const path of [bytes, "/api/drive", "/api/drive/workspaces"]) {
    const r = await call(path, member);
    expect(r.status).toBe(403);
    expect(r.headers.get("x-files-context")).toBe("ended");
  }
  // Authorize the same person twice more through Accounts and exercise an
  // old tab, an old multipart handle and a bookmarked download.
  let previous = ownerContext;
  for (const workspace of [solo, second!]) {
    const jar = await signIn(studio.owner.browser, workspace);
    expect((await directory(jar)).workspace).toMatchObject({ id: workspace.id, personal: workspace.id === solo.id });
    const current = await contextOf(jar);
    expect(current).not.toEqual(previous);
    expect((await call("/api/drive/folders", jar, { space: "workspace", name: "Stale" }, previous)).status).toBe(409);
    expect((await call("/api/drive/folders", jar, { space: "workspace", name: "Actual" }, current)).status).toBe(200);
    expect((await call(bytes + "?ctx=" + ownerContext, jar)).status).toBe(409);
    expect((await call(bytes, jar)).status).toBe(404);
    expect((await call(path, jar)).status).toBe(404);
    expect(await (await call("/api/drive", jar)).json()).toMatchObject({ items: [{ name: "Actual" }] });
    previous = current;
  }
  owner = await signIn(studio.owner.browser);
  expect(await (await call(bytes, owner)).text()).toBe("secret");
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
}, process.env.FILES_APP_BROWSER==="1" ? 75000:30000);
