import { afterEach, expect, it, vi } from "vitest";
import { ACCOUNTS_EVENT_TYPES as types, accountsUrn, hasCredentialPrefix, scrubText } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk";
import { ownerAlarms } from "@admetos/sdk/alarms";
import { lifecycle } from "@admetos/sdk/lifecycle";
import { memoryStore, type AtomicStore } from "@admetos/sdk/storage";
import { webSessions, webSessionHome, type WebSessionOptions } from "@admetos/sdk/web";
import { webFixture, type WebIdentity } from "../src/web.js";
import { app } from "./sdk-fixture.js";

const origin = "https://demo.example", returnTo = origin + "/notes", endpoint = origin + "/backchannel-logout";
const manifest = { ...app.manifest, auth: { ...app.manifest.auth, backchannelLogoutUri: endpoint } };
const grant = { installationId: "ins_100", revision: 1 };
const current = () => grant;
const get = (cookie = "") => new Request(returnTo, { headers: { cookie } });
const post = (cookie = "", signal?: AbortSignal) => new Request(origin + "/preferences", {
  method: "POST", signal, headers: { cookie, origin, "sec-fetch-site": "same-origin" },
});
const pair = (res: Response, kind: string) =>
  res.headers.getSetCookie().find(value => value.startsWith("__Host-admetos-demo-" + kind + "="))!.split(";")[0]!;

async function setup(config: Partial<WebSessionOptions> = {}) {
  const fixture = await webFixture(manifest);
  const store = memoryStore();
  const options = { ...fixture.options, returnTo, store, current, ...config };
  const web = webSessions(options);
  const home = (who = fixture.person) => webSessionHome({ appId: manifest.id, issuer: options.issuer!,
    clientId: options.clientId, subject: who.subject, sessionId: who.sessionId });
  async function start(who: WebIdentity = fixture.person, previous = "") {
    const first = await web.begin(post(previous), { expectedOrgId: who.org.id });
    const cookie = pair(first, "pending");
    const url = fixture.authorize(first.headers.get("location")!, who);
    const callback = new Request(url, { headers: { cookie: previous ? previous + "; " + cookie : cookie } });
    return { first, callback, cookie };
  }
  async function login(who?: WebIdentity, previous?: string) {
    const { callback } = await start(who, previous);
    const res = await web.finish(callback);
    return pair(res, "session");
  }
  return { ...fixture, web, store, home, start, login, options };
}

afterEach(() => vi.useRealTimers());

it("keeps browser credentials out of the store, status and logs, and drops the code exchange after issue", async () => {
  const { web, store, start, options, home } = await setup();
  const { first, callback, cookie: pending } = await start();
  expect(first.status).toBe(303);
  expect(JSON.stringify(store.snapshotForTests())).not.toContain(pending.split("=")[1]!);
  const res = await web.finish(callback);
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe(returnTo);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.getSetCookie()).toHaveLength(2);
  expect(res.headers.getSetCookie()[0]).toContain("pending=; Max-Age=0");
  expect(res.headers.getSetCookie()[1]).toMatch(/; Max-Age=\d+; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
  const cookie = pair(res, "session"), value = cookie.split("=")[1]!;
  expect(value.startsWith("adm_web1_" + home().slice(3) + "_")).toBe(true);
  const viewer = (await web.read(get(cookie)))!;
  expect(viewer.principal).toMatchObject({ kind: "person", scopes: ["openid"], keyId: "conformance", role: "admin" });
  expect(Object.isFrozen(viewer.principal.org)).toBe(true);
  expect(Object.isFrozen(viewer)).toBe(true);
  const saved = JSON.stringify(store.snapshotForTests());
  expect(store.stats().rows).toBe(1);
  for (const item of [value, viewer.csrf()]) {
    expect(hasCredentialPrefix(item)).toBe(true);
    expect(scrubText("prefix " + item).count).toBe(1);
    expect(JSON.stringify(viewer)).not.toContain(item);
    expect(saved).not.toContain(item);
  }
  for (const item of ["nonce", "verifier", "accessToken", "refreshToken", "eyJ", options.clientSecret,
    new URL(callback.url).searchParams.get("code")!]) expect(saved).not.toContain(item);
  await expect(web.finish(callback)).rejects.toMatchObject({ code: "unauthenticated" });
  expect(await web.read(get())).toBeNull();
});

