import { afterEach, describe, expect, it, vi } from "vitest";
import { unconfiguredMailer } from "../src/mailer.js";
import { createApp } from "../src/app.js";

import {
  LAST_OWNER,
  NOT_MANAGER,
  OWNER_ONLY,
  assignableRoles,
  inviteRefusal,
  removalRefusal,
  roleChangeRefusal,
  type Role,
} from "../src/members.js";
import {
  Browser,
  ISSUER,
  consent,
  exchange,
  lastLink,
  location,
  manifest,
  org,
  person,
  register,
  setup,
  signInWithCode,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  verifier,
  appAudience,
  type Env,
} from "./helpers.js";

type Org = Awaited<ReturnType<typeof org>>;

function memberRows(env: Env, orgId: string) {
  return env.sqlite.prepare(`select m."id", m."role", u."email" from "member" m join "user" u on u."id" = m."userId" where m."organizationId" = ?`).all(orgId) as {
    id: string;
    role: string;
    email: string;
  }[];
}

function memberId(env: Env, orgId: string, email: string): string {
  const row = memberRows(env, orgId).find((m) => m.email === email);
  if (!row) throw new Error(`${email} is not a member`);
  return row.id;
}

function roleOf(env: Env, orgId: string, email: string): string | undefined {
  return memberRows(env, orgId).find((m) => m.email === email)?.role;
}

/** acme with an owner, an admin and a member. */
async function acmeWithAdmin(env: Env) {
  const acme = await org(env, "acme");
  const admin = await person(env, "admin@acme.example");
  await env.auth.api.addMember({ body: { userId: admin.id, organizationId: acme.id, role: "admin" } });
  return { ...acme, admin };
}

afterEach(() => vi.useRealTimers());

