import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from "jose";
import type { DBAdapter } from "better-auth";
import type { EventEnvelope } from "@admetos/contracts";
import type { RegisteredApp } from "../src/clients.js";
import { KEY_RETENTION_SECONDS, RETIRE_LEASE_MS, RETIRE_QUERY_BUDGET, RETIRE_STEP_QUERIES, RETIRE_STEP_ROWS, driveRetirements, retirementProgress } from "../src/keys.js";
import { D1_QUERY_LIMIT, QUERY_LIMIT_MESSAGE, queryMeter, withQueryMeter } from "../src/queries.js";
import { sql } from "kysely";
import type { BusPublisher } from "../src/outbox.js";
import { runRetention } from "../src/retention.js";
import {
  Browser,
  ISSUER,
  appAudience,
  consent,
  exchange,
  location,
  manifest,
  operatorBrowser,
  person,
  register,
  setup,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  verifier,
  type Env,
} from "./helpers.js";

/** Sign someone in to `app` through the real pages; the code exchange's tokens. */
async function signIn(env: Env, app: RegisteredApp, email: string, scopes = ["openid", "profile", "email"]) {
  const browser = new Browser(env);
  const pending = await startAuthorize(app, { scopes });
  const step = await signUpThroughPages(env, browser, pending, { email, org: email.split("@")[0]! });
  const code = new URL(await consent(browser, step.url)).searchParams.get("code")!;
  const tokens = await exchange(env, app, code, pending.verifier);
  expect(tokens.status).toBe(200);
  return { browser, ...(tokens.json as { access_token: string; id_token: string; refresh_token?: string }) };
}