it("checks the exact product origin, POST, browser proof and single cookie before changing local state", async () => {
  const { login, web } = await setup();
  const cookie = await login(), other = await login();
  const csrf = (await web.read(get(cookie)))!.csrf();
  const write = vi.fn(() => "ok");
  const wrong = [
    get(cookie), new Request(origin, { method: "POST", headers: { cookie } }),
    new Request("https://other.example", { method: "POST", headers: { origin, cookie } }),
    new Request(origin, { method: "POST", headers: { origin: "https://other.example", cookie } }),
    new Request(origin, { method: "POST", headers: { origin, cookie, "sec-fetch-site": "cross-site" } }),
  ];
  for (const req of wrong) {
    await expect(web.begin(req)).rejects.toMatchObject({ code: "forbidden" });
    await expect(web.change(req, csrf, write)).rejects.toMatchObject({ code: "forbidden" });
    await expect(web.end(req, csrf)).rejects.toMatchObject({ code: "forbidden" });
  }
  await expect(web.read(get(cookie + "; " + other))).rejects.toMatchObject({ code: "unauthenticated" });
  await expect(web.read(post(cookie))).rejects.toMatchObject({ code: "forbidden" });
  await expect(web.change(post(other), csrf, write)).rejects.toMatchObject({ code: "forbidden" });
  await expect(web.change(post(), csrf, write)).rejects.toMatchObject({ code: "unauthenticated" });
  await expect(web.end(post(other), csrf)).rejects.toMatchObject({ code: "forbidden" });
  expect(write).not.toHaveBeenCalled();
  expect(await web.change(post(cookie), csrf, write)).toBe("ok");
});

it("closes all handles for one Accounts session across workspaces and keeps unrelated sign-ins", async () => {
  const { web, store, person, login, options, logout } = await setup();
  const one = await login(), two = await login();
  const third = await login({ ...person, org: { ...person.org, slug: "second", id: "org_test0002" } });
  const separate = await login({ ...person, sessionId: "other-session" });
  const another = await login({ ...person, subject: "usr_test0002" });
  const other = await webFixture(manifest, "fixture.second");
  const service = webSessions({ ...other.options, current, store, returnTo });
  const first = await service.begin(post());
  const callback = other.authorize(first.headers.get("location")!);
  const saved = await service.finish(new Request(callback, { headers: { cookie: pair(first, "pending") } }));
  const different = pair(saved, "session");
  expect(await service.read(get(one))).toBeNull();
  expect(await web.read(get(different))).toBeNull();
  const delivery = await logout();
  expect((await web.backchannel(delivery.clone())).status).toBe(200);
  const restarted = webSessions(options);
  const count = store.stats().rows;
  const repeated = await restarted.backchannel(delivery);
  expect(repeated.status).toBe(200);
  expect(repeated.headers.get("cache-control")).toBe("no-store");
  expect(store.stats().rows).toBe(count);
  for (const cookie of [one, two, third]) expect(await restarted.read(get(cookie))).toBeNull();
  for (const cookie of [separate, another]) expect(await restarted.read(get(cookie))).not.toBeNull();
  expect(await service.read(get(different))).not.toBeNull();
});

it("uses one home per authorization, lookup and logout, even when two independent groups share all 24 bits", async () => {
  const routes: string[] = [], owners = new Map<string, AtomicStore>();
  const { web, person, login, home, logout } = await setup({ store(route) {
    routes.push(route);
    if (!owners.has(route)) owners.set(route, memoryStore());
    return owners.get(route)!;
  } });
  const a = { ...person, sessionId: "session-test-12" }, b = { ...person, sessionId: "session-test-2568" };
  expect(home(a)).toBe("v1/956829");
  expect(home(a)).toBe(home(b));
  const cookie = await login(a);
  expect(routes).toEqual([routes[0], routes[0], home(a)]);
  const other = await login(b);
  routes.length = 0;
  expect((await web.backchannel(await logout(a))).status).toBe(200);
  expect(await web.read(get(cookie))).toBeNull();
  const viewer = (await web.read(get(other)))!;
  expect(await web.change(post(other), viewer.csrf(), () => 1)).toBe(1);
  expect(routes).toEqual(Array(4).fill(home(a)));
});

it("rotates the presented handle across owners and signs out just one local browser", async () => {
  const map = new Map<string, AtomicStore>();
  const { web, login, person } = await setup({ store(home) {
    if (!map.has(home)) map.set(home, memoryStore());
    return map.get(home)!;
  } });
  const first = await login(), second = await login();
  const renewed = await login(person, first);
  expect(renewed).not.toBe(first);
  expect(await web.read(get(first))).toBeNull();
  const now = await login({ ...person, sessionId: "session-next" }, renewed);
  expect(await web.read(get(renewed))).toBeNull();
  const csrf = (await web.read(get(now)))!.csrf();
  for (const cookie of [now, now, ""]) {
    const reply = await web.end(post(cookie), csrf);
    expect(reply.status).toBe(303);
    expect(reply.headers.getSetCookie().every(c => c.includes("Max-Age=0"))).toBe(true);
  }
  expect(await web.read(get(now))).toBeNull();
  expect(await web.read(get(second))).not.toBeNull();
});