describe("role guard", () => {
  const roles: Role[] = ["owner", "admin", "member"];

  it("lets nobody but owners and admins manage, and nobody hand out more than they hold", () => {
    expect(assignableRoles("owner")).toEqual(["owner", "admin", "member"]);
    expect(assignableRoles("admin")).toEqual(["admin", "member"]);
    expect(assignableRoles("member")).toEqual([]);
    for (const role of roles) expect(inviteRefusal("member", role)).toBe(NOT_MANAGER);
    expect(inviteRefusal("admin", "owner")).toBe(OWNER_ONLY);
    expect(inviteRefusal("admin", "admin")).toBeUndefined();
    expect(inviteRefusal("owner", "owner")).toBeUndefined();
  });

  it("matches the matrix for every actor, target, new role and owner count", () => {
    for (const actor of roles)
      for (const target of roles)
        for (const owners of [1, 2]) {
          const removal = removalRefusal({ actor, target, owners });
          const expectedRemoval =
            actor === "member" ? NOT_MANAGER : target === "owner" && actor !== "owner" ? OWNER_ONLY : target === "owner" && owners === 1 ? LAST_OWNER : undefined;
          expect(removal, `${actor} removes ${target} (${owners} owners)`).toBe(expectedRemoval);
          for (const to of roles) {
            const change = roleChangeRefusal({ actor, target, to, owners });
            const expected =
              actor === "member"
                ? NOT_MANAGER
                : actor === "admin" && (target === "owner" || to === "owner")
                  ? OWNER_ONLY
                  : target === "owner" && to !== "owner" && owners === 1
                    ? LAST_OWNER
                    : undefined;
            expect(change, `${actor} sets ${target} to ${to} (${owners} owners)`).toBe(expected);
          }
        }
  });

  it("holds through the pages", async () => {
    const env = await setup();
    const acme = await acmeWithAdmin(env);
    const ownerEmail = acme.owner.email;
    const memberEmail = acme.member.email;

    // Members change nothing.
    expect((await acme.member.browser.post("/orgs/acme/members/role", { member: memberId(env, acme.id, memberEmail), role: "admin" })).status).toBe(403);
    expect((await acme.member.browser.post("/orgs/acme/members/remove", { member: memberId(env, acme.id, ownerEmail) })).status).toBe(403);
    expect(roleOf(env, acme.id, memberEmail)).toBe("member");

    // Admins cannot touch an owner or make one.
    const toOwner = await acme.admin.browser.post("/orgs/acme/members/role", { member: memberId(env, acme.id, memberEmail), role: "owner" });
    expect(toOwner.status).toBe(403);
    expect(await toOwner.text()).toContain(OWNER_ONLY);
    expect((await acme.admin.browser.post("/orgs/acme/members/role", { member: memberId(env, acme.id, ownerEmail), role: "member" })).status).toBe(403);
    expect((await acme.admin.browser.post("/orgs/acme/members/remove", { member: memberId(env, acme.id, ownerEmail) })).status).toBe(403);
    expect(roleOf(env, acme.id, ownerEmail)).toBe("owner");
    expect(roleOf(env, acme.id, memberEmail)).toBe("member");

    // Admins manage members up to their own role.
    expect((await acme.admin.browser.post("/orgs/acme/members/role", { member: memberId(env, acme.id, memberEmail), role: "admin" })).status).toBe(303);
    expect(roleOf(env, acme.id, memberEmail)).toBe("admin");
    expect((await acme.admin.browser.post("/orgs/acme/members/remove", { member: memberId(env, acme.id, memberEmail) })).status).toBe(303);
    expect(roleOf(env, acme.id, memberEmail)).toBeUndefined();

    // Pages offer only what the viewer may do, and a removed member is out.
    const adminView = await (await acme.admin.browser.fetch("/orgs/acme")).text();
    expect(adminView).not.toContain('<option value="owner"');
    const memberView = await (await acme.member.browser.fetch("/orgs/acme")).text();
    expect(memberView).toContain("Not a member of that workspace");
  });

  it("keeps the last owner", async () => {
    const env = await setup();
    const acme = await acmeWithAdmin(env);
    const self = memberId(env, acme.id, acme.owner.email);

    const demote = await acme.owner.browser.post("/orgs/acme/members/role", { member: self, role: "admin" });
    expect(demote.status).toBe(403);
    expect(await demote.text()).toContain(LAST_OWNER);
    expect((await acme.owner.browser.post("/orgs/acme/members/remove", { member: self })).status).toBe(403);
    expect(roleOf(env, acme.id, acme.owner.email)).toBe("owner");

    // With a second owner, either may step down.
    expect((await acme.owner.browser.post("/orgs/acme/members/role", { member: memberId(env, acme.id, acme.admin.email), role: "owner" })).status).toBe(303);
    expect((await acme.owner.browser.post("/orgs/acme/members/role", { member: self, role: "member" })).status).toBe(303);
    expect(roleOf(env, acme.id, acme.owner.email)).toBe("member");
    expect(roleOf(env, acme.id, acme.admin.email)).toBe("owner");
  });
});

describe("the account page", () => {
  it("shows who you are and your orgs with your role, and creates an org", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const page = await (await acme.member.browser.fetch("/")).text();
    expect(page).toContain(acme.member.email);
    expect(page).toContain('<a href="/orgs/acme">ACME</a></span> <span>Member</span>');

    const created = await acme.member.browser.post("/orgs", { name: "Globex", slug: "globex" });
    expect(location(created)).toBe(`${ISSUER}/orgs/globex`);
    const console = await (await acme.member.browser.fetch("/orgs/globex")).text();
    expect(console).toContain('<h1 class="ui-vt">Globex</h1>');
    expect(console).toContain("Owner");
    expect((await acme.member.browser.post("/orgs", { name: "Bad", slug: "Not A Slug" })).status).toBe(400);
  });

  it("renames an org for owners and admins only", async () => {
    const env = await setup();
    const acme = await acmeWithAdmin(env);
    expect((await acme.member.browser.post("/orgs/acme/rename", { name: "Nope" })).status).toBe(403);
    expect((await acme.admin.browser.post("/orgs/acme/rename", { name: "Acme Corp" })).status).toBe(303);
    expect(await (await acme.member.browser.fetch("/orgs/acme")).text()).toContain('<h1 class="ui-vt">Acme Corp</h1>');
  });

  it("opens a workspace on its tab row, with the page it is on marked and the row's script loaded", async () => {
    const env = await setup();
    const acme = await acmeWithAdmin(env);
    const html = await (await acme.member.browser.fetch("/orgs/acme")).text();
    expect(html).toContain('<nav class="ui-tabs" aria-label="Workspace"><a class="ui-tab" href="/orgs/acme" aria-current="page">Overview</a>');
    expect(html).toContain('<script src="/assets/tabs.js" referrerpolicy="no-referrer" defer></script>');
    expect(html).not.toMatch(/ui-tabs[^>]*>[^<]*·/);
    // A page with no tab row does not load it.
    expect(await (await acme.member.browser.fetch("/")).text()).not.toContain("/assets/tabs.js");
  });
});

