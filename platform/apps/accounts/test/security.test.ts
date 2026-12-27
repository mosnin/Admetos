import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteDialect } from "kysely";
import { decodeJwt } from "jose";
import { ACCOUNTS_EVENT_DATA, ACCOUNTS_EVENT_TYPES, AGENT_TOKEN_GRANT, BILLING_AUDIENCE, BILLING_SCOPES, EVENTS_AUDIENCE, RESEARCH_AUDIENCE, accountsUrn, type EventEnvelope } from "@admetos/contracts";
import { setAgentStatus } from "../src/agents.js";
import { installFirstPartyApp } from "../src/clients.js";
import { install, installationGrant } from "../src/installations.js";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/auth.js";
import { recordingMailer } from "../src/mailer.js";
import type { BusPublisher, OutboxOrg } from "../src/outbox.js";
import { GUESSES_PER_ACCOUNT, GUESSES_PER_IP } from "../src/security.js";
import {
  Browser,
  cheapPasswordHasher,
  ISSUER,
  appAudience,
  consent,
  exchange,
  location,
  manifest,
  operatorBrowser,
  org,
  person,
  register,
  setup,
  signInWithCode,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  totp,
  verifier,
  type Env,
} from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function useClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
  return (seconds: number) => vi.setSystemTime(new Date(Date.now() + seconds * 1000));
}

/** A form post from one network address. */
function postFrom(browser: Browser, ip: string, path: string, form: Record<string, string>) {
  return browser.fetch(path, {
    method: "POST",
    headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip },
    body: new URLSearchParams(form).toString(),
  });
}

function auditRows(env: Env, where = "1 = 1", ...args: unknown[]) {
  return env.sqlite.prepare(`select * from "auditLog" where ${where} order by "seq"`).all(...args) as Record<string, unknown>[];
}

/** A bus that keeps what it is sent. */
function recordingBus() {
  const sent: { org: OutboxOrg; events: EventEnvelope[] }[] = [];
  const bus: BusPublisher = {
    async publish(org, events) {
      sent.push({ org, events });
    },
  };
  return { bus, sent, events: () => sent.flatMap((s) => s.events) };
}

/** A second Worker isolate: its own Better Auth and app, over the same database. */
function secondIsolate(env: Env) {
  const mailer = recordingMailer();
  const auth = createAuth(
    { ISSUER, BETTER_AUTH_SECRET: "test-only-secret-not-for-production-use-000", OPERATOR_USER_IDS: "" },
    { dialect: new SqliteDialect({ database: env.sqlite }), mailer, breachedPasswordCheck: false },
  );
  return { ...env, app: createApp(auth, ISSUER, { mailer, forgotFloorMs: 0 }) };
}

