import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCOUNTS_EVENT_DATA, ACCOUNTS_EVENT_TYPES, accountsUrn, type EventEnvelope } from "@admetos/contracts";
import type { BusPublisher, OutboxOrg } from "../src/outbox.js";
import { EXPORTS_MAX, eraseBlockers, type AccountExport } from "../src/rights.js";
import { runRetention } from "../src/retention.js";
import { Browser, ISSUER, consent, exchange, lastCode, manifest, org, person, register, setup, signUpThroughPages, startAuthorize, tokenRequest, type Env } from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const DAY = 24 * 3600 * 1000;

function recordingBus() {
  const sent: { org: OutboxOrg; events: EventEnvelope[] }[] = [];
  const bus: BusPublisher = {
    async publish(o, events) {
      sent.push({ org: o, events });
    },
  };
  return { bus, sent, events: () => sent.flatMap((s) => s.events) };
}

function count(env: Env, table: string, where = "1 = 1", ...args: unknown[]): number {
  return (env.sqlite.prepare(`select count(*) as n from "${table}" where ${where}`).get(...args) as { n: number }).n;
}

/** Ada signs up through the pages, makes the workspace acme (only she is in it) and connects Notes with offline access. */
async function adaWithApp() {
  const env = await setup();
  const app = await register(env, manifest());
  const browser = new Browser(env);
  const pending = await startAuthorize(app, { scopes: ["openid", "profile", "email", "offline_access", "org:read"] });
  const consentStep = await signUpThroughPages(env, browser, pending, { email: "ada@example.com", org: "acme" });
  const callback = new URL(await consent(browser, consentStep.url));
  const tokens = await exchange(env, app, callback.searchParams.get("code")!, pending.verifier);
  const userId = (env.sqlite.prepare(`select "id" from "user" where "email" = ?`).get("ada@example.com") as { id: string }).id;
  return { env, app, browser, tokens, userId };
}

async function download(browser: Browser): Promise<{ res: Response; data: AccountExport }> {
  const res = await browser.post("/account/export", {});
  return { res, data: res.status === 200 ? ((await res.clone().json()) as AccountExport) : (undefined as never) };
}