describe("invitations", () => {
  async function invite(env: Env, acme: Org, email: string, role = "member") {
    const res = await acme.owner.browser.post("/orgs/acme/invite", { email, role });
    expect(res.status).toBe(303);
    const link = lastLink(env, email, "invitation");
    expect(link).toMatch(new RegExp(`^${ISSUER}/invite/inv_`));
    return new URL(link).pathname;
  }

  it("lets the invited, verified address join with the invited role", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const path = await invite(env, acme, "new@example.com", "admin");
    expect(env.mail.at(-1)!.subject).toBe("Join ACME on Admetos");
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).toContain('new@example.com<small>Invited</small></span></span></th><td data-label="Role"><span>Admin</span>');

    // Signed out: sign in first, then come back.
    const stranger = new Browser(env);
    expect(location(await stranger.fetch(path))).toBe(`${ISSUER}/login?next=${encodeURIComponent(path)}`);

    const invitee = await person(env, "new@example.com");
    const page = await invitee.browser.fetch(path);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<h1>Join ACME</h1>");
    const joined = await invitee.browser.post(path, {});
    expect(location(joined)).toBe(`${ISSUER}/orgs/acme`);
    expect(roleOf(env, acme.id, "new@example.com")).toBe("admin");
    // Used once: the link now just opens the org.
    expect(location(await invitee.browser.fetch(path))).toBe(`${ISSUER}/orgs/acme`);
  });

  it("refuses another address and an unverified one", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const path = await invite(env, acme, "new@example.com");

    const other = await person(env, "other@example.com");
    expect((await other.browser.fetch(path)).status).toBe(403);
    expect((await other.browser.post(path, {})).status).toBe(403);

    const unverified = await person(env, "new@example.com", { verified: false });
    expect(location(await unverified.browser.fetch(path))).toBe(`${ISSUER}/verify?next=${encodeURIComponent(path)}`);
    expect(location(await unverified.browser.post(path, {}))).toBe(`${ISSUER}/verify?next=${encodeURIComponent(path)}`);
    // Better Auth's own endpoint refuses too.
    const direct = await unverified.browser.fetch("/organization/accept-invitation", {
      method: "POST",
      headers: { origin: ISSUER, "content-type": "application/json" },
      body: JSON.stringify({ invitationId: path.split("/").pop() }),
    });
    expect(direct.status).toBe(403);

    expect(memberRows(env, acme.id).map((m) => m.email).sort()).toEqual([acme.member.email, acme.owner.email].sort());
  });

  it("lets admins invite up to their own role, and cancel", async () => {
    const env = await setup();
    const acme = await acmeWithAdmin(env);
    expect((await acme.admin.browser.post("/orgs/acme/invite", { email: "boss@example.com", role: "owner" })).status).toBe(403);
    expect((await acme.member.browser.post("/orgs/acme/invite", { email: "pal@example.com", role: "member" })).status).toBe(403);
    expect(env.mail.filter((m) => m.tag === "invitation")).toHaveLength(0);

    expect((await acme.admin.browser.post("/orgs/acme/invite", { email: "pal@example.com", role: "admin" })).status).toBe(303);
    const id = new URL(lastLink(env, "pal@example.com", "invitation")).pathname.split("/").pop()!;
    expect((await acme.admin.browser.post("/orgs/acme/invitations/cancel", { invitation: id })).status).toBe(303);
    const pal = await person(env, "pal@example.com");
    expect((await pal.browser.fetch(`/invite/${id}`)).status).toBe(410);
  });

  it("fails closed when mail cannot be sent, and withdraws the invitation", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const app = createApp(env.auth, ISSUER, { mailer: unconfiguredMailer("test"), forgotFloorMs: 0 });
    const res = await app.request(`${ISSUER}/orgs/acme/invite`, {
      method: "POST",
      headers: { origin: ISSUER, cookie: acme.owner.browser.cookieHeader(), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "new@example.com", role: "member" }).toString(),
    });
    expect(res.status).toBe(502);
    const rows = env.sqlite.prepare(`select "status" from "invitation"`).all() as { status: string }[];
    expect(rows.map((r) => r.status)).toEqual(["canceled"]);
  });
});