it("holds an end through an in-flight exchange, a lost reply and the latest admissible expiry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = Date.now();
  const { store, options, start, logout } = await setup();
  const request = await logout();
  let release!: () => void, ready!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  const issued = new Promise<void>(resolve => { ready = resolve; });
  const web = webSessions({ ...options, fetch: async (url, init) => {
    const response = await options.fetch!(url, init);
    ready();
    await paused;
    return response;
  } });
  const pending = web.finish((await start()).callback);
  await issued;
  await web.backchannel(request);
  release();
  await expect(pending).rejects.toMatchObject({ code: "unauthenticated" });
  expect(store.stats().rows).toBe(1);
  expect(store.transaction(web.nextExpiry)).toBe(now + 930_000);
  vi.setSystemTime(now + 929_999);
  expect(web.clearExpired(store)).toBe(0);
  vi.setSystemTime(now + 930_000);
  expect(web.clearExpired(store)).toBe(1);
  expect(store.stats().rows).toBe(0);
});

it("enforces the shorter deadline before maintenance and sweeps bounded pages per client", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = Date.now();
  const { store, web, options, login, start } = await setup({ maxAgeMs: 10_000, ttlMs: 5_000 });
  const a = await login(), b = await login();
  await start();
  const other = webSessions({ ...options, clientId: "another" });
  await other.begin(post());
  let at: number | null = null;
  const alarm = ownerAlarms({ appId: manifest.id, store, additional: web.nextExpiry, timer: {
    async getAlarm() { return at; }, async setAlarm(t) { at = t; }, async deleteAlarm() { at = null; },
  } });
  expect(await alarm.repair()).toBe(now + 5_000);
  vi.setSystemTime(now + 5_000);
  at = null;
  expect(await alarm.wake(() => web.clearExpired(store, 1))).toBe(1);
  expect(at).toBe(now + 10_000);
  vi.setSystemTime(now + 9_999);
  expect((await web.read(get(a)))!.expiresAtMs).toBe(now + 10_000);
  vi.setSystemTime(now + 10_000);
  expect(await web.read(get(a))).toBeNull();
  expect(await web.read(get(b))).toBeNull();
  at = null;
  expect(await alarm.wake(() => web.clearExpired(store, 1))).toBe(1);
  expect(at).toBe(now + 11_000);
  expect(web.clearExpired(store, 1)).toBe(1);
  expect(web.clearExpired(store, 1)).toBe(0);
  expect(other.clearExpired(store)).toBe(1);
});

it("requires a fresh installation and roster at issue and on each use", async () => {
  for (const change of ["membership", "role", "teams", "retirement", "uninstall"]) {
    const registry = lifecycle(app);
    const { web, store, login, person } = await setup({ current: registry.authorize });
    person.org.membershipVersion = 1;
    const orgId = person.org.id, userId = person.subject, accountsId = "ins_00000001";
    const member = { orgId, userId, role: "admin" as const, membershipVersion: 1 };
    await expect(login()).rejects.toMatchObject({ code: "forbidden" });
    store.transaction(tx => registry.install(tx, { orgId, accountsId, scopes: ["context:read"], expectedRevision: 0 }));
    await expect(login()).rejects.toMatchObject({ code: "forbidden" });
    store.transaction(tx => registry.enroll(tx, member));
    const cookie = await login();
    const csrf = (await web.read(get(cookie)))!.csrf();
    store.transaction(tx => {
      if (change === "retirement" || change === "uninstall") {
        const retired = change === "retirement";
        registry.apply(tx, createEvent({
          type: retired ? types.signingKeyRetired : types.installationRemoved,
          source: "adm://accounts", subject: retired ? accountsUrn("signing_key", "conformance") : accountsUrn("installation", accountsId),
          orgid: orgId, actortype: "system", actorid: "accounts",
          data: retired ? { kid: "conformance" } : { org: orgId, by: userId, installationId: accountsId, appId: manifest.id },
        }));
      } else registry.enroll(tx, { ...member, membershipVersion: 2,
        role: change === "role" ? "member" : "admin", teams: change === "teams" ? ["tem_00000000000000000000000001"] : [] });
    });
    expect(await web.read(get(cookie))).toBeNull();
    await expect(web.change(post(cookie), csrf, () => 1)).rejects.toMatchObject({ code: "unauthenticated" });
    expect((await web.end(post(cookie), csrf)).status).toBe(303);
  }
});