describe("downloading your data", () => {
  it("gives the person their profile, workspaces, sessions, apps and audit rows, and nothing secret", async () => {
    const { env, browser, userId } = await adaWithApp();
    const { res, data } = await download(browser);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="admetos-account-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(res.headers.get("cache-control")).toBe("no-store");

    expect(data).toMatchObject({ format: "admetos.account-export", version: 1 });
    expect(data.profile).toMatchObject({ id: userId, email: "ada@example.com", name: "Ada", emailVerified: true, twoFactorEnabled: false });
    expect(data.signIn).toEqual({ password: false, providers: [] });
    expect(data.memberships.map((m) => [m.personal, m.role])).toEqual([
      [true, "owner"],
      [false, "owner"],
    ]);
    expect(data.ownedWorkspaces.find((w) => w.slug === "acme")).toMatchObject({ members: 1, personal: false });
    expect(data.sessions).toHaveLength(1);
    expect(data.sessions[0]!.current).toBe(true);
    expect(data.connectedApps).toEqual([
      expect.objectContaining({ appId: "notes", name: "Notes", scopes: expect.arrayContaining(["openid", "offline_access"]), activeGrants: [expect.objectContaining({ scopes: expect.any(Array) })] }),
    ]);
    expect(data.audit.entries.map((e) => e.action)).toEqual(expect.arrayContaining(["sign_in", "organization.created"]));
    expect(data.audit.truncated).toBe(false);

    // No token, hash, code or secret of any kind.
    const text = JSON.stringify(data);
    const session = env.sqlite.prepare(`select "token" from "session" where "userId" = ?`).get(userId) as { token: string };
    expect(text).not.toContain(session.token);
    for (const row of env.sqlite.prepare(`select "token" from "oauthRefreshToken"`).all() as { token: string }[]) expect(text).not.toContain(row.token);
    expect(text).not.toMatch(/"(token|secret|privateKey|clientSecret|backupCodes|value|hash)"/);
    expect(typeof data.signIn.password).toBe("boolean");

    // Recorded once, without the content.
    expect(count(env, "auditLog", `"action" = 'account.exported' and "userId" = ?`, userId)).toBe(1);
  });

  it("counts late owners, protects large workspaces and returns a password flag without the hash", async () => {
    const { env, browser, userId } = await adaWithApp();
    const sql = env.sqlite;
    const { id } = sql.prepare("select id from organization where slug='acme'").get() as { id: string };
    const now = Date.now();
    sql.prepare(`insert into account (id, accountId, providerId, userId, password, createdAt, updatedAt)
      values ('credential', ?, 'credential', ?, 'fixture-private-digest', ?, ?)`).run(userId, userId, now, now);
    const user = sql.prepare(`insert into user (id,name,email,emailVerified,createdAt,updatedAt)
      values (?, 'fixture-peer', ?, 1, ?, ?)`);
    const member = sql.prepare(`insert into member (id, organizationId, userId, role, createdAt)
      values (?, ?, ?, 'member', ?)`);
    for (let i = 1; i <= 300; i++) {
      const peer = "peer-" + String(i).padStart(3, "0");
      user.run(peer, peer + "@example.org", now, now);
      member.run("m-" + peer, id, peer, now);
    }
    const blockers = () => eraseBlockers(env.auth.security.db, userId);
    expect(await blockers()).toMatchObject([{ slug: "acme" }]);
    sql.prepare("update member set role='admin, owner' where userId='peer-300'").run();
    expect(await blockers()).toEqual([]);
    const { data } = await download(browser);
    expect(data.signIn.password).toBe(true);
    expect(data.ownedWorkspaces.find(w => w.slug === "acme")?.members).toBe(301);
    expect(JSON.stringify(data)).not.toMatch(/fixture-private-digest|fixture-peer|peer-300/);
  });

  it("leaves out other people: names, addresses and the addresses they acted from", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const memberRow = env.sqlite.prepare(`select "id" from "member" where "userId" = ? and "organizationId" = ?`).get(acme.member.id, acme.id) as { id: string };
    await acme.owner.browser.fetch("/orgs/acme/members/role", {
      method: "POST",
      headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" },
      body: new URLSearchParams({ member: memberRow.id, role: "admin" }).toString(),
    });
    const { data } = await download(acme.member.browser);
    const text = JSON.stringify(data);
    expect(text).not.toContain(acme.owner.email);
    expect(text).not.toContain("203.0.113.9");
    // The row about them is there, by id.
    expect(data.audit.entries.find((e) => e.action === "member.role_changed")).toMatchObject({ actorId: acme.owner.id, ip: null });
    // A workspace they do not own lists no members or apps.
    expect(data.ownedWorkspaces.map((w) => w.slug)).not.toContain("acme");
  });

  it("is a same-origin post, for the signed-in, and limited", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    expect((await ada.browser.fetch("/account/export", { method: "POST", headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await new Browser(env).post("/account/export", {})).status).toBe(303);
    for (let i = 0; i < EXPORTS_MAX; i++) expect((await ada.browser.post("/account/export", {})).status).toBe(200);
    expect((await ada.browser.post("/account/export", {})).status).toBe(429);
    expect(count(env, "auditLog", `"action" = 'account.exported'`)).toBe(EXPORTS_MAX);
  });
});