async function published(env: Env): Promise<JSONWebKeySet> {
  return (await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet;
}

const kids = async (env: Env) => (await published(env)).keys.map((k) => k.kid);
const kidOf = (token: string): string => decodeProtectedHeader(token).kid!;
const rotations = (env: Env) =>
  env.sqlite.prepare(`select "actorType", "actorId", "target", "detail" from "auditLog" where "action" = 'signing_key.rotated' order by "seq"`).all() as {
    actorType: string;
    actorId: string;
    target: string;
    detail: string;
  }[];

/** Rotate through the page: post, 303, then the page says so once. */
async function rotate(env: Env, operator: Browser): Promise<string> {
  const res = await operator.post("/operator/keys", {});
  expect(res.status).toBe(303);
  expect(location(res)).toBe(`${ISSUER}/operator/keys`);
  expect(await (await operator.fetch("/operator/keys")).text()).toContain("Rotated.");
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

describe("reloading an operator's result", () => {
  it("shows the result once and never repeats the rotation", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    await signIn(env, app, "ada@example.com");
    const operator = await operatorBrowser(env);
    const res = await operator.post("/operator/keys", {});
    expect(res.status).toBe(303);
    const first = await operator.fetch(location(res));
    expect(await first.text()).toContain("Rotated.");
    const reloaded = await (await operator.fetch(location(res))).text();
    expect(reloaded).not.toContain("Rotated.");
    expect(rotations(env)).toHaveLength(1);
    expect(await kids(env)).toHaveLength(2);
  });
});

const retirements = (env: Env) =>
  env.sqlite.prepare(`select "actorType", "actorId", "target", "detail" from "auditLog" where "action" = 'signing_key.retired' order by "seq"`).all() as {
    actorType: string;
    actorId: string;
    target: string;
    detail: string;
  }[];

const FULL = ["openid", "profile", "email", "offline_access"];

/** `n` sessions for `userId`, alive now, each signed in to `app`, so each owes a back-channel logout. */
async function seedSessions(env: Env, app: RegisteredApp, userId: string, n: number): Promise<void> {
  const adapter = (await env.auth.$context).adapter;
  for (let i = 0; i < n; i++) {
    const session = await adapter.create<Record<string, unknown>, { id: string }>({
      model: "session",
      data: { token: `seeded-${i}`, userId, expiresAt: new Date(Date.now() + 3600_000), createdAt: new Date(), updatedAt: new Date() },
    });
    await adapter.create({ model: "oauthSessionClient", data: { sessionId: session.id, clientId: app.clientId, userId, createdAt: new Date() } });
  }
}

describe("retiring a key immediately (/operator/keys/retire)", () => {
  it("drops the key from the JWKS at once and ends everything issued while it was current", async () => {
    const held: (() => Promise<void>)[] = [];
    const env = await setup({ later: (work) => held.push(work) });
    const app = await register(env, manifest());
    const ada = await signIn(env, app, "ada@example.com", FULL);
    const oldKid = kidOf(ada.id_token);
    const operator = await operatorBrowser(env);
    const newKid = await rotate(env, operator);
    // Refresh tokens record their issue time in whole seconds, so retiring includes the second of the
    // rotation (the safe side). Grace signs in from the next second: the new key's window alone.
    await new Promise((r) => setTimeout(r, 1005 - (Date.now() % 1000)));
    const grace = await signIn(env, app, "grace@example.com", FULL);
    expect(kidOf(grace.access_token)).toBe(newKid);

    const listed = await (await operator.fetch("/operator/keys")).text();
    expect(listed).toContain(`/operator/keys/retire?kid=${oldKid}`);
    expect(listed).not.toContain(`/operator/keys/retire?kid=${newKid}`);
    // The current key is not offered: rotate first.
    expect(location(await operator.fetch(`/operator/keys/retire?kid=${newKid}`))).toBe(`${ISSUER}/operator/keys`);
    expect(location(await operator.post("/operator/keys/retire", { kid: newKid, reason: "test" }))).toBe(`${ISSUER}/operator/keys`);

    const confirm = await operator.fetch(`/operator/keys/retire?kid=${oldKid}`);
    expect(confirm.status).toBe(200);
    expect(await confirm.text()).toContain("Everyone who was signed in while this key was current is signed out, you included, and their apps must ask them to sign in again.");
    expect((await operator.post("/operator/keys/retire", { kid: oldKid, reason: " " })).status).toBe(400);
    expect(retirements(env)).toHaveLength(0);
    expect(await kids(env)).toContain(oldKid);

    const deliveredBefore = env.deliveries.length;
    const retired = await operator.post("/operator/keys/retire", { kid: oldKid, reason: "Key material exposed in a log" });
    expect(retired.status).toBe(303);
    const total = JSON.parse(retirements(env)[0]!.detail).sessions as number;
    expect(total).toBeGreaterThanOrEqual(2);
    // The answer says what it started; signing people out runs after it, and a reload shows how far it got.
    const started = await (await operator.fetch(location(retired))).text();
    expect(started).toContain(`Retired ${oldKid}. Signing out ${total} sessions`);
    expect(started).toContain(`Retiring <code>${oldKid}</code>: 0 of ${total} signed out`);

    // Out of the JWKS at once, before any of that, well inside the 10 hour window, so nothing it signed verifies.
    expect(held).toHaveLength(1);
    expect(await kids(env)).toEqual([newKid]);
    await expect((await verifier(env, appAudience("notes"))).verifyAccessToken(ada.access_token)).rejects.toThrow();
    for (const work of held.splice(0)) await work();

    // The operator's own session was alive while the key was current, so it ended too; signing back in shows the result.
    expect(location(await operator.fetch("/operator/keys"))).toContain("/login");
    expect((await operator.post("/login/password", { email: "operator@example.com", password: "operator password 1" })).status).toBe(303);
    expect(await (await operator.fetch("/operator/keys")).text()).toContain(`Retired <code>${oldKid}</code>: ${total} of ${total} signed out`);
    await expect((await verifier(env, appAudience("notes"))).verifyAccessToken(ada.access_token)).rejects.toThrow();
    await expect(jwtVerify(ada.id_token, createLocalJWKSet(await published(env)), { issuer: ISSUER, audience: app.clientId })).rejects.toMatchObject({
      code: "ERR_JWKS_NO_MATCHING_KEY",
    });
    expect(env.sqlite.prepare(`select count(*) as n from "jwks" where "id" = ?`).get(oldKid)).toEqual({ n: 0 });

    // Nothing it signed can be renewed: Ada's refresh token is revoked and her session is gone.
    const refresh = (token: string) => tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: token }));
    expect((await refresh(ada.refresh_token!)).status).toBe(400);
    expect(location(await ada.browser.fetch("/"))).toBe(`${ISSUER}/login`);
    // Her app is told through back-channel logout, with a token from the current key.
    const sent = env.deliveries.slice(deliveredBefore);
    expect(sent.map((d) => d.uri)).toEqual(["https://notes.example.com/backchannel-logout"]);
    expect(kidOf(sent[0]!.token)).toBe(newKid);

    // Grace, issued under the new key, keeps everything.
    expect((await refresh(grace.refresh_token!)).status).toBe(200);
    expect((await grace.browser.fetch("/")).status).toBe(200);

    const [row] = retirements(env);
    expect(retirements(env)).toHaveLength(1);
    expect(row).toMatchObject({ actorType: "operator", actorId: env.config.OPERATOR_USER_IDS, target: oldKid });
    expect(JSON.parse(row!.detail)).toEqual({ reason: "Key material exposed in a log", sessions: total });
  });

  it("is hidden from everyone but operators and refuses another origin", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const ada = await signIn(env, app, "ada@example.com");
    const oldKid = kidOf(ada.access_token);
    await rotate(env, await operatorBrowser(env));
    const someone = await person(env, "someone@example.com");
    expect((await someone.browser.fetch(`/operator/keys/retire?kid=${oldKid}`)).status).toBe(404);
    expect((await someone.browser.post("/operator/keys/retire", { kid: oldKid, reason: "x" })).status).toBe(404);
    const operator = await operatorBrowser(env);
    const crossSite = await operator.fetch("/operator/keys/retire", {
      method: "POST",
      headers: { origin: "https://evil.example.net", "content-type": "application/x-www-form-urlencoded" },
      body: `kid=${oldKid}&reason=x`,
    });
    expect(crossSite.status).toBe(403);
    expect(await kids(env)).toContain(oldKid);
    expect(retirements(env)).toHaveLength(0);
  });
});