describe("org boundaries", () => {
  it("refuses people outside the org, and ids from another org", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const globex = await org(env, "globex");
    const acmeMember = memberId(env, acme.id, acme.member.email);

    expect((await globex.owner.browser.fetch("/orgs/acme")).status).toBe(403);
    expect((await globex.owner.browser.fetch("/orgs/nowhere")).status).toBe(403);
    expect((await globex.owner.browser.post("/orgs/acme/members/remove", { member: acmeMember })).status).toBe(403);
    expect((await globex.owner.browser.post("/orgs/acme/rename", { name: "Owned" })).status).toBe(403);
    expect((await globex.owner.browser.post("/orgs/acme/invite", { email: "x@example.com" })).status).toBe(403);
    // Globex's owner, naming an acme member through globex's own page.
    expect((await globex.owner.browser.post("/orgs/globex/members/remove", { member: acmeMember })).status).toBe(404);
    expect((await globex.owner.browser.post("/orgs/globex/members/role", { member: acmeMember, role: "admin" })).status).toBe(404);
    expect(roleOf(env, acme.id, acme.member.email)).toBe("member");

    await acme.owner.browser.post("/orgs/acme/invite", { email: "new@example.com" });
    const id = new URL(lastLink(env, "new@example.com", "invitation")).pathname.split("/").pop()!;
    expect((await globex.owner.browser.post("/orgs/globex/invitations/cancel", { invitation: id })).status).toBe(404);
    expect((env.sqlite.prepare(`select "status" from "invitation"`).get() as { status: string }).status).toBe("pending");
    expect((await (await acme.owner.browser.fetch("/orgs/acme")).text())).toContain('<h1 class="ui-vt">ACME</h1>');
  });

  it("refuses every console post from another origin", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const forged = (path: string, form: Record<string, string>) =>
      acme.owner.browser.fetch(path, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
      });
    const member = memberId(env, acme.id, acme.member.email);
    const posts: [string, Record<string, string>][] = [
      ["/orgs", { name: "Evil", slug: "evil" }],
      ["/orgs/acme/members/role", { member, role: "owner" }],
      ["/orgs/acme/members/remove", { member }],
      ["/orgs/acme/invite", { email: "evil@example.com", role: "owner" }],
      ["/orgs/acme/invitations/cancel", { invitation: "inv_x" }],
      ["/orgs/acme/rename", { name: "Evil" }],
      ["/orgs/acme/apps/remove", { app: "notes" }],
      ["/sessions/end", { session: "ses_x" }],
      ["/invite/inv_x", {}],
    ];
    for (const [path, form] of posts) expect((await forged(path, form)).status, path).toBe(403);
    expect(roleOf(env, acme.id, acme.member.email)).toBe("member");
    expect(env.mail.filter((m) => m.tag === "invitation")).toHaveLength(0);
    expect(env.sqlite.prepare(`select count(*) as n from "organization" where "metadata" is null`).get()).toEqual({ n: 1 });
  });
});