describe("deleting your account", () => {
  it("waits while the person is the only owner of a workspace others are in", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const page = await (await acme.owner.browser.fetch("/")).text();
    expect(page).toContain(`First make someone else an owner of <a href="/orgs/acme">ACME</a>, or delete it.`);
    expect(page).not.toContain('action="/account/delete"');
    const refused = await acme.owner.browser.post("/account/delete", {});
    expect(refused.status).toBe(409);
    const refusedHtml = await refused.text();
    expect(refusedHtml).toContain("You&#39;re the only owner of ACME. Make someone else an owner, or delete it, first.");
    // The page opens the disclosure the error is about, and no other.
    expect(refusedHtml).toContain("<details open><summary>Delete account</summary>");
    expect(refusedHtml).toContain("<details><summary>Create a workspace</summary>");
    expect(env.mail.filter((m) => m.tag === "delete-account-code")).toHaveLength(0);

    // A member of the same workspace is not held up by it.
    expect(await (await acme.member.browser.fetch("/")).text()).toContain('action="/account/delete"');

    // With a second owner it goes ahead.
    const memberRow = env.sqlite.prepare(`select "id" from "member" where "userId" = ? and "organizationId" = ?`).get(acme.member.id, acme.id) as { id: string };
    await acme.owner.browser.post("/orgs/acme/members/role", { member: memberRow.id, role: "owner" });
    expect((await acme.owner.browser.post("/account/delete", {})).status).toBe(200);
  });

  it("needs a fresh emailed code, used once, five tries at most", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    // No code asked for: nothing to confirm with.
    const early = await ada.browser.post("/account/delete/confirm", { code: "123456" });
    expect(early.status).toBe(400);
    expect(await early.text()).toContain("That code has expired. Send a new one.");

    const asked = await ada.browser.post("/account/delete", {});
    expect(asked.status).toBe(200);
    const html = await asked.text();
    expect(html).toContain("<h1>Delete your account</h1>");
    expect(html).toContain("Enter the code we sent to <strong>ada@example.com</strong>");
    const mail = env.mail.find((m) => m.tag === "delete-account-code")!;
    expect(mail).toMatchObject({ to: "ada@example.com" });
    expect(mail.text).toContain("Enter it to delete your Admetos account.");
    const code = lastCode(env, "ada@example.com");
    // Only its hash is stored.
    expect(JSON.stringify(env.sqlite.prepare(`select * from "verification"`).all())).not.toContain(code);

    // Asking again inside the minute sends nothing; the first code still works. Resending says to wait.
    await ada.browser.post("/account/delete", {});
    expect(env.mail.filter((m) => m.tag === "delete-account-code")).toHaveLength(1);
    expect((await ada.browser.post("/account/delete", { resend: "1" })).status).toBe(429);

    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) {
      const res = await ada.browser.post("/account/delete/confirm", { code: wrong });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("That code isn&#39;t right");
    }
    const spent = await ada.browser.post("/account/delete/confirm", { code: wrong });
    expect(spent.status).toBe(429);
    expect(await spent.text()).toContain("Too many tries. Send a new code.");
    // The right code no longer works once five were wrong.
    expect((await ada.browser.post("/account/delete/confirm", { code })).status).toBe(400);
    expect(count(env, "user", `"id" = ?`, ada.id)).toBe(1);
    // Cross-site posts never reach it.
    expect((await ada.browser.fetch("/account/delete/confirm", { method: "POST", headers: { origin: "https://evil.example" } })).status).toBe(403);
  });

  it("ends every session and grant, leaves every workspace with member.removed, publishes person.erased, and deletes the person", async () => {
    const { env, app, browser, tokens, userId } = await adaWithApp();
    const acmeId = (env.sqlite.prepare(`select "id" from "organization" where "slug" = 'acme'`).get() as { id: string }).id;
    const personal = env.sqlite.prepare(`select o."id", o."slug", o."name" from "organization" o join "member" m on m."organizationId" = o."id" where m."userId" = ? and o."metadata" like '%personal%'`).get(userId) as {
      id: string;
      slug: string;
      name: string;
    };
    expect(personal.name).toBe("Ada's workspace");
    // Bo shares a third workspace with her, owned by Bo.
    const bo = await person(env, "bo@example.com");
    const beta = await env.auth.api.createOrganization({ headers: bo.headers, body: { name: "Beta", slug: "beta" } });
    await env.auth.api.addMember({ body: { userId, organizationId: beta!.id, role: "admin" } });
    // A second device of hers.
    await (await env.auth.$context).internalAdapter.createSession(userId);
    expect(count(env, "session", `"userId" = ?`, userId)).toBe(2);
    env.deliveries.length = 0;
    const ip = "198.51.100.7";
    expect(count(env, "auditLog", `"actorId" = ? and "ip" is not null`, userId)).toBeGreaterThan(0);
    // Drain what is already queued, so the bus below sees only the erase.
    await env.auth.security.outbox.drain(recordingBus().bus);

    await browser.post("/account/delete", {});
    const done = await browser.fetch("/account/delete/confirm", {
      method: "POST",
      headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip },
      body: new URLSearchParams({ code: lastCode(env, "ada@example.com") }).toString(),
    });
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("<h1>Account deleted</h1>");
    // The session cookie is cleared, and the session behind it is gone anyway.
    expect(done.headers.getSetCookie().some((c) => /session_token=;/.test(c) || /Max-Age=0/i.test(c))).toBe(true);
    expect((await browser.fetch("/")).status).toBe(302);

    // Nothing of hers is left that grants access, or holds her address.
    expect(count(env, "user", `"id" = ?`, userId)).toBe(0);
    for (const table of ["session", "account", "member", "oauthRefreshToken", "oauthAccessToken", "oauthConsent", "oauthSessionClient", "twoFactor"]) {
      expect(count(env, table, `"userId" = ?`, userId), table).toBe(0);
    }
    expect(count(env, "verification", `"identifier" like ? or "value" = ?`, "%ada@example.com", userId)).toBe(0);
    expect(count(env, "rateLimitHit", `"key" like ?`, "%ada@example.com")).toBe(0);
    // Every app that had tokens in her sessions heard about it.
    expect(env.deliveries.map((d) => d.uri)).toContain("https://notes.example.com/backchannel-logout");
    const refreshed = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string }));
    expect(refreshed.status).toBe(400);

    // Audit rows about her stay, by id, without an address.
    const rows = env.sqlite.prepare(`select * from "auditLog" where "userId" = ? or "actorId" = ?`).all(userId, userId) as { action: string; ip: string | null }[];
    expect(rows.length).toBeGreaterThan(3);
    expect(rows.every((r) => r.ip === null)).toBe(true);
    expect(rows.map((r) => r.action)).toContain("account.erased");
    expect(JSON.stringify(env.sqlite.prepare(`select * from "auditLog"`).all())).not.toContain("ada@example.com");

    // The events: in every workspace, member.removed (left) then person.erased; where nobody is left, organization.deleted.
    const recorded = recordingBus();
    await env.auth.security.outbox.drain(recorded.bus);
    const byOrg = new Map<string, string[]>();
    for (const e of recorded.events()) byOrg.set(e.orgid, [...(byOrg.get(e.orgid) ?? []), e.type]);
    const alone = [ACCOUNTS_EVENT_TYPES.memberRemoved, ACCOUNTS_EVENT_TYPES.personErased, ACCOUNTS_EVENT_TYPES.organizationDeleted];
    expect(byOrg.get(personal.id)).toEqual(alone);
    expect(byOrg.get(acmeId)).toEqual(alone);
    expect(byOrg.get(beta!.id)).toEqual([ACCOUNTS_EVENT_TYPES.memberRemoved, ACCOUNTS_EVENT_TYPES.personErased]);
    for (const e of recorded.events()) {
      expect(ACCOUNTS_EVENT_DATA[e.type as keyof typeof ACCOUNTS_EVENT_DATA].parse(e.data)).toBeTruthy();
      if (e.type === ACCOUNTS_EVENT_TYPES.personErased) {
        expect(e.subject).toBe(accountsUrn("person", userId));
        expect(e.data).toEqual({ org: e.orgid, userId, by: userId, membershipVersion: expect.any(Number) });
        // Erasure is the newest change to the membership in that workspace, so a product applies it after member.removed.
        const removed = recorded.events().find((r) => r.orgid === e.orgid && r.type === ACCOUNTS_EVENT_TYPES.memberRemoved);
        if (removed) expect((e.data as { membershipVersion: number }).membershipVersion).toBeGreaterThan((removed.data as { membershipVersion: number }).membershipVersion);
      }
      if (e.type === ACCOUNTS_EVENT_TYPES.memberRemoved) expect(e.data).toMatchObject({ userId, reason: "left", by: userId, membershipVersion: expect.any(Number) });
    }
    expect(JSON.stringify(recorded.sent)).not.toContain("ada@example.com");
    expect(JSON.stringify(recorded.sent)).not.toContain("Ada's");
    // Her personal workspace no longer carries her name, even on its outgoing events.
    expect(recorded.sent.find((s) => s.org.id === personal.id)!.org.name).toBe("Personal workspace");
    // Bo and Beta are untouched.
    expect(count(env, "member", `"organizationId" = ?`, beta!.id)).toBe(1);
    expect((await bo.browser.fetch("/orgs/beta")).status).toBe(200);

    // The empty workspaces stay until their events are sent (they have been), then retention deletes them.
    expect(count(env, "organization", `"id" in (?, ?)`, personal.id, acmeId)).toBe(2);
    expect(count(env, "appInstallation", `"organizationId" in (?, ?)`, personal.id, acmeId)).toBe(0);
    const pruned = await runRetention((await env.auth.$context).adapter, env.auth.security);
    expect(pruned.workspaces).toBe(2);
    expect(count(env, "organization", `"id" in (?, ?)`, personal.id, acmeId)).toBe(0);
    expect(count(env, "organization", `"id" = ?`, beta!.id)).toBe(1);
  });

  it("keeps an emptied workspace while its events wait for the bus, for a week at most", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    const personalId = (env.sqlite.prepare(`select "organizationId" as id from "member" where "userId" = ?`).get(ada.id) as { id: string }).id;
    await env.auth.api.eraseAccount({ body: { userId: ada.id } });
    const db = (await env.auth.$context).adapter;
    expect((await runRetention(db, env.auth.security)).workspaces).toBe(0);
    expect(count(env, "organization", `"id" = ?`, personalId)).toBe(1);
    expect((await runRetention(db, env.auth.security, {}, Date.now() + 8 * DAY)).workspaces).toBe(1);
    expect(count(env, "organization", `"id" = ?`, personalId)).toBe(0);
    expect(count(env, "auditLog", `"action" = 'organization.deleted' and "organizationId" = ? and "actorType" = 'system'`, personalId)).toBe(1);
  });

  it("refuses the server-only erase while the person would leave a workspace without an owner", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    await expect(env.auth.api.eraseAccount({ body: { userId: acme.owner.id } })).rejects.toMatchObject({ body: expect.objectContaining({ blockers: [{ slug: "acme", name: "ACME" }] }) });
    expect(count(env, "user", `"id" = ?`, acme.owner.id)).toBe(1);
    expect(count(env, "eventOutbox", `"envelope" like ?`, "%person.erased%")).toBe(0);
    // It has no HTTP route.
    expect((await acme.owner.browser.fetch("/erase-account", { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: JSON.stringify({ userId: acme.owner.id }) })).status).toBe(404);
  });
});