describe("retiring a key on a large deployment", () => {
  it("answers at once, signs everyone out in batches, and resumes after a crash without a second logout", async () => {
    const held: (() => Promise<void>)[] = [];
    const published: EventEnvelope[] = [];
    const bus: BusPublisher = { publish: async (_org, events) => void published.push(...events) };
    const env = await setup({ later: (work) => held.push(work), bus });
    const app = await register(env, manifest());
    const ada = await signIn(env, app, "ada@example.com", FULL);
    const oldKid = kidOf(ada.id_token);
    const adapter = (await env.auth.$context).adapter;
    const userId = decodeJwt(ada.id_token).sub!;

    // 1,200 more sessions under the old key, each signed in to the app, so each owes a back-channel logout.
    const SEEDED = 1200;
    await seedSessions(env, app, userId, SEEDED);
    const operator = await operatorBrowser(env);
    await rotate(env, operator);
    const window = () => (env.sqlite.prepare(`select count(*) as n from "session" where "token" like 'seeded-%'`).get() as { n: number }).n;
    const owed = new Set(
      (env.sqlite.prepare(`select distinct "sessionId" from "oauthSessionClient"`).all() as { sessionId: string }[]).map((r) => r.sessionId),
    );
    expect(owed.size).toBeGreaterThan(SEEDED);

    // The request only takes the key out and records the work: nobody is signed out in it.
    const res = await operator.post("/operator/keys/retire", { kid: oldKid, reason: "Key in a public paste" });
    expect(res.status).toBe(303);
    expect(held).toHaveLength(1);
    expect(await kids(env)).not.toContain(oldKid);
    expect(window()).toBe(SEEDED);
    expect(env.deliveries).toHaveLength(0);
    const total = JSON.parse(retirements(env)[0]!.detail).sessions as number;
    expect(total).toBeGreaterThan(SEEDED);
    expect(await (await operator.fetch("/operator/keys")).text()).toContain(`Retiring <code>${oldKid}</code>: 0 of ${total} signed out`);

    // A drive dies part way through its first batch of sessions: after their logouts went out, before they were deleted.
    let sessionDeletes = 0;
    const crashing = new Proxy(adapter, {
      get(target, prop, receiver) {
        if (prop !== "deleteMany") return Reflect.get(target, prop, receiver);
        return async (q: Parameters<DBAdapter["deleteMany"]>[0]) => {
          if (q.model === "session" && ++sessionDeletes === 3) throw new Error("isolate gone");
          return target.deleteMany(q);
        };
      },
    });
    const startedAt = Date.now();
    await expect(driveRetirements(crashing, env.auth.security, { endSessions: env.auth.endSessions, bus, now: startedAt })).rejects.toThrow("isolate gone");
    // Two chunks of 50 are gone; the third chunk's logouts went out, its rows stayed. Sessions that owe no logout
    // (the operator's, signed in to no app) can land in any chunk, so the floor allows for every one of them.
    expect(await retirementProgress(adapter, env.auth.security)).toEqual([{ kid: oldKid, sessions: total, ended: 100, done: false }]);
    expect(env.deliveries.length).toBeGreaterThanOrEqual(3 * RETIRE_STEP_ROWS - (total - owed.size));
    const { leaseUntil } = env.sqlite.prepare(`select "leaseUntil" from "signingKeyRetirement"`).get() as { leaseUntil: number };
    expect(leaseUntil).toBeGreaterThan(startedAt + RETIRE_LEASE_MS / 2);

    // The announcement went to every workspace, once, before anyone was signed out.
    const orgs = (env.sqlite.prepare(`select "id" from "organization"`).all() as { id: string }[]).map((o) => o.id);
    const announced = published.filter((e) => e.type === "com.admetos.accounts.signing_key.retired");
    expect(announced.map((e) => e.orgid).sort()).toEqual([...orgs].sort());
    for (const e of announced) {
      expect(e.data).toEqual({ kid: oldKid });
      expect(e.subject).toBe(`urn:admetos:accounts:signing_key:${oldKid}`);
    }

    // Another drive while the dead one's lease runs leaves it alone; once it has run out, one resumes and finishes.
    expect(await driveRetirements(adapter, env.auth.security, { endSessions: env.auth.endSessions, bus, now: startedAt + RETIRE_LEASE_MS / 2 })).toEqual([]);
    expect(await driveRetirements(adapter, env.auth.security, { endSessions: env.auth.endSessions, bus, now: leaseUntil })).toEqual([oldKid]);
    expect(window()).toBe(0);
    // The request's own drive, run late, finds nothing left to do.
    for (const work of held.splice(0)) await work();

    // Every session owed one back-channel logout and got exactly one, the crashed batch included.
    const sids = env.deliveries.map((d) => decodeJwt(d.token).sid as string);
    expect(new Set(sids).size).toBe(sids.length);
    expect(new Set(sids)).toEqual(owed);
    expect(published.filter((e) => e.type === "com.admetos.accounts.signing_key.retired")).toHaveLength(orgs.length);
    expect(RETIRE_STEP_ROWS).toBe(50);

    const after = await operatorBrowser(env);
    expect(await (await after.fetch("/operator/keys")).text()).toContain(`Retired <code>${oldKid}</code>: ${total} of ${total} signed out`);
  }, 60_000);
});