it("rolls back a local update after a permission, revision, cancellation or clock change", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { store, web, login } = await setup({ current: tx => tx.get("app/denied") ? null :
    tx.get("app/revised") ? { ...grant, revision: 2 } : grant });
  const cookie = await login(), csrf = (await web.read(get(cookie)))!.csrf();
  for (const kind of ["denied", "revised", "abort", "async", "expiry"]) {
    const controller = new AbortController();
    await expect(web.change(post(cookie, controller.signal), csrf, tx => {
      tx.put("app/" + kind, "attempt");
      if (kind === "abort") controller.abort();
      if (kind === "async") return Promise.resolve(42);
      if (kind === "expiry") vi.setSystemTime(Date.now() + 900_000);
      return 42;
    })).rejects.toThrow();
    expect(store.transaction(tx => tx.get("app/" + kind))).toBeUndefined();
  }
});

it("answers the registered form endpoint privately and records no unverified notification", async () => {
  const { web, logout, store } = await setup();
  const good = await logout();
  const body = await good.clone().text();
  const invalid = [
    new Request(endpoint, { method: "POST", body }),
    new Request(endpoint, { method: "POST", body: new URLSearchParams(body + "&" + body) }),
    new Request(endpoint, { method: "POST", body: new URLSearchParams({ logout_token: "x".repeat(25_000) }) }),
    await (await webFixture(manifest, "another")).logout(),
  ];
  for (const delivery of invalid) {
    const reply = await web.backchannel(delivery);
    expect(reply.status).toBe(400);
    expect(await reply.text()).toBe("");
  }
  expect((await web.backchannel(new Request(endpoint))).status).toBe(405);
  expect((await web.backchannel(new Request(endpoint + "/"))).status).toBe(404);
  expect(store.stats().rows).toBe(0);
  expect((await web.backchannel(good)).status).toBe(200);
  expect(store.stats().rows).toBe(1);
});

it("requires the registered routes and a bounded lifetime", async () => {
  const { options } = await setup();
  for (const patch of [
    { returnTo: "https://elsewhere.example/" }, { returnTo: endpoint }, { returnTo: returnTo + "?next=away" },
    { maxAgeMs: 0 }, { maxAgeMs: 900_001 }, { manifest: app.manifest },
  ]) expect(() => webSessions({ ...options, ...patch })).toThrow();
});

it("keeps page rendering read-only, verifies observed access and handles cancellation", async () => {
  const { web, login, store } = await setup({ current: tx => tx.get("app/open") ? grant : null });
  store.transaction(tx => tx.put("app/open", "yes"));
  const cookie = await login();
  const result = await web.read(get(cookie), (tx, viewer) => {
    expect("put" in tx).toBe(false);
    expect("delete" in tx).toBe(false);
    return [tx.get("app/open"), viewer.principal.id];
  });
  expect(result).toEqual(["yes", "usr_test0001"]);
  const stopped = new AbortController();
  const page = new Request(returnTo, { headers: { cookie }, signal: stopped.signal });
  await expect(web.read(page, () => stopped.abort())).rejects.toMatchObject({ code: "aborted" });
  store.transaction(tx => tx.delete("app/open"));
  const render = vi.fn();
  expect(await web.read(get(cookie), render)).toBeNull();
  expect(render).not.toHaveBeenCalled();
});

it("distinguishes the issuer's session notice from a subject alone, another audience or a lost delivery", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { web, login, person, authority, options, logout } = await setup();
  const cookie = await login();
  const delivery = (logout_token: string) => web.backchannel(new Request(endpoint, {
    method: "POST", body: new URLSearchParams({ logout_token }),
  }));
  const subject = await authority.logoutToken({ audience: options.clientId, sub: person.subject });
  const appId = await authority.logoutToken({ audience: manifest.id, sub: person.subject, sid: person.sessionId });
  expect((await delivery(subject)).status).toBe(400);
  expect((await delivery(appId)).status).toBe(400);
  const late = await logout();
  const viewer = (await web.read(get(cookie)))!;
  expect(viewer.expiresAtMs).toBe(viewer.principal.issuedAt * 1000 + 900_000);
  vi.setSystemTime(Date.now() + 120_000);
  expect((await web.backchannel(late)).status).toBe(400);
  vi.setSystemTime(viewer.expiresAtMs - 1);
  expect(await web.read(get(cookie))).not.toBeNull();
  vi.setSystemTime(viewer.expiresAtMs);
  expect(await web.read(get(cookie))).toBeNull();
});

it("does not acknowledge a failed owner write and ignores a late token response after cancellation", async () => {
  const { options, start, logout, store } = await setup();
  const down = webSessions({ ...options, store: { transaction() { throw new Error("private"); } } });
  const failure = await down.backchannel(await logout());
  expect(failure.status).toBe(503);
  expect(await failure.text()).toBe("");
  const controller = new AbortController();
  const web = webSessions({ ...options, fetch: async (input, init) => {
    const reply = await options.fetch!(input, init);
    controller.abort();
    return reply;
  } });
  await expect(web.finish(new Request((await start()).callback, { signal: controller.signal }))).rejects.toMatchObject({ code: "aborted" });
  expect(store.stats().rows).toBe(0);
});