describe("retention", () => {
  function insertAudit(env: Env, at: number, id: string) {
    env.sqlite
      .prepare(`insert into "auditLog" ("id", "at", "actorType", "actorId", "action", "outcome", "ip") values (?, ?, 'system', 'accounts', 'sign_in', 'success', '192.0.2.1')`)
      .run(id, at);
  }

  it("prunes expired codes and sessions, old sent events and audit rows past the window, a batch at a time, idempotently", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    const now = Date.now();
    const db = (await env.auth.$context).adapter;
    // Expired: three verification rows and one session; one live of each stays.
    const internal = (await env.auth.$context).internalAdapter;
    for (const i of [1, 2, 3]) await internal.createVerificationValue({ identifier: `old-${i}`, value: "x", expiresAt: new Date(now - 1000) });
    await internal.createVerificationValue({ identifier: "live", value: "x", expiresAt: new Date(now + 60_000) });
    env.sqlite.prepare(`update "session" set "expiresAt" = ? where "userId" = ?`).run(new Date(now - 1000).toISOString(), ada.id);
    // Old sent events, a recent sent one and an unsent old one.
    const outbox = env.auth.security.outbox;
    const o = { id: "org_x", slug: "x", name: "X" };
    for (let i = 0; i < 3; i++) await outbox.enqueue(o, ACCOUNTS_EVENT_TYPES.organizationDeleted, accountsUrn("organization", "org_x"), { org: "org_x", by: "usr_1" });
    const ids = (env.sqlite.prepare(`select "id" from "eventOutbox" order by "id"`).all() as { id: string }[]).map((r) => r.id);
    env.sqlite.prepare(`update "eventOutbox" set "sentAt" = ? where "id" in (?, ?)`).run(now - 10 * DAY, ids[0], ids[1]);
    // Audit rows: two past 400 days, one between 365 and 400, and every recent one.
    insertAudit(env, now - 500 * DAY, "aud_old1");
    insertAudit(env, now - 450 * DAY, "aud_old2");
    insertAudit(env, now - 380 * DAY, "aud_kept");
    const audits = count(env, "auditLog");

    const first = await runRetention(db, env.auth.security, { batch: 1 }, now);
    expect(first).toMatchObject({ verifications: 1, sessions: 1, outbox: 1, audit: 1 });
    // Running again picks up where the last run stopped, never past the window.
    let total = first;
    for (let i = 0; i < 5; i++) {
      const r = await runRetention(db, env.auth.security, { batch: 1 }, now);
      total = { ...total, verifications: total.verifications + r.verifications, outbox: total.outbox + r.outbox, audit: total.audit + r.audit };
    }
    expect(total).toMatchObject({ verifications: 3, outbox: 2, audit: 2 });
    expect(await runRetention(db, env.auth.security, {}, now)).toMatchObject({ verifications: 0, sessions: 0, outbox: 0, audit: 0, workspaces: 0 });
    expect(count(env, "verification", `"identifier" = 'live'`)).toBe(1);
    expect(count(env, "eventOutbox")).toBe(1);
    expect(count(env, "eventOutbox", `"sentAt" is null`)).toBe(1);
    expect(count(env, "auditLog")).toBe(audits - 2);
    expect(count(env, "auditLog", `"id" = 'aud_kept'`)).toBe(1);

    // A shorter window is honoured down to the floor of 365 days, never below it.
    expect((await runRetention(db, env.auth.security, { auditRetentionDays: 30 }, now)).audit).toBe(1);
    expect(count(env, "auditLog", `"id" = 'aud_kept'`)).toBe(0);
    insertAudit(env, now - 100 * DAY, "aud_young");
    expect((await runRetention(db, env.auth.security, { auditRetentionDays: 30 }, now)).audit).toBe(0);
    expect(count(env, "auditLog", `"id" = 'aud_young'`)).toBe(1);
  });

  it("keeps the audit log append-only except for clearing an IP and deleting rows a year old", async () => {
    const env = await setup();
    insertAudit(env, Date.now() - 10 * DAY, "aud_recent");
    insertAudit(env, Date.now() - 400 * DAY, "aud_ancient");
    const update = (set: string, id: string) => env.sqlite.prepare(`update "auditLog" set ${set} where "id" = ?`).run(id);
    expect(() => update(`"ip" = '10.0.0.1'`, "aud_recent")).toThrow(/append-only/);
    expect(() => update(`"ip" = null, "actorId" = 'someone'`, "aud_recent")).toThrow(/append-only/);
    expect(() => update(`"at" = 0`, "aud_ancient")).toThrow(/append-only/);
    update(`"ip" = null`, "aud_recent");
    expect(env.sqlite.prepare(`select "ip" from "auditLog" where "id" = 'aud_recent'`).get()).toEqual({ ip: null });
    expect(() => env.sqlite.prepare(`delete from "auditLog" where "id" = 'aud_recent'`).run()).toThrow(/append-only/);
    env.sqlite.prepare(`delete from "auditLog" where "id" = 'aud_ancient'`).run();
    expect(count(env, "auditLog", `"id" = 'aud_ancient'`)).toBe(0);
  });
});