describe("sessions", () => {
  it("lists your sessions and ending one sends back-channel logout to the apps it signed in to", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    // A session that signed in to Notes.
    const laptop = new Browser(env);
    const pending = await startAuthorize(app, { scopes: ["openid", "profile", "email", "org:read"] });
    const consentStep = await signUpThroughPages(env, laptop, pending, { email: "ada@example.com", org: "acme" });
    const code = new URL(await consent(laptop, consentStep.url)).searchParams.get("code")!;
    const tokens = await exchange(env, app, code, pending.verifier);
    const access = await (await verifier(env, appAudience("notes"))).verifyAccessToken(tokens.json.access_token as string);

    // The same person on another device.
    const phone = new Browser(env);
    // A minute later: a new code is sent at most once a minute per address.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 61_000));
    expect((await signInWithCode(env, phone, "ada@example.com")).status).toBe(303);
    const page = await (await phone.fetch("/")).text();
    expect(page).toContain("This device");
    expect(page).not.toContain(phone.cookieHeader().split("=")[1]!.split(".")[0]!);
    const ids = [...page.matchAll(/name="session" value="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual([access.sid]);

    // Someone else cannot end it.
    const mallory = await person(env, "mallory@example.com");
    expect((await mallory.browser.post("/sessions/end", { session: access.sid! })).status).toBe(400);
    expect(env.deliveries).toHaveLength(0);

    expect(location(await phone.post("/sessions/end", { session: access.sid! }))).toBe(`${ISSUER}/`);
    expect(env.deliveries).toHaveLength(1);
    const logout = await (await verifier(env, app.clientId)).verifyLogoutToken(env.deliveries[0]!.token);
    expect(logout.sid).toBe(access.sid);
    expect(location(await laptop.fetch("/"))).toBe(`${ISSUER}/login`);
    expect((await phone.fetch("/")).status).toBe(200);
  });
});

describe("deleting an org", () => {
  it("runs the same cleanup through the plugin's endpoint, and never deletes a personal workspace", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const call = (body: unknown) =>
      acme.owner.browser.fetch("/organization/delete", {
        method: "POST",
        headers: { origin: ISSUER, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const personal = env.sqlite.prepare(`select o."id" from "organization" o join "member" m on m."organizationId" = o."id" where m."userId" = ? and o."id" != ?`).get(acme.owner.id, acme.id) as { id: string };
    expect((await call({ organizationId: personal.id })).status).toBeGreaterThanOrEqual(400);
    expect(env.sqlite.prepare(`select count(*) as n from "organization" where "id" = ?`).get(personal.id)).toEqual({ n: 1 });
    expect((await call({ organizationId: acme.id })).status).toBe(200);
    expect(env.sqlite.prepare(`select count(*) as n from "organization" where "id" = ?`).get(acme.id)).toEqual({ n: 0 });
    expect(env.sqlite.prepare(`select count(*) as n from "auditLog" where "action" = 'organization.deleted'`).get()).toEqual({ n: 1 });
  });
});

describe("apps and leaving", () => {
  it("shows every member the org's apps, with Remove only for owners and admins", async () => {
    const env = await setup();
    await register(env, manifest({ scopes: ["openid", "org:read"] }));
    const acme = await org(env, "acme");
    expect((await acme.owner.browser.post("/install", { app: "notes", organizationId: acme.id })).status).toBe(303);
    const memberView = await (await acme.member.browser.fetch("/orgs/acme")).text();
    expect(memberView).toContain('<li class="ui-row"><span class="ui-row-main"><span class="ui-row-title">Notes</span></span></li>');
    expect(memberView).not.toContain("/apps/remove");
    expect(memberView).not.toContain('id="settings-h"');
    expect((await acme.member.browser.post("/orgs/acme/apps/remove", { app: "notes" })).status).toBe(403);
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).toContain("/apps/remove");
  });

  it("lets anyone but the last owner leave", async () => {
    const env = await setup();
    const acme = await acmeWithAdmin(env);
    const leave = `<form method="post" action="/orgs/acme/leave">`;
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).not.toContain(leave);
    const refused = await acme.owner.browser.post("/orgs/acme/leave", {});
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain(LAST_OWNER);
    expect(roleOf(env, acme.id, acme.owner.email)).toBe("owner");

    expect(await (await acme.member.browser.fetch("/orgs/acme")).text()).toContain(leave);
    expect(location(await acme.member.browser.post("/orgs/acme/leave", {}))).toBe(`${ISSUER}/`);
    expect(roleOf(env, acme.id, acme.member.email)).toBeUndefined();
    expect((await acme.member.browser.fetch("/orgs/acme")).status).toBe(403);

    // With a second owner, the first may go.
    await acme.owner.browser.post("/orgs/acme/members/role", { member: memberId(env, acme.id, acme.admin.email), role: "owner" });
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).toContain(leave);
    expect((await acme.owner.browser.post("/orgs/acme/leave", {})).status).toBe(303);
    expect(roleOf(env, acme.id, acme.owner.email)).toBeUndefined();
  });
});

