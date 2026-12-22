import { describe, expect, it, vi } from "vitest";
import { Browser, cheapPasswordHasher, location, ISSUER, operatorBrowser, person, setup, totp } from "./helpers.js";

async function fixture() {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const owner = await person(env, "founder@example.com");
  const user = await person(env, "alex@example.com");
  env.config.PLATFORM_OWNER_IDS = owner.id;
  const start = await owner.browser.post("/two-step/setup", { password: "correct horse battery" });
  const key = /id="totp-key">([^<]+)/.exec(await start.text())![1]!;
  expect((await owner.browser.post("/two-step/confirm", { code: totp(key) })).status).toBe(200);
  expect((await owner.browser.post("/admin/verify", { code: totp(key) })).status).toBe(303);
  const path = "/admin/users/" + user.id;
  const change = (action: string, revision = "initial", confirm = user.email, reason = "request") =>
    owner.browser.post(path, { action, revision, confirm, reason });
  const last = () => (env.sqlite.prepare('select revision from platformControl where userId=?').get(user.id) as { revision: string }).revision;
  return { env, owner, user, path, change, last };
}

describe("platform administration", () => {
  it("requires a fresh authenticator proof for owners and their app registration routes", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const owner = await person(env, "founder@example.com");
    env.config.OPERATOR_USER_IDS = env.config.PLATFORM_OWNER_IDS = owner.id;
    const first = await (await owner.browser.fetch("/admin")).text();
    expect(first).toContain("Google Authenticator");
    expect(first).not.toContain("operator@example.com");
    expect(location(await owner.browser.fetch("/operator/apps"))).toBe(ISSUER + "/admin");
    expect((await owner.browser.post("/admin/search", { q: owner.email })).status).toBe(403);
    const setupPage = await owner.browser.post("/two-step/setup", { password: "correct horse battery" });
    const key = /id="totp-key">([^<]+)/.exec(await setupPage.text())![1]!;
    const done = await owner.browser.post("/two-step/confirm", { code: totp(key) });
    expect(await done.text()).toContain("Continue to administration");
    expect(await (await owner.browser.fetch("/admin")).text()).toContain("/admin/verify");
    expect((await owner.browser.post("/admin/verify", { code: "wrong" })).status).toBe(403);
    expect((await owner.browser.post("/admin/verify", { code: totp(key) })).status).toBe(303);
    expect((await owner.browser.fetch("/operator/apps")).status).toBe(200);
    expect(await (await owner.browser.fetch("/")).text()).not.toContain('action="/two-step/off"');
    for (const path of ["/two-step/setup","/two-step/off","/two-step/confirm"]) {
      expect((await owner.browser.post(path, { code: totp(key) })).status).toBe(403);
    }
    env.sqlite.prepare("update platformProof set at=0").run();
    expect(await (await owner.browser.fetch("/admin")).text()).toContain("/admin/verify");
    expect(location(await owner.browser.fetch("/operator/apps"))).toBe(ISSUER + "/admin");
  });

  it("requires a new sign in before an owner can start enrollment from an older session", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const owner = await person(env, "owner@example.com");
    env.config.PLATFORM_OWNER_IDS = owner.id;
    env.sqlite.prepare("update session set createdAt=? where userId=?").run(new Date(Date.now() - 601000).toISOString(), owner.id);
    expect((await owner.browser.fetch("/admin")).status).toBe(403);
    expect((await owner.browser.post("/two-step/setup", { password: "correct horse battery" })).status).toBe(403);
    expect(env.sqlite.prepare("select count(*) as n from twoFactor").get()).toEqual({ n: 0 });
    expect((await owner.browser.fetch("/dashboard")).status).toBe(200);
  });

  it("bounds the directory and separates active from expired session counts", async () => {
    const { env, owner } = await fixture();
    for (let i=0; i<26; i++) {
      const now = new Date(Date.UTC(2020,0,i+1)).toISOString();
      env.sqlite.prepare("insert into user(id,name,email,emailVerified,createdAt,updatedAt) values(?,?,?,0,?,?)")
        .run("usr_test_" + i,"Test " + i, "example" + i + "@example.com",now,now);
    }
    const first = await (await owner.browser.fetch("/admin")).text();
    expect(first).toContain('href="/admin?page=1"');
    expect(first).not.toContain("example0@example.com");
    const second = await (await owner.browser.fetch("/admin?page=1")).text();
    expect(second).toContain("example0@example.com");
    expect(second).toContain("Unverified");
    expect(second).not.toContain('>Next</a>');
    expect((await owner.browser.fetch("/admin?page=-1")).status).toBe(400);
  });

  it("requires a verified platform owner, independently of workspaces or OAuth grants", async () => {
    const { env, owner, user, path } = await fixture();
    expect(location(await new Browser(env).fetch("/admin"))).toBe(ISSUER + "/login?next=%2Fadmin");
    await env.auth.api.createOrganization({ headers: user.headers, body: { name: "Team", slug: "team" } });
    for (const browser of [user.browser, await operatorBrowser(env)]) {
      expect((await browser.fetch("/admin")).status).toBe(404);
      expect((await browser.fetch(path)).status).toBe(404);
      expect((await browser.post("/admin/search", { q: owner.email })).status).toBe(404);
      expect((await browser.post(path, {})).status).toBe(404);
      expect(await (await browser.fetch("/")).text()).not.toContain('href="/admin"');
    }
    expect((await owner.browser.fetch("/operator/apps")).status).toBe(404);
    expect(await (await owner.browser.fetch("/")).text()).toContain('href="/admin"');
    env.config.OPERATOR_USER_IDS = owner.id;
    expect(await (await owner.browser.fetch("/admin")).text()).toContain('href="/operator/apps"');
    env.config.PLATFORM_OWNER_IDS = "";
    expect((await owner.browser.fetch(path)).status).toBe(404);
    env.config.PLATFORM_OWNER_IDS = user.id;
    env.sqlite.prepare("update user set emailVerified=0 where id=?").run(user.id);
    expect((await user.browser.fetch("/admin")).status).toBe(404);
  });

  it("lists exact matches, verification, memberships and active counts without credentials or profile markup", async () => {
    const { env, owner, user, path } = await fixture();
    await env.auth.api.createOrganization({ headers: user.headers, body: { name: "Sample Team", slug: "sample" } });
    env.sqlite.prepare("update user set name=? where id=?").run("<b>Alex</b>", user.id);
    env.sqlite.prepare("update session set userAgent=? where userId=?").run("private-device", user.id);
    const list = await owner.browser.fetch("/admin");
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("no-store");
    expect(list.headers.get("referrer-policy")).toBe("strict-origin");
    expect(await list.text()).toContain(path);
    for (const q of [" ALEX@EXAMPLE.COM ", user.id]) {
      const html = await (await owner.browser.post("/admin/search", { q })).text();
      expect(html).toContain(user.email);
      expect(html).not.toContain(owner.email);
      expect(html).toContain("&lt;b&gt;Alex&lt;/b&gt;");
    }
    expect(await (await owner.browser.post("/admin/search", { q: "alex%" })).text()).toContain("No matching account");
    const detail = await (await owner.browser.fetch(path)).text();
    for (const part of ["Verified", "Personal", "Sample Team", "Active sessions", 'name="revision"', "Suspend"]) expect(detail).toContain(part);
    for (const part of ["private-device", "<b>Alex</b>", "correct horse battery", "ses_"]) expect(detail).not.toContain(part);
    env.sqlite.prepare("update session set expiresAt=? where userId=?").run(new Date(0).toISOString(), user.id);
    expect(await (await owner.browser.fetch(path)).text()).toContain("Active sessions</dt><dd>0");
  });

  it("refuses changes without origin, exact confirmation, an allowed reason and recent sign in", async () => {
    const { env, user, owner, path, change } = await fixture();
    for (const p of ["/admin/search", path]) {
      expect((await owner.browser.fetch(p, { method: "POST", headers: { origin: "https://elsewhere.example" } })).status).toBe(403);
    }
    expect((await change("suspend", "initial", "wrong")).status).toBe(400);
    expect((await change("suspend", "initial", user.email, "free text")).status).toBe(400);
    expect((await change("delete")).status).toBe(400);
    env.sqlite.prepare("update platformProof set at=? where userId=?").run(Date.now() - 600001, owner.id);
    expect((await change("suspend")).status).toBe(403);
    expect(env.sqlite.prepare("select * from platformControl").all()).toHaveLength(0);
    expect((await user.browser.fetch("/")).status).toBe(200);
  });

  it("protects the last owner and other privileged accounts", async () => {
    const { env, owner, user, change } = await fixture();
    expect((await owner.browser.post("/admin/users/" + owner.id, { action: "suspend", confirm: owner.email, revision: "initial", reason: "security" })).status).toBe(403);
    env.config.PLATFORM_OWNER_IDS += ", " + user.id;
    expect((await change("suspend")).status).toBe(403);
    env.config.PLATFORM_OWNER_IDS = owner.id;
    env.config.OPERATOR_USER_IDS = user.id;
    expect((await change("end")).status).toBe(403);
    expect(env.sqlite.prepare("select * from platformControl").all()).toHaveLength(0);
  });

  it("ends sessions, calls the logout lifecycle once and protects the next login against retries", async () => {
    const { env, user, change } = await fixture();
    const notify = vi.spyOn(env.auth, "endSessions");
    const result = await change("end");
    expect(result.status).toBe(303);
    expect((await user.browser.fetch("/")).status).toBe(302);
    expect(notify).toHaveBeenCalledTimes(1);
    await user.browser.post("/login/password", { email: user.email, password: "correct horse battery" });
    expect((await user.browser.fetch("/")).status).toBe(200);
    expect((await change("end")).status).toBe(409);
    expect((await user.browser.fetch("/")).status).toBe(200);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(env.sqlite.prepare("select * from auditLog where action='account.sessions_ended'").all()).toHaveLength(1);
  });

  it("suspends and restores, with one immutable decision per revision and no revival of previous grants", async () => {
    const { env, owner, user, path, change, last } = await fixture();
    const db = env.sqlite;
    db.prepare("insert into oauthClient(id,clientId,redirectUris) values('fixture','client','[]')").run();
    db.prepare("insert into oauthRefreshToken(id,token,clientId,userId,expiresAt,createdAt,scopes) values('r','test','client',?,?,?,?)")
      .run(user.id, new Date(Date.now() + 3600000).toISOString(), new Date().toISOString(), "[]");
    db.prepare("insert into oauthAccessToken(id,token,clientId,userId,expiresAt,createdAt,scopes) values('a','test','client',?,?,?,?)")
      .run(user.id, new Date(Date.now() + 3600000).toISOString(), new Date().toISOString(), "[]");
    const addKey = db.prepare("insert into mcpAccessKey(id,userId,organizationId,name,scopes,keyHash,hint,createdAt,expiresAt) select ?,userId,organizationId,'example','[]',?,'hint',1,9999999999999 from member where userId=? limit 1");
    addKey.run("key","example",user.id);
    expect((await change("restore")).status).toBe(409);
    expect((await change("suspend")).status).toBe(303);
    const suspended = last();
    expect((await change("suspend", suspended)).status).toBe(409);
    expect((await user.browser.fetch("/")).status).toBe(302);
    expect(await (await owner.browser.fetch(path)).text()).toContain("Restore access");
    await expect(env.auth.api.signInEmail({ body: { email: user.email, password: "correct horse battery" } })).rejects.toThrow();
    expect(() => addKey.run("next","next",user.id)).toThrow("Account unavailable");
    expect((await change("restore", suspended, user.email, "resolved")).status).toBe(303);
    expect((await change("suspend")).status).toBe(409);
    expect((await user.browser.fetch("/")).status).toBe(302);
    for (const table of ["oauthRefreshToken", "oauthAccessToken"]) expect(db.prepare("select revoked from " + table + " where revoked is not null").all()).toHaveLength(1);
    expect(db.prepare("select id from mcpAccessKey where revokedAt is not null").all()).toHaveLength(1);
    await user.browser.post("/login/password", { email: user.email, password: "correct horse battery" });
    expect((await user.browser.fetch("/")).status).toBe(200);
    const history = db.prepare("select action,actorId,userId,detail from auditLog where action in ('account.suspended','account.restored') order by seq").all();
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ action: "account.suspended", actorId: owner.id, userId: user.id });
    expect(JSON.stringify(history)).not.toContain(user.email);
    expect(JSON.stringify(history)).toContain("resolved");
  });

  it("keeps the session and previous state if the audit insert fails", async () => {
    const { env, user, change } = await fixture();
    env.sqlite.exec("create trigger offline before insert on auditLog when new.action='account.suspended' begin select raise(abort, 'offline'); end;");
    expect((await change("suspend")).status).toBe(500);
    expect(env.sqlite.prepare("select * from platformControl").all()).toHaveLength(0);
    expect((await user.browser.fetch("/")).status).toBe(200);
  });
});