describe("retiring a key within D1's queries per invocation", () => {
  it("finishes 1,200 sessions on a budget of seven queries, every drive moving on, through a drive that dies at the limit, one logout each", async () => {
    const published: EventEnvelope[] = [];
    const bus: BusPublisher = { publish: async (_org, events) => void published.push(...events) };
    const env = await setup({ later: () => undefined, bus });
    const app = await register(env, manifest());
    const ada = await signIn(env, app, "ada@example.com", FULL);
    const oldKid = kidOf(ada.id_token);
    const adapter = (await env.auth.$context).adapter;
    const security = env.auth.security;
    const SEEDED = 1200;
    await seedSessions(env, app, decodeJwt(ada.id_token).sub!, SEEDED);
    const operator = await operatorBrowser(env);
    await rotate(env, operator);
    const owed = new Set(
      (env.sqlite.prepare(`select distinct "sessionId" from "oauthSessionClient"`).all() as { sessionId: string }[]).map((r) => r.sessionId),
    );
    expect((await operator.post("/operator/keys/retire", { kid: oldKid, reason: "Key in a public paste" })).status).toBe(303);
    const total = JSON.parse(retirements(env)[0]!.detail).sessions as number;
    expect(total).toBeGreaterThan(SEEDED);

    /** Where the retirement stands: its row, the sessions left, the refresh tokens not yet revoked. */
    const where = () => ({
      ...(env.sqlite.prepare(`select "phase", "orgCursor", "finishedAt" from "signingKeyRetirement"`).get() as object),
      sessions: (env.sqlite.prepare(`select count(*) as n from "session"`).get() as { n: number }).n,
      live: (env.sqlite.prepare(`select count(*) as n from "oauthRefreshToken" where "revoked" is null`).get() as { n: number }).n,
    });
    /** One invocation: it fails every query past D1's limit, and the drive stops at `queryBudget`. */
    const invocation = (opts: { now?: number; endSessions?: (s: { id: string; userId: string }[]) => Promise<void>; spent?: number; queryBudget?: number } = {}) =>
      withQueryMeter(
        async () => {
          // Queries the invocation made before the drive: the budget counts them too.
          for (let i = 0; i < (opts.spent ?? 0); i++) await sql`select 1`.execute(security.db);
          const finished = await driveRetirements(adapter, security, {
            endSessions: opts.endSessions ?? env.auth.endSessions,
            bus,
            queryBudget: opts.queryBudget ?? 7,
            ...(opts.now !== undefined ? { now: opts.now } : {}),
          });
          return { finished, used: queryMeter()!.used() };
        },
        { limit: D1_QUERY_LIMIT },
      );

    // On a budget of seven, each drive takes exactly one step, a few queries, and hands the lease back.
    const drives: number[] = [];
    const seededLeft = () => (env.sqlite.prepare(`select count(*) as n from "session" where "token" like 'seeded-%'`).get() as { n: number }).n;
    while (seededLeft() > SEEDED - 150) {
      const before = where();
      const { finished, used } = await invocation();
      expect(finished).toEqual([]);
      expect(where()).not.toEqual(before);
      expect(used).toBeLessThanOrEqual(7 + RETIRE_STEP_QUERIES);
      drives.push(used);
    }
    expect(where()).toMatchObject({ phase: "sessions", finishedAt: null });
    const announced = () => published.filter((e) => e.type === "com.admetos.accounts.signing_key.retired");
    const orgs = (env.sqlite.prepare(`select "id" from "organization"`).all() as { id: string }[]).map((o) => o.id);
    expect(announced().map((e) => e.orgid).sort()).toEqual([...orgs].sort());

    // A drive reaches D1's limit right after its batch's logouts went out, before those sessions are deleted:
    // every query after that fails, the drive with it, and it keeps its lease.
    // The next step's batch: the first RETIRE_STEP_ROWS sessions in the window, by id. Session ids are
    // random, so where the sessions without an app sign-in (the operator's) fall changes from run to run;
    // a logout is owed for exactly the batch's sessions that have one.
    const { windowFrom, windowTo } = env.sqlite.prepare(`select "windowFrom", "windowTo" from "signingKeyRetirement"`).get() as { windowFrom: number; windowTo: number };
    const stamp = (v: string | number) => (typeof v === "number" ? v : Date.parse(v));
    const batch = (env.sqlite.prepare(`select "id", "createdAt", "expiresAt" from "session" order by "id"`).all() as { id: string; createdAt: string | number; expiresAt: string | number }[])
      .filter((s) => stamp(s.createdAt) <= Number(windowTo) && stamp(s.expiresAt) >= Number(windowFrom))
      .slice(0, RETIRE_STEP_ROWS);
    expect(batch).toHaveLength(RETIRE_STEP_ROWS);
    const owedNow = batch.filter((s) => owed.has(s.id)).map((s) => s.id);
    const sentBefore = env.deliveries.length;
    const left = where().sessions;
    const startedAt = Date.now();
    await expect(
      invocation({
        now: startedAt,
        endSessions: async (sessions) => {
          await env.auth.endSessions(sessions);
          for (;;) await sql`select 1`.execute(security.db);
        },
      }),
    ).rejects.toThrow(QUERY_LIMIT_MESSAGE);
    expect(env.deliveries.slice(sentBefore).map((d) => decodeJwt(d.token).sid as string).sort()).toEqual(owedNow.sort());
    expect(where().sessions).toBe(left);
    const { leaseUntil } = env.sqlite.prepare(`select "leaseUntil" from "signingKeyRetirement"`).get() as { leaseUntil: number };
    expect(leaseUntil).toBeGreaterThan(startedAt);
    expect((await invocation({ now: startedAt + 1000 })).finished).toEqual([]);
    expect(where().sessions).toBe(left);

    // Once the lease has run out the work goes on, and that batch's sessions end without a second logout.
    let at: number | undefined = leaseUntil;
    for (;;) {
      const before = where();
      const { finished, used } = await invocation(at !== undefined ? { now: at } : {});
      at = undefined;
      expect(where()).not.toEqual(before);
      expect(used).toBeLessThanOrEqual(7 + RETIRE_STEP_QUERIES);
      drives.push(used);
      if (finished.length) {
        expect(finished).toEqual([oldKid]);
        break;
      }
      expect(drives.length).toBeLessThan(100);
    }
    expect(where()).toMatchObject({ phase: "done", sessions: 0 });
    const sids = env.deliveries.map((d) => decodeJwt(d.token).sid as string);
    expect(new Set(sids).size).toBe(sids.length);
    expect(new Set(sids)).toEqual(owed);
    expect(announced()).toHaveLength(orgs.length);
    expect(await (await (await operatorBrowser(env)).fetch("/operator/keys")).text()).toContain(`Retired <code>${oldKid}</code>: ${total} of ${total} signed out`);
  }, 60_000);

  it("shares the budget with the rest of the invocation, and stops inside it", async () => {
    const env = await setup({ later: () => undefined });
    const app = await register(env, manifest());
    const ada = await signIn(env, app, "ada@example.com", FULL);
    const oldKid = kidOf(ada.id_token);
    // More sessions than one budget can end.
    await seedSessions(env, app, decodeJwt(ada.id_token).sub!, 4000);
    const operator = await operatorBrowser(env);
    await rotate(env, operator);
    expect((await operator.post("/operator/keys/retire", { kid: oldKid, reason: "test" })).status).toBe(303);
    const adapter = (await env.auth.$context).adapter;
    const security = env.auth.security;
    const row = () => env.sqlite.prepare(`select "phase", "orgCursor", "leaseUntil" from "signingKeyRetirement"`).get();
    const left = () => (env.sqlite.prepare(`select count(*) as n from "session"`).get() as { n: number }).n;
    // Only the query budget is under test: a drive also stops after RETIRE_DRIVE_MS of wall-clock time,
    // which a loaded machine can reach first, so that clock is set out of the way.
    const drive = (spent: number) =>
      withQueryMeter(
        async () => {
          for (let i = 0; i < spent; i++) await sql`select 1`.execute(security.db);
          expect(await driveRetirements(adapter, security, { endSessions: env.auth.endSessions, budgetMs: 10 * 60_000 })).toEqual([]);
          return queryMeter()!.used();
        },
        { limit: D1_QUERY_LIMIT },
      );

    // A request that already made 495 queries: the drive still takes its one step, then hands the lease back.
    const before = row();
    const used = await drive(495);
    expect(row()).not.toEqual(before);
    expect(row()).toMatchObject({ leaseUntil: null });
    expect(used).toBeLessThanOrEqual(RETIRE_QUERY_BUDGET + RETIRE_STEP_QUERIES);

    // A fresh invocation goes as far as the budget allows, and leaves D1's other 500 queries to the rest of it.
    const sessions = left();
    const fresh = await drive(0);
    expect(fresh).toBeGreaterThan(RETIRE_QUERY_BUDGET - RETIRE_STEP_QUERIES);
    expect(fresh).toBeLessThanOrEqual(RETIRE_QUERY_BUDGET);
    // Ending 50 sessions, each signed in to an app, takes well under a query a session.
    expect(sessions - left()).toBeGreaterThan(2000);
    expect(row()).toMatchObject({ phase: "sessions", leaseUntil: null });
  }, 60_000);
});