describe("password guessing", () => {
  it("counts wrong current passwords on the account page against the same limit, and has no JSON way around it", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const ada = await person(env, "ada@example.com");
    for (let i = 0; i < GUESSES_PER_ACCOUNT; i++) {
      const res = await postFrom(ada.browser, "198.51.100.9", "/password", { currentPassword: `wrong guess ${i}`, password: "a brand new passphrase" });
      expect(res.status).toBe(400);
    }
    // Locked, even with the right password, and on the two-step setup's password prompt too.
    expect((await postFrom(ada.browser, "198.51.100.10", "/password", { currentPassword: "correct horse battery", password: "a brand new passphrase" })).status).toBe(429);
    expect((await postFrom(ada.browser, "198.51.100.10", "/two-step/setup", { password: "correct horse battery" })).status).toBe(429);
    // Signing in is locked the same way: the account page does not hand out extra guesses.
    expect((await postFrom(new Browser(env), "198.51.100.11", "/login/password", { email: ada.email, password: "correct horse battery" })).status).toBe(429);
    expect(auditRows(env, `"action" = 'sign_in.failed' and "userId" = ?`, ada.id)).toHaveLength(GUESSES_PER_ACCOUNT);
    // Better Auth's own endpoint is not reachable over HTTP.
    const json = await ada.browser.fetch("/change-password", {
      method: "POST",
      headers: { origin: ISSUER, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "guess", newPassword: "a brand new passphrase" }),
    });
    expect(json.status).toBe(404);
  });

  it("counts a wrong password when turning on two-step verification", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const ada = await person(env, "ada@example.com");
    for (let i = 0; i < GUESSES_PER_ACCOUNT; i++) {
      expect((await postFrom(ada.browser, "198.51.100.9", "/two-step/setup", { password: `wrong guess ${i}` })).status).toBe(400);
    }
    expect((await postFrom(ada.browser, "198.51.100.9", "/two-step/setup", { password: "correct horse battery" })).status).toBe(429);
  });

  it("locks an account after ten wrong passwords, across isolates, with the same page as an address without an account", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const ada = await person(env, "ada@example.com");
    const attacker = new Browser(env);
    for (let i = 0; i < GUESSES_PER_ACCOUNT; i++) {
      // Different addresses each time, so only the account limit is reached.
      expect((await postFrom(attacker, `198.51.100.${i}`, "/login/password", { email: ada.email, password: `wrong guess ${i}` })).status).toBe(401);
    }
    const locked = await postFrom(attacker, "198.51.100.200", "/login/password", { email: ada.email, password: "correct horse battery" });
    expect(locked.status).toBe(429);
    const lockedPage = await locked.text();

    // Another isolate sees the same count: it is in D1, not in memory.
    const other = secondIsolate(env);
    expect((await postFrom(new Browser(other), "198.51.100.201", "/login/password", { email: "ADA@example.com", password: "correct horse battery" })).status).toBe(429);

    // An address without an account is limited the same way and gets the same page.
    for (let i = 0; i < GUESSES_PER_ACCOUNT; i++) {
      expect((await postFrom(attacker, `203.0.113.${i}`, "/login/password", { email: "nobody@example.com", password: `wrong guess ${i}` })).status).toBe(401);
    }
    const nobody = await postFrom(attacker, "203.0.113.200", "/login/password", { email: "nobody@example.com", password: "anything at all" });
    expect(nobody.status).toBe(429);
    expect(await nobody.text()).toBe(lockedPage);

    // Every failure and the lockout are in the audit log; the account's are on it, the unknown address's on nobody.
    const failed = auditRows(env, `"action" = 'sign_in.failed' and "userId" = ?`, ada.id);
    expect(failed).toHaveLength(GUESSES_PER_ACCOUNT);
    expect(failed[0]).toMatchObject({ actorType: "user", outcome: "failure", ip: "198.51.100.0", detail: JSON.stringify({ kind: "password" }) });
    expect(auditRows(env, `"action" = 'sign_in.locked' and "userId" = ?`, ada.id)).toHaveLength(2);
    expect(auditRows(env, `"action" = 'sign_in.failed' and "actorType" = 'anonymous'`)).toHaveLength(GUESSES_PER_ACCOUNT);
    // No row holds a password.
    expect(JSON.stringify(auditRows(env))).not.toMatch(/wrong guess|correct horse/);
  });

  it("limits one network address across many accounts, and lifts after fifteen minutes", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const tick = useClock();
    const ada = await person(env, "ada@example.com");
    const attacker = new Browser(env);
    for (let i = 0; i < GUESSES_PER_IP; i++) {
      expect((await postFrom(attacker, "192.0.2.7", "/login/password", { email: `user${i}@example.com`, password: "a guess at it" })).status).toBe(401);
    }
    expect((await postFrom(attacker, "192.0.2.7", "/login/password", { email: ada.email, password: "correct horse battery" })).status).toBe(429);
    // From elsewhere, Ada signs in.
    expect((await postFrom(new Browser(env), "192.0.2.8", "/login/password", { email: ada.email, password: "correct horse battery" })).status).toBe(303);
    // A sliding window: the oldest failures leave it after fifteen minutes.
    tick(15 * 60 + 1);
    expect((await postFrom(new Browser(env), "192.0.2.7", "/login/password", { email: ada.email, password: "correct horse battery" })).status).toBe(303);
    expect(auditRows(env, `"action" = 'sign_in' and "userId" = ?`, ada.id).map((r) => r.detail)).toEqual(
      expect.arrayContaining([JSON.stringify({ method: "password" })]),
    );
  });

  it("closes Better Auth's JSON password sign-in, which would skip the limits", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    await person(env, "ada@example.com");
    const res = await env.app.request(`${ISSUER}/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ISSUER },
      body: JSON.stringify({ email: "ada@example.com", password: "correct horse battery" }),
    });
    expect(res.status).toBe(404);
  });
});

describe("code and two-step guessing", () => {
  it("limits wrong sign-in codes per address, past the five tries of one code", async () => {
    const env = await setup();
    const tick = useClock();
    const browser = new Browser(env);
    // Two codes, five wrong tries each, ten failures on the address.
    for (let round = 0; round < 2; round++) {
      expect((await postFrom(browser, `198.51.100.${round}`, "/login", { email: "ada@example.com" })).status).toBe(200);
      for (let i = 0; i < 5; i++) {
        const res = await postFrom(browser, `198.51.100.${round}`, "/login/code", { email: "ada@example.com", code: "000000" });
        expect([400, 429]).toContain(res.status);
      }
      tick(61);
    }
    await postFrom(browser, "198.51.100.9", "/login", { email: "ada@example.com" });
    const code = /^(\d{6})\n/.exec([...env.mail].reverse().find((m) => m.to === "ada@example.com")!.text)![1]!;
    expect((await postFrom(browser, "198.51.100.9", "/login/code", { email: "ada@example.com", code })).status).toBe(429);
  });

  it("limits authenticator and backup codes per account, across sign-ins", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    // Turn two-step verification on through the account page.
    const setupPage = await ada.browser.post("/two-step/setup", { password: "correct horse battery" });
    const html = await setupPage.text();
    const key = /id="totp-key">([^<]+)</.exec(html)![1]!;
    const uri = /id="totp-uri">([^<]+)</.exec(html)![1]!.replace(/&amp;/g, "&");
    const confirmed = await ada.browser.post("/two-step/confirm", { uri, code: totp(key) });
    expect(confirmed.status).toBe(200);
    const backup = [...(await confirmed.text()).matchAll(/<li><code>([^<]+)<\/code><\/li>/g)].map((m) => m[1]!);
    expect(auditRows(env, `"action" = 'two_factor.enabled' and "userId" = ?`, ada.id)).toHaveLength(1);

    const wrong = totp(key) === "000000" ? "111111" : "000000";
    // Two challenges, five wrong codes each (Better Auth ends a challenge after five).
    for (let round = 0; round < 2; round++) {
      const b = new Browser(env);
      expect((await postFrom(b, `198.51.100.${round}`, "/login/password", { email: ada.email, password: "correct horse battery" })).status).toBe(200);
      for (let i = 0; i < 5; i++) await postFrom(b, `198.51.100.${round}`, "/login/two-factor", { code: wrong });
    }
    const b = new Browser(env);
    expect((await postFrom(b, "198.51.100.50", "/login/password", { email: ada.email, password: "correct horse battery" })).status).toBe(200);
    expect((await postFrom(b, "198.51.100.50", "/login/two-factor", { code: totp(key) })).status).toBe(429);
    expect((await postFrom(b, "198.51.100.50", "/login/two-factor", { backupCode: backup[0]! })).status).toBe(429);
    expect(auditRows(env, `"action" = 'sign_in.failed' and "userId" = ? and "detail" like '%two-step%'`, ada.id)).toHaveLength(10);
  });

  it("limits wrong reset codes per address, the same for an address without an account", async () => {
    const env = await setup();
    await person(env, "ada@example.com");
    const pages: string[] = [];
    for (const email of ["ada@example.com", "nobody@example.com"]) {
      const browser = new Browser(env);
      for (let i = 0; i < GUESSES_PER_ACCOUNT; i++) {
        expect((await postFrom(browser, `198.51.100.${i}`, "/reset", { email, code: "000000", password: "a new long password" })).status).toBeLessThan(430);
      }
      const res = await postFrom(browser, "198.51.100.99", "/reset", { email, code: "123456", password: "a new long password" });
      expect(res.status).toBe(429);
      pages.push(await res.text());
    }
    expect(pages[0]).toBe(pages[1]);
  });
});

describe("the audit log", () => {
  it("stores a bounded set of distinct events together or refuses the group", async () => {
    const env = await setup();
    const audit = env.auth.security.audit;
    const inputs = Array.from({ length: 8 }, (_, i) => ({
      actorType: "agent" as const, actorId: "synthetic-" + i,
      action: "token.exchanged" as const, target: "product-" + i,
    }));
    await expect(audit.recordBatch([])).rejects.toThrow();
    await expect(audit.recordBatch([...inputs, inputs[0]!])).rejects.toThrow();
    const rows = () => auditRows(env, `action='token.exchanged'`);
    expect(rows()).toEqual([]);
    await audit.recordBatch(inputs);
    const events = rows();
    expect(events).toMatchObject(inputs);
    expect(new Set(events.map(e => e.id)).size).toBe(8);
    expect(new Set(events.map(e => e.at)).size).toBe(1);
    env.sqlite.exec(`create trigger test_partial before insert on auditLog when new.target='product-3'
      begin select raise(ignore); end;`);
    await expect(audit.recordBatch(inputs)).rejects.toThrow("Incomplete audit group");
  });


  it("refuses every change to a row and every deletion", async () => {
    const env = await setup();
    await signInWithCode(env, new Browser(env), "ada@example.com");
    const [row] = auditRows(env, `"action" = 'sign_in'`);
    expect(row).toMatchObject({ actorType: "user", outcome: "success", detail: JSON.stringify({ method: "code" }) });
    expect(() => env.sqlite.prepare(`update "auditLog" set "action" = 'nothing' where "seq" = ?`).run(row!.seq)).toThrow(/append-only/);
    expect(() => env.sqlite.prepare(`delete from "auditLog" where "seq" = ?`).run(row!.seq)).toThrow(/append-only/);
    expect(() => env.sqlite.prepare(`delete from "auditLog"`).run()).toThrow(/append-only/);
    expect(auditRows(env, `"seq" = ?`, row!.seq)[0]).toEqual(row);
  });

  it("shows a workspace's entries to its owners and admins only, members by name", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const page = await acme.owner.browser.fetch("/orgs/acme/audit");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<h1 class="ui-vt">Audit</h1>');
    expect(html).toContain("Workspace created");
    // The owner's page links to it; a member's does not, and a member is refused.
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).toContain('href="/orgs/acme/audit"');
    expect(await (await acme.member.browser.fetch("/orgs/acme")).text()).not.toContain("/audit");
    expect((await acme.member.browser.fetch("/orgs/acme/audit")).status).toBe(403);
    // Someone outside gets what the org page gives them.
    const outsider = await person(env, "eve@example.com");
    expect((await outsider.browser.fetch("/orgs/acme/audit")).status).toBe(403);
    // People by name, never an internal id; addresses are kept but not shown.
    const memberRow = env.sqlite.prepare(`select "id" from "member" where "userId" = ? and "organizationId" = ?`).get(acme.member.id, acme.id) as { id: string };
    await acme.owner.browser.post("/orgs/acme/members/role", { member: memberRow.id, role: "admin" });
    const after = await (await acme.owner.browser.fetch("/orgs/acme/audit")).text();
    expect(after).toContain('<span class="ui-row-title">Role changed member</span>');
    // Filtered to people, sign-ins drop out; filtered to sign-in, the role change does.
    expect(await (await acme.owner.browser.fetch("/orgs/acme/audit?kind=people")).text()).toContain("Role changed member");
    expect(await (await acme.owner.browser.fetch("/orgs/acme/audit?kind=sign-in")).text()).not.toContain("Role changed member");
    expect(after).not.toMatch(/(mem|org|usr)_[A-Za-z0-9]/);
    expect(html).not.toContain("unknown");
  });

  it("shows a personal workspace's owner their own sign-ins", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    const slug = (env.sqlite.prepare(`select o."slug" from "organization" o join "member" m on m."organizationId" = o."id" where m."userId" = ?`).get(ada.id) as { slug: string }).slug;
    await postFrom(new Browser(env), "198.51.100.1", "/login/password", { email: ada.email, password: "not my password" });
    const html = await (await ada.browser.fetch(`/orgs/${slug}/audit`)).text();
    expect(html).toContain("Signed in");
    expect(html).toContain("Sign-in failed");
    expect(html).not.toContain("198.51.100.1");
  });
});

describe("a member leaving a workspace", () => {
  it("ends their sessions there, publishes member.removed and audits it", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    // The member is signed in on a second device too, with acme active on both.
    const other = new Browser(env);
    expect((await other.post("/login/password", { email: acme.member.email, password: "correct horse battery" })).status).toBe(303);
    env.sqlite.prepare(`update "session" set "activeOrganizationId" = ? where "userId" = ?`).run(acme.id, acme.member.id);
    expect((env.sqlite.prepare(`select count(*) as n from "session" where "userId" = ?`).get(acme.member.id) as { n: number }).n).toBeGreaterThanOrEqual(2);

    const memberRow = env.sqlite.prepare(`select "id" from "member" where "userId" = ? and "organizationId" = ?`).get(acme.member.id, acme.id) as { id: string };
    expect((await acme.owner.browser.post("/orgs/acme/members/remove", { member: memberRow.id })).status).toBe(303);

    // Every session of theirs in acme ended.
    expect((env.sqlite.prepare(`select count(*) as n from "session" where "userId" = ?`).get(acme.member.id) as { n: number }).n).toBe(0);
    expect((await acme.member.browser.fetch("/")).status).toBe(302);

    // The event: subject the person, ids and the role only.
    const recorded = recordingBus();
    expect(await env.auth.security.outbox.drain(recorded.bus)).toBe(1);
    const [event] = recorded.events();
    expect(event).toMatchObject({
      type: ACCOUNTS_EVENT_TYPES.memberRemoved,
      source: "adm://accounts",
      subject: accountsUrn("person", acme.member.id),
      orgid: acme.id,
      actortype: "system",
      actorid: "accounts",
    });
    expect(ACCOUNTS_EVENT_DATA[ACCOUNTS_EVENT_TYPES.memberRemoved].parse(event!.data)).toEqual({
      org: acme.id,
      memberId: memberRow.id,
      userId: acme.member.id,
      role: "member",
      reason: "removed",
      by: acme.owner.id,
      // Added (1), then removed (2): the version only grows, and survives the membership.
      membershipVersion: 2,
    });
    expect(JSON.stringify(event)).not.toContain(acme.member.email);
    expect(recorded.sent[0]!.org).toEqual({ id: acme.id, slug: "acme", name: "ACME" });
    // Sent once.
    expect(await env.auth.security.outbox.drain(recorded.bus)).toBe(0);
    expect(auditRows(env, `"action" = 'member.removed' and "organizationId" = ?`, acme.id)).toEqual([
      expect.objectContaining({ actorId: acme.owner.id, userId: acme.member.id, target: memberRow.id }),
    ]);
  });

  it("publishes member.removed with reason left when a member leaves, keeping their current session", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    env.sqlite.prepare(`update "session" set "activeOrganizationId" = ? where "userId" = ?`).run(acme.id, acme.member.id);
    expect((await acme.member.browser.post("/orgs/acme/leave", {})).status).toBe(303);
    expect((await acme.member.browser.fetch("/")).status).toBe(200);
    const recorded = recordingBus();
    await env.auth.security.outbox.drain(recorded.bus);
    expect(recorded.events().map((e) => [e.type, (e.data as { reason: string }).reason, (e.data as { by: string }).by])).toEqual([
      [ACCOUNTS_EVENT_TYPES.memberRemoved, "left", acme.member.id],
    ]);
    expect(auditRows(env, `"action" = 'member.left'`)).toHaveLength(1);
  });

  it("publishes role changes", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const memberRow = env.sqlite.prepare(`select "id" from "member" where "userId" = ? and "organizationId" = ?`).get(acme.member.id, acme.id) as { id: string };
    expect((await acme.owner.browser.post("/orgs/acme/members/role", { member: memberRow.id, role: "admin" })).status).toBe(303);
    const recorded = recordingBus();
    await env.auth.security.outbox.drain(recorded.bus);
    const [event] = recorded.events();
    expect(event).toMatchObject({ type: ACCOUNTS_EVENT_TYPES.memberRoleChanged, subject: accountsUrn("person", acme.member.id) });
    expect(event!.data).toEqual({ org: acme.id, memberId: memberRow.id, userId: acme.member.id, role: "admin", previousRole: "member", by: acme.owner.id, membershipVersion: 2, teams: [] });
  });

  it("retries a workspace's events when the bus refuses, and sends them later", async () => {
    const env = await setup();
    const tick = useClock();
    const acme = await org(env, "acme");
    env.sqlite.prepare(`update "session" set "activeOrganizationId" = ? where "userId" = ?`).run(acme.id, acme.member.id);
    await acme.member.browser.post("/orgs/acme/leave", {});
    const failing: BusPublisher = { publish: async () => Promise.reject(new Error("bus HTTP 503")) };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await env.auth.security.outbox.drain(failing)).toBe(0);
    const recorded = recordingBus();
    // Backed off: not before the wait.
    expect(await env.auth.security.outbox.drain(recorded.bus)).toBe(0);
    tick(31);
    expect(await env.auth.security.outbox.drain(recorded.bus)).toBe(1);
  });
});

describe("deleting a workspace", () => {
  it("is for owners, confirmed by the handle; it ends access there and publishes organization.deleted", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    await register(env, manifest({ id: "notes", scopes: ["openid", "org:read", "events:publish"] }));
    const ownerPage = await (await acme.owner.browser.fetch("/orgs/acme")).text();
    expect(ownerPage).toContain("Delete workspace");
    expect(await (await acme.member.browser.fetch("/orgs/acme")).text()).not.toContain("Delete workspace");
    // Install an app, so its installation must go too.
    const orgId = acme.id;
    expect((await acme.owner.browser.post("/install", { app: "notes", organizationId: orgId })).status).toBe(303);
    env.sqlite.prepare(`update "session" set "activeOrganizationId" = ? where "userId" = ?`).run(acme.id, acme.member.id);

    expect((await acme.member.browser.post("/orgs/acme/delete", { confirm: "acme" })).status).toBe(403);
    expect((await acme.owner.browser.post("/orgs/acme/delete", { confirm: "nope" })).status).toBe(400);
    expect((await acme.owner.browser.post("/orgs/acme/delete", { confirm: "acme" })).status).toBe(303);

    expect(env.sqlite.prepare(`select * from "organization" where "id" = ?`).get(orgId)).toBeUndefined();
    expect(env.sqlite.prepare(`select * from "appInstallation" where "organizationId" = ?`).all(orgId)).toEqual([]);
    // The member's session in it ended; the owner is still signed in.
    expect((env.sqlite.prepare(`select count(*) as n from "session" where "userId" = ?`).get(acme.member.id) as { n: number }).n).toBe(0);
    expect((await acme.owner.browser.fetch("/")).status).toBe(200);

    const recorded = recordingBus();
    await env.auth.security.outbox.drain(recorded.bus);
    const deleted = recorded.events().find((e) => e.type === ACCOUNTS_EVENT_TYPES.organizationDeleted);
    expect(deleted).toMatchObject({ subject: accountsUrn("organization", orgId), orgid: orgId, data: { org: orgId, by: acme.owner.id } });
    expect(auditRows(env, `"action" in ('installation.created', 'organization.deleted') and "organizationId" = ?`, orgId).map((r) => r.action)).toEqual([
      "installation.created",
      "organization.deleted",
    ]);
  });

  it("never deletes a personal workspace", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    const slug = (env.sqlite.prepare(`select o."slug" from "organization" o join "member" m on m."organizationId" = o."id" where m."userId" = ?`).get(ada.id) as { slug: string }).slug;
    expect(await (await ada.browser.fetch(`/orgs/${slug}`)).text()).not.toContain("Delete workspace");
    expect((await ada.browser.post(`/orgs/${slug}/delete`, { confirm: slug })).status).toBe(400);
  });
});

describe("removing an app", () => {
  it("publishes installation.removed", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    await register(env, manifest({ id: "notes", scopes: ["openid", "org:read"] }));
    await acme.owner.browser.post("/install", { app: "notes", organizationId: acme.id });
    const installation = env.sqlite.prepare(`select "id" from "appInstallation" where "organizationId" = ?`).get(acme.id) as { id: string };
    expect((await acme.owner.browser.post("/orgs/acme/apps/remove", { app: "notes" })).status).toBe(303);
    const recorded = recordingBus();
    await env.auth.security.outbox.drain(recorded.bus);
    expect(recorded.events()).toEqual([
      expect.objectContaining({
        type: ACCOUNTS_EVENT_TYPES.installationRemoved,
        subject: accountsUrn("installation", installation.id),
        data: { org: acme.id, appId: "notes", installationId: installation.id, by: acme.owner.id },
      }),
    ]);
    expect(auditRows(env, `"action" = 'installation.removed'`)).toHaveLength(1);
  });
});

describe("the install page", () => {
  it("lists the event types the workspace grants", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    await register(env, manifest({ id: "notes", scopes: ["openid", "org:read", "events:subscribe"], subscribes: ["com.admetos.accounts.member.*", "com.admetos.operate.task.*"] }));
    const html = await (await acme.owner.browser.fetch("/install?app=notes")).text();
    expect(html).toContain("<h2>Events it receives</h2>");
    expect(html).toContain("<li><span><code>com.admetos.accounts.member.*</code></span></li>");
    expect(html).toContain("<code>com.admetos.operate.task.*</code>");
    // An app that receives nothing shows no list.
    await register(env, manifest({ id: "plain", scopes: ["openid", "org:read"] }));
    expect(await (await acme.owner.browser.fetch("/install?app=plain")).text()).not.toContain("Events it receives");
  });
});

describe("the billing audience", () => {
  const WALLET_APP = ["openid", "profile", "email", "offline_access", "org:read", "wallet:read", "wallet:charge", "wallet:govern"];

  it("links an app that asks for a wallet scope, names wallet:govern plainly, and issues billing tokens with billing scopes only", async () => {
    const env = await setup();
    const app = await register(env, manifest({ id: "ledger", scopes: WALLET_APP }));
    expect(app.billingAudience).toBe(BILLING_AUDIENCE);
    const browser = new Browser(env);
    const pending = await startAuthorize(app, { scopes: WALLET_APP });
    const step = await signUpThroughPages(env, browser, pending, { email: "ada@example.com", org: "acme" });
    expect(await (await browser.fetch(step.url)).text()).toMatch(/Set the workspace wallet(&#39;|')s budgets and caps/);
    const code = new URL(await consent(browser, step.url)).searchParams.get("code")!;
    const tokens = (await exchange(env, app, code, pending.verifier)).json as { access_token: string; refresh_token: string };
    // The sign-in's own token is the app's audience only.
    expect(decodeJwt(tokens.access_token).aud).toContain(appAudience("ledger"));
    expect(decodeJwt(tokens.access_token).aud).not.toContain(BILLING_AUDIENCE);

    // Not with another audience, and not from the code.
    const both = await tokenRequest(env, app, new URLSearchParams([["grant_type", "refresh_token"], ["refresh_token", tokens.refresh_token], ["resource", BILLING_AUDIENCE], ["resource", appAudience("ledger")]]));
    expect(both.json.error).toBe("invalid_target");

    const res = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, resource: BILLING_AUDIENCE }));
    expect(res.status).toBe(200);
    const claims = await (await verifier(env, BILLING_AUDIENCE)).verifyAccessToken(res.json.access_token as string);
    expect(claims.aud).toBe(BILLING_AUDIENCE);
    const scopes = claims.scope.split(" ").sort();
    expect(scopes).toEqual(["wallet:charge", "wallet:govern", "wallet:read"]);
    expect(scopes.every((s) => (BILLING_SCOPES as readonly string[]).includes(s))).toBe(true);
    // The rotated refresh token still carries the app's own scopes.
    const again = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: res.json.refresh_token as string }));
    expect(String(again.json.scope).split(" ")).toEqual(expect.arrayContaining(["org:read", "offline_access"]));
  });

  it("refuses the billing audience to an app with no wallet scope", async () => {
    const env = await setup();
    const app = await register(env, manifest({ id: "plain" }));
    expect(app.billingAudience).toBeUndefined();
    const res = await tokenRequest(env, app, new URLSearchParams({ grant_type: "client_credentials", org: "acme", resource: BILLING_AUDIENCE }));
    expect(res.status).toBe(400);
  });
});

describe("the research audience (ADR 0033)", () => {
  const RESEARCHER = ["openid", "org:read", "research:read", "catalog:call"];

  it("links an app that asks for a research scope and issues machine tokens with what its installation granted", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const app = await register(env, manifest({ id: "scalar", scopes: RESEARCHER }));
    expect(app.researchAudience).toBe(RESEARCH_AUDIENCE);
    const machine = (fields: Record<string, string>) => tokenRequest(env, app, new URLSearchParams({ grant_type: "client_credentials", org: "acme", resource: RESEARCH_AUDIENCE, ...fields }));
    // Not installed: refused.
    expect((await machine({})).status).toBe(400);
    await install((await env.auth.$context).adapter, { orgId: acme.id, appId: app.appId, declared: ["org:read", "research:read", "catalog:call"], by: acme.owner.id });
    const res = await machine({});
    expect(res.status).toBe(200);
    const claims = await (await verifier(env, RESEARCH_AUDIENCE)).verifyAccessToken(res.json.access_token as string);
    expect(claims).toMatchObject({ aud: RESEARCH_AUDIENCE, app: "scalar", org: expect.objectContaining({ id: acme.id }) });
    // org:read is not a research scope, so it never rides on a research token.
    expect(claims.scope.split(" ").sort()).toEqual(["catalog:call", "research:read"]);
    // A scope the manifest never asked for is not granted.
    const narrowed = await machine({ scope: "research:run" });
    expect(narrowed.status).toBe(400);
  });

  it("refuses the research audience to an app with no research scope", async () => {
    const env = await setup();
    await org(env, "acme");
    const app = await register(env, manifest({ id: "plain" }));
    expect(app.researchAudience).toBeUndefined();
    const res = await tokenRequest(env, app, new URLSearchParams({ grant_type: "client_credentials", org: "acme", resource: RESEARCH_AUDIENCE }));
    expect(res.status).toBe(400);
  });
});

describe("platform meters (ADR 0033)", () => {
  it("gives first-party research a charge-only billing token in any workspace, without an installation, and nothing else that way", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const research = await register(env, manifest({ id: "research", firstParty: true, scopes: ["openid", "org:read", "events:publish", "wallet:charge"] }));
    const machine = (fields: Record<string, string>) => tokenRequest(env, research, new URLSearchParams({ grant_type: "client_credentials", org: "acme", ...fields }));

    const billing = await machine({ resource: BILLING_AUDIENCE });
    expect(billing.status).toBe(200);
    const claims = await (await verifier(env, BILLING_AUDIENCE)).verifyAccessToken(billing.json.access_token as string);
    expect(claims).toMatchObject({ scope: "wallet:charge", app: "research", org: expect.objectContaining({ id: acme.id }) });

    expect((await machine({ resource: BILLING_AUDIENCE, scope: "wallet:read" })).json.error).toBe("invalid_scope");
    expect((await machine({ resource: BILLING_AUDIENCE, scope: "wallet:govern" })).json.error).toBe("invalid_scope");
    expect((await machine({ resource: appAudience("research") })).json.error).toBe("invalid_target");
    // It also publishes its own events, as a platform publisher.
    const bus = await machine({ resource: EVENTS_AUDIENCE });
    expect(bus.status).toBe(200);
    expect(await installationGrant((await env.auth.$context).adapter, acme.id, "research")).toEqual({ scopes: ["events:publish"], subscribes: [] });
  });

  it("gives a third-party app with a wallet scope no billing token without an installation", async () => {
    const env = await setup();
    await org(env, "acme");
    const notes = await register(env, manifest({ id: "notes", scopes: ["openid", "org:read", "wallet:charge"] }));
    const res = await tokenRequest(env, notes, new URLSearchParams({ grant_type: "client_credentials", org: "acme", resource: BILLING_AUDIENCE }));
    expect(res.status).toBe(400);
  });
});

describe("platform publishers", () => {
  it("gives first-party billing a publish-only bus token in any workspace, without an installation, and nothing else that way", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const billing = await register(env, manifest({ id: "billing", firstParty: true, scopes: ["openid", "org:read", "events:publish", "wallet:read"] }));
    const machine = (fields: Record<string, string>) => tokenRequest(env, billing, new URLSearchParams({ grant_type: "client_credentials", org: "acme", ...fields }));

    const bus = await machine({ resource: EVENTS_AUDIENCE });
    expect(bus.status).toBe(200);
    const claims = await (await verifier(env, EVENTS_AUDIENCE)).verifyAccessToken(bus.json.access_token as string);
    expect(claims).toMatchObject({ scope: "events:publish", app: "billing", org: expect.objectContaining({ id: acme.id }) });

    expect((await machine({ resource: EVENTS_AUDIENCE, scope: "events:subscribe" })).json.error).toBe("invalid_scope");
    expect((await machine({ resource: appAudience("billing") })).json.error).toBe("invalid_target");
    expect((await machine({ resource: BILLING_AUDIENCE })).json.error).toBe("invalid_target");
    expect((await tokenRequest(env, billing, new URLSearchParams({ grant_type: "client_credentials", org: "nowhere", resource: EVENTS_AUDIENCE }))).status).toBe(400);

    const db = (await env.auth.$context).adapter;
    expect(await installationGrant(db, acme.id, "billing")).toEqual({ scopes: ["events:publish"], subscribes: [] });
    expect(await installationGrant(db, "org_gone", "billing")).toBeNull();
    // Accounts publishes even about a workspace it has deleted.
    expect(await installationGrant(db, "org_gone", "accounts")).toEqual({ scopes: ["events:publish"], subscribes: [] });
  });

  it("gives a third-party app called anything nothing without an installation", async () => {
    const env = await setup();
    await org(env, "acme");
    const notes = await register(env, manifest({ id: "notes", scopes: ["openid", "org:read", "events:publish"] }));
    const res = await tokenRequest(env, notes, new URLSearchParams({ grant_type: "client_credentials", org: "acme", resource: EVENTS_AUDIENCE }));
    expect(res.status).toBe(400);
    expect(await installationGrant((await env.auth.$context).adapter, "org_x", "notes")).toBeNull();
  });

  it("signs Accounts' own bus token: publish only, as accounts, no HTTP route", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const { token } = await env.auth.api.platformBusToken({ body: { org: { id: acme.id, slug: "acme", name: "ACME" } } });
    const claims = await (await verifier(env, EVENTS_AUDIENCE)).verifyAccessToken(token);
    expect(claims).toMatchObject({ scope: "events:publish", app: "accounts", org: { id: acme.id, slug: "acme", role: "app" } });
    expect((await env.app.request(`${ISSUER}/platform-bus-token`, { method: "POST" })).status).toBe(404);
  });
});

describe("revoking an agent", () => {
  it("publishes agent.revoked and audits it, once", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read", "agents:read", "agents:act"] }));
    await register(env, manifest({ id: "operate", firstParty: true, scopes: ["openid", "org:read", "context:read"], agentScopes: ["org:read", "context:read"] }));
    for (const appId of ["govern", "operate"]) await installFirstPartyApp(env.auth, env.config, { org: "acme", appId }, { headers: env.operator });
    const grant = await tokenRequest(
      env,
      govern,
      new URLSearchParams({ grant_type: AGENT_TOKEN_GRANT, org: "acme", agent_id: "agt_live_abc12345", agent_name: "Ledger bot", resource: appAudience("operate") }),
    );
    expect(grant.status).toBe(200);
    const db = (await env.auth.$context).adapter;
    const record = { security: env.auth.security, by: "usr_operator" };
    expect(await setAgentStatus(db, "agt_live_abc12345", "revoked", record)).toBe(true);
    expect(await setAgentStatus(db, "agt_live_abc12345", "revoked", record)).toBe(true);
    const recorded = recordingBus();
    await env.auth.security.outbox.drain(recorded.bus);
    expect(recorded.events()).toEqual([
      expect.objectContaining({
        type: ACCOUNTS_EVENT_TYPES.agentRevoked,
        subject: accountsUrn("agent", "agt_live_abc12345"),
        data: { org: acme.id, agentId: "agt_live_abc12345", by: "usr_operator" },
      }),
    ]);
    await setAgentStatus(db, "agt_live_abc12345", "active", record);
    expect(auditRows(env, `"target" = 'agt_live_abc12345'`).map((r) => r.action)).toEqual(["agent.revoked", "agent.reactivated"]);
  });
});

describe("the two-step challenge cookie", () => {
  /** A password sign-in for someone with two-step verification on: the browser now holds the challenge. */
  async function challenged(env: Env) {
    const tess = await person(env, "tess@example.com");
    env.sqlite.prepare(`update "user" set "twoFactorEnabled" = 1 where "email" = ?`).run("tess@example.com");
    const browser = new Browser(env);
    const res = await browser.post("/login/password", { email: tess.email, password: "correct horse battery" });
    expect(res.status).toBe(200);
    const pair = browser.cookieHeader().split("; ").find((p) => p.includes("two_factor="))!;
    const eq = pair.indexOf("=");
    const userId = (env.sqlite.prepare(`select "id" from "user" where "email" = ?`).get("tess@example.com") as { id: string }).id;
    return { name: pair.slice(0, eq), value: pair.slice(eq + 1), userId };
  }

  function twoStep(env: Env, cookie: string, code = "000000") {
    return env.app.request(`${ISSUER}/login/two-factor`, {
      method: "POST",
      headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({ code }).toString(),
    });
  }

  const accountHits = (env: Env, userId: string) =>
    (env.sqlite.prepare(`select count(*) as "n" from "rateLimitHit" where "key" = ?`).get(`guess:two-step:account:${userId.toLowerCase()}`) as { n: number }).n;

  it("counts a wrong code against the account the signed cookie names", async () => {
    const env = await setup();
    const c = await challenged(env);
    const res = await twoStep(env, `${c.name}=${c.value}`);
    expect(res.status).toBe(401);
    expect(await res.text()).toContain("That code isn&#39;t right");
    expect(accountHits(env, c.userId)).toBe(1);
  });

  it("refuses a forged, unsigned or doubled cookie before any code is checked", async () => {
    const env = await setup();
    const c = await challenged(env);
    const decoded = decodeURIComponent(c.value);
    const signature = decoded.slice(decoded.lastIndexOf(".") + 1);
    const identifier = decoded.slice(0, decoded.lastIndexOf("."));
    const forged = [
      `${c.name}=${encodeURIComponent(`2fa-someoneelse0000000.${signature}`)}`,
      `${c.name}=${encodeURIComponent(identifier)}`,
      // Two copies: one parser could read the first while another checks the second.
      `${c.name}=junk; ${c.name}=${c.value}`,
      `${c.name}=${c.value}; ${c.name}=junk`,
      // A space before "=": Better Auth trims the name, so it would check this copy while a stricter parser read the other.
      `${c.name} =${c.value}; ${c.name}=junk`,
    ];
    for (const cookie of forged) {
      const res = await twoStep(env, cookie, totp("JBSWY3DPEHPK3PXP"));
      expect(res.status, cookie).toBe(401);
      expect(await res.text()).toContain("That took too long. Start again.");
    }
    expect(auditRows(env, `"action" = 'sign_in.failed' and "detail" like '%two-step%'`)).toHaveLength(forged.length);
    // Nothing reached Better Auth: the real challenge is untouched and still answers.
    expect((await twoStep(env, `${c.name}=${c.value}`)).status).toBe(401);
    expect(accountHits(env, c.userId)).toBe(1);
  });
});

describe("the operator kill switch", () => {
  async function agentEnv() {
    const env = await setup();
    const acme = await org(env, "acme");
    const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read", "agents:read", "agents:act"] }));
    await register(env, manifest({ id: "operate", firstParty: true, scopes: ["openid", "org:read", "context:read"], agentScopes: ["org:read", "context:read"] }));
    for (const appId of ["govern", "operate"]) await installFirstPartyApp(env.auth, env.config, { org: "acme", appId }, { headers: env.operator });
    const grant = () =>
      tokenRequest(env, govern, new URLSearchParams({ grant_type: AGENT_TOKEN_GRANT, org: "acme", agent_id: "agt_live_kill0001", agent_name: "Ledger bot", resource: appAudience("operate") }));
    expect((await grant()).status).toBe(200);
    return { env, acme, grant };
  }

  it("revokes from /operator/agents: no new tokens, agent.revoked published and audited", async () => {
    const { env, acme, grant } = await agentEnv();
    const browser = await operatorBrowser(env);
    expect((await browser.fetch("/operator/agents")).status).toBe(200);
    // Post, 303, then the page shows the result once: a reload neither repeats the action nor the message.
    const revoked = await browser.post("/operator/agents", { agentId: "agt_live_kill0001", status: "revoked" });
    expect(revoked.status).toBe(303);
    expect(location(revoked)).toBe(`${ISSUER}/operator/agents`);
    expect(await (await browser.fetch("/operator/agents")).text()).toContain("Revoked agt_live_kill0001");
    expect(await (await browser.fetch("/operator/agents")).text()).not.toContain("Revoked agt_live_kill0001");
    expect(auditRows(env, `"action" = 'agent.revoked'`)).toHaveLength(1);
    expect((await grant()).status).toBe(400);
    const recorded = recordingBus();
    await env.auth.security.outbox.drain(recorded.bus);
    const operatorId = env.config.OPERATOR_USER_IDS;
    expect(recorded.events()).toEqual([
      expect.objectContaining({
        type: ACCOUNTS_EVENT_TYPES.agentRevoked,
        subject: accountsUrn("agent", "agt_live_kill0001"),
        data: { org: acme.id, agentId: "agt_live_kill0001", by: operatorId },
      }),
    ]);
    expect(ACCOUNTS_EVENT_DATA[ACCOUNTS_EVENT_TYPES.agentRevoked].safeParse(recorded.events()[0]!.data).success).toBe(true);
    const back = await browser.post("/operator/agents", { agentId: "agt_live_kill0001", status: "active" });
    expect(back.status).toBe(303);
    expect(await (await browser.fetch(location(back))).text()).toContain("Reactivated agt_live_kill0001");
    expect((await grant()).status).toBe(200);
    expect(auditRows(env, `"target" = 'agt_live_kill0001'`).map((r) => [r.action, r.actorType, r.actorId])).toEqual([
      ["agent.revoked", "operator", operatorId],
      ["agent.reactivated", "operator", operatorId],
    ]);
  });

  it("is hidden from everyone else, and says when the id is unknown", async () => {
    const { env } = await agentEnv();
    const someone = await person(env, "someone@example.com");
    expect((await someone.browser.fetch("/operator/agents")).status).toBe(404);
    expect((await someone.browser.post("/operator/agents", { agentId: "agt_live_kill0001", status: "revoked" })).status).toBe(404);
    const browser = await operatorBrowser(env);
    const unknown = await browser.post("/operator/agents", { agentId: "agt_live_nobody00", status: "revoked" });
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).toContain("No agent with that id");
    const crossSite = await browser.fetch("/operator/agents", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
      body: "agentId=agt_live_kill0001&status=revoked",
    });
    expect(crossSite.status).toBe(403);
  });
});

describe("adding a member directly", () => {
  it("is audited, with the admin who did it, or as Admetos when Accounts itself did", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const ana = await person(env, "ana@example.com");
    const ben = await person(env, "ben@example.com");
    await env.auth.api.addMember({ headers: acme.owner.headers, body: { userId: ana.id, organizationId: acme.id, role: "admin" } });
    await env.auth.api.addMember({ body: { userId: ben.id, organizationId: acme.id, role: "member" } });
    const rows = auditRows(env, `"action" = 'member.added' and "organizationId" = ?`, acme.id);
    // The org helper adds its member without a session (Accounts' own call), the owner adds Ana.
    expect(rows.map((r) => [r.actorType, r.actorId, r.userId, JSON.parse(String(r.detail))])).toEqual([
      ["system", "accounts", acme.member.id, { role: "member" }],
      ["user", acme.owner.id, ana.id, { role: "admin" }],
      ["system", "accounts", ben.id, { role: "member" }],
    ]);
    // A refused add writes nothing.
    await expect(env.auth.api.addMember({ body: { userId: ben.id, organizationId: acme.id, role: "member" } })).rejects.toThrow();
    expect(auditRows(env, `"action" = 'member.added' and "organizationId" = ?`, acme.id)).toHaveLength(3);
  });
});