describe("losing access to an org", () => {
  /** Ada signs in to Notes in acme with offline_access; Owen owns acme. */
  async function adaInAcme() {
    const env = await setup();
    const app = await register(env, manifest());
    const browser = new Browser(env);
    const pending = await startAuthorize(app, { scopes: ["openid", "email", "offline_access", "org:read"] });
    const consentStep = await signUpThroughPages(env, browser, pending, { email: "ada@example.com", org: "acme" });
    const code = new URL(await consent(browser, consentStep.url)).searchParams.get("code")!;
    const tokens = await exchange(env, app, code, pending.verifier);
    const orgId = (env.sqlite.prepare(`select "id" from "organization" where "slug" = 'acme'`).get() as { id: string }).id;
    const owen = await person(env, "owen@example.com");
    await env.auth.api.addMember({ body: { userId: owen.id, organizationId: orgId, role: "owner" } });
    return { env, app, browser, orgId, owen, refreshToken: tokens.json.refresh_token as string };
  }

  function access(env: Env, orgId: string) {
    const live = env.sqlite.prepare(`select count(*) as n from "oauthRefreshToken" where "referenceId" = ? and "revoked" is null`).get(orgId) as { n: number };
    const consents = env.sqlite.prepare(`select count(*) as n from "oauthConsent" where "referenceId" = ?`).get(orgId) as { n: number };
    return { live: live.n, consents: consents.n };
  }

  async function refresh(s: Awaited<ReturnType<typeof adaInAcme>>) {
    return tokenRequest(s.env, s.app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: s.refreshToken }));
  }

  it("ends a removed member's refresh tokens and consents there", async () => {
    const s = await adaInAcme();
    expect(access(s.env, s.orgId)).toEqual({ live: 1, consents: 1 });
    expect((await s.owen.browser.post("/orgs/acme/members/remove", { member: memberId(s.env, s.orgId, "ada@example.com") })).status).toBe(303);
    expect(access(s.env, s.orgId)).toEqual({ live: 0, consents: 0 });
    expect((await refresh(s)).status).toBeGreaterThanOrEqual(400);
  });

  it("ends them when the member leaves, from the console or the plugin's endpoint", async () => {
    const s = await adaInAcme();
    expect(location(await s.browser.post("/orgs/acme/leave", {}))).toBe(`${ISSUER}/`);
    expect(access(s.env, s.orgId)).toEqual({ live: 0, consents: 0 });
    expect((await refresh(s)).status).toBeGreaterThanOrEqual(400);

    const t = await adaInAcme();
    const res = await t.browser.fetch("/organization/leave", {
      method: "POST",
      headers: { origin: ISSUER, "content-type": "application/json" },
      body: JSON.stringify({ organizationId: t.orgId }),
    });
    expect(res.status).toBe(200);
    expect(access(t.env, t.orgId)).toEqual({ live: 0, consents: 0 });
  });

  it("leaves the member's access in other orgs alone", async () => {
    const s = await adaInAcme();
    s.env.sqlite.prepare(`update "oauthRefreshToken" set "referenceId" = 'org_other'`).run();
    await s.owen.browser.post("/orgs/acme/members/remove", { member: memberId(s.env, s.orgId, "ada@example.com") });
    const other = s.env.sqlite.prepare(`select count(*) as n from "oauthRefreshToken" where "revoked" is null`).get() as { n: number };
    expect(other.n).toBe(1);
  });
});
