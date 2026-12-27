import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_DATA, ACCOUNTS_EVENT_TYPES, MAX_TEAMS_PER_MEMBER, accountsUrn, membershipChangeApplies, type EventEnvelope } from "@admetos/contracts";
import type { BusPublisher, OutboxOrg } from "../src/outbox.js";
import { peopleCount } from "../src/pages.js";
import { addTeamMember, createTeam, deleteTeam, listTeams, removeTeamMember, teamsOfMember, NO_TEAMS_IN_PERSONAL, NOT_A_MEMBER, TEAM_NAME_TAKEN, TOO_MANY_TEAMS_FOR_MEMBER } from "../src/teams.js";
import { Browser, ISSUER, appAudience, consent, exchange, manifest, org, person, register, setup, signUpThroughPages, startAuthorize, tokenRequest, verifier, type Env } from "./helpers.js";

function recordingBus() {
  const sent: { org: OutboxOrg; events: EventEnvelope[] }[] = [];
  const bus: BusPublisher = {
    async publish(o, events) {
      sent.push({ org: o, events });
    },
  };
  return { bus, events: () => sent.flatMap((s) => s.events) };
}

async function drained(env: Env): Promise<EventEnvelope[]> {
  const r = recordingBus();
  await env.auth.security.outbox.drain(r.bus);
  return r.events();
}

function teamIdNamed(env: Env, orgId: string, name: string): string {
  return (env.sqlite.prepare(`select "id" from "orgTeam" where "organizationId" = ? and "name" = ?`).get(orgId, name) as { id: string }).id;
}

const acmeOrg = (a: { id: string }) => ({ id: a.id, slug: "acme", name: "ACME", personal: false });

describe("teams in a workspace (ADR 0042)", () => {
  it("an owner makes a team on the workspace page and puts a member in it; the member's whole footing is published", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    await drained(env);
    expect((await acme.owner.browser.post("/orgs/acme/teams/create", { name: "Design" })).status).toBe(303);
    const team = teamIdNamed(env, acme.id, "Design");
    expect(team).toMatch(/^tem_[0-9a-z]{26}$/);
    expect((await acme.owner.browser.post("/orgs/acme/teams/add", { team, user: acme.member.id })).status).toBe(303);

    const events = await drained(env);
    expect(events.map((e) => e.type)).toEqual([ACCOUNTS_EVENT_TYPES.teamUpdated, ACCOUNTS_EVENT_TYPES.memberTeamsChanged]);
    expect(events[0]).toMatchObject({ subject: accountsUrn("team", team), data: { org: acme.id, teamId: team, name: "Design", by: acme.owner.id } });
    const footing = ACCOUNTS_EVENT_DATA[ACCOUNTS_EVENT_TYPES.memberTeamsChanged].parse(events[1]!.data);
    // Added to the workspace (1), then to the team (2).
    expect(footing).toEqual({ org: acme.id, userId: acme.member.id, role: "member", teams: [team], by: acme.owner.id, membershipVersion: 2 });
    expect(events[1]!.subject).toBe(accountsUrn("person", acme.member.id));
    expect(JSON.stringify(events)).not.toContain(acme.member.email);

    // The member sees the team and its people; they cannot change it.
    const page = await (await acme.member.browser.fetch("/orgs/acme")).text();
    expect(page).toContain('id="teams-h">Teams');
    expect(page).toContain("Design");
    expect(page).not.toContain("/teams/create");
    expect((await acme.member.browser.post("/orgs/acme/teams/create", { name: "Mine" })).status).toBe(403);
    expect((await acme.member.browser.post("/orgs/acme/teams/remove", { team, user: acme.member.id })).status).toBe(403);

    const audit = env.sqlite.prepare(`select "action" from "auditLog" where "organizationId" = ? and "action" like 'team.%' order by "seq"`).all(acme.id) as { action: string }[];
    expect(audit.map((a) => a.action)).toEqual(["team.created", "team.member_added"]);
  });

  it("a personal workspace has no teams, and its page says nothing about them", async () => {
    const env = await setup();
    const solo = await person(env, "solo@example.com");
    const personal = env.sqlite.prepare(`select o."id", o."slug" from "organization" o join "member" m on m."organizationId" = o."id" where m."userId" = ?`).get(solo.id) as { id: string; slug: string } | undefined;
    if (personal) {
      const made = await createTeam(env.auth.security, { id: personal.id, slug: personal.slug, name: "Solo", personal: true }, "Mine", solo.id);
      expect(made).toEqual({ refusal: NO_TEAMS_IN_PERSONAL });
      const page = await (await solo.browser.fetch(`/orgs/${personal.slug}`)).text();
      expect(page).not.toContain("Teams");
    }
    // Whichever way the account was made, no team row exists for it.
    expect((env.sqlite.prepare(`select count(*) as n from "orgTeam"`).get() as { n: number }).n).toBe(0);
  });

  it("holds its invariants: one name per workspace, only members, at most the claim's bound", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const other = await org(env, "other");
    const o = acmeOrg(acme);
    const made = await createTeam(env.auth.security, o, "Design", acme.owner.id);
    expect("id" in made).toBe(true);
    expect(await createTeam(env.auth.security, o, "design", acme.owner.id)).toEqual({ refusal: TEAM_NAME_TAKEN });
    const team = (made as { id: string }).id;
    // Someone from another workspace cannot be put in it.
    expect(await addTeamMember(env.auth.security, o, team, other.member.id, acme.owner.id)).toBe(NOT_A_MEMBER);
    // A team of another workspace cannot be reached from this one.
    const foreign = (await createTeam(env.auth.security, { ...acmeOrg(other), slug: "other" }, "Ops", other.owner.id)) as { id: string };
    expect(await addTeamMember(env.auth.security, o, foreign.id, acme.member.id, acme.owner.id)).toBeDefined();
    // At most MAX_TEAMS_PER_MEMBER teams per person.
    for (let i = 0; i < MAX_TEAMS_PER_MEMBER; i++) {
      const t = (await createTeam(env.auth.security, o, `Team ${i}`, acme.owner.id)) as { id: string };
      expect(await addTeamMember(env.auth.security, o, t.id, acme.member.id, acme.owner.id)).toBeUndefined();
    }
    expect(await addTeamMember(env.auth.security, o, team, acme.member.id, acme.owner.id)).toBe(TOO_MANY_TEAMS_FOR_MEMBER);
    expect(await teamsOfMember(env.auth.security.db, acme.id, acme.member.id)).toHaveLength(MAX_TEAMS_PER_MEMBER);
    // Adding twice changes nothing and publishes nothing more.
    const before = (await drained(env)).length;
    expect(before).toBeGreaterThan(0);
    const first = (await listTeams(env.auth.security.db, acme.id)).find((t) => t.name === "Team 0")!;
    expect(await addTeamMember(env.auth.security, o, first.id, acme.member.id, acme.owner.id)).toBeUndefined();
    expect(await drained(env)).toEqual([]);
  });

  it("puts the person's teams on their tokens, read with the membership version", async () => {
    const env = await setup();
    const app = await register(env, manifest());
    const browser = new Browser(env);
    const pending = await startAuthorize(app, { scopes: ["openid", "profile", "email", "offline_access", "org:read"] });
    const consentStep = await signUpThroughPages(env, browser, pending, { email: "ada@example.com", org: "acme" });
    const code = new URL(await consent(browser, consentStep.url)).searchParams.get("code")!;
    const tokens = await exchange(env, app, code, pending.verifier);
    const v = await verifier(env, appAudience("notes"));
    const before = await v.verifyAccessToken(tokens.json.access_token as string);
    expect(before.org.teams).toBeUndefined();

    const orgRow = env.sqlite.prepare(`select "id" from "organization" where "slug" = 'acme'`).get() as { id: string };
    const ada = before.sub;
    const o = { id: orgRow.id, slug: "acme", name: "acme", personal: false };
    const b = (await createTeam(env.auth.security, o, "B", ada)) as { id: string };
    const a = (await createTeam(env.auth.security, o, "A", ada)) as { id: string };
    await addTeamMember(env.auth.security, o, b.id, ada, ada);
    await addTeamMember(env.auth.security, o, a.id, ada, ada);

    const refreshed = await tokenRequest(env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string }));
    expect(refreshed.status, JSON.stringify(refreshed.json)).toBe(200);
    const after = await v.verifyAccessToken(refreshed.json.access_token as string);
    expect(after.org.teams).toEqual([a.id, b.id].sort());
    // Created (1), then two team changes: the token is stamped with the version its teams belong to.
    expect(after.org.membershipVersion).toBe(3);
    expect(ISSUER).toBeTruthy();
  });

  it("removing a person from the workspace takes them out of every team, said by member.removed alone", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const o = acmeOrg(acme);
    const t = (await createTeam(env.auth.security, o, "Design", acme.owner.id)) as { id: string };
    await addTeamMember(env.auth.security, o, t.id, acme.member.id, acme.owner.id);
    await drained(env);
    const memberRow = env.sqlite.prepare(`select "id" from "member" where "userId" = ? and "organizationId" = ?`).get(acme.member.id, acme.id) as { id: string };
    expect((await acme.owner.browser.post("/orgs/acme/members/remove", { member: memberRow.id })).status).toBe(303);
    expect(await teamsOfMember(env.auth.security.db, acme.id, acme.member.id)).toEqual([]);
    const events = await drained(env);
    expect(events.map((e) => e.type)).toEqual([ACCOUNTS_EVENT_TYPES.memberRemoved]);
    expect((events[0]!.data as { membershipVersion: number }).membershipVersion).toBe(3);
  });

  it("a role change carries the teams, so any event is the whole footing", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const o = acmeOrg(acme);
    const t = (await createTeam(env.auth.security, o, "Design", acme.owner.id)) as { id: string };
    await addTeamMember(env.auth.security, o, t.id, acme.member.id, acme.owner.id);
    await drained(env);
    const memberRow = env.sqlite.prepare(`select "id" from "member" where "userId" = ? and "organizationId" = ?`).get(acme.member.id, acme.id) as { id: string };
    await acme.owner.browser.post("/orgs/acme/members/role", { member: memberRow.id, role: "admin" });
    const [changed] = await drained(env);
    expect(changed!.data).toMatchObject({ role: "admin", teams: [t.id], membershipVersion: 3 });
  });

  it("deleting a team publishes each member's new footing before team.deleted", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const o = acmeOrg(acme);
    const t = (await createTeam(env.auth.security, o, "Design", acme.owner.id)) as { id: string };
    await addTeamMember(env.auth.security, o, t.id, acme.member.id, acme.owner.id);
    await addTeamMember(env.auth.security, o, t.id, acme.owner.id, acme.owner.id);
    await drained(env);
    expect(await deleteTeam(env.auth.security, o, t.id, acme.owner.id)).toBeUndefined();
    const events = await drained(env);
    expect(events.map((e) => e.type)).toEqual([ACCOUNTS_EVENT_TYPES.memberTeamsChanged, ACCOUNTS_EVENT_TYPES.memberTeamsChanged, ACCOUNTS_EVENT_TYPES.teamDeleted]);
    expect(events.slice(0, 2).every((e) => (e.data as { teams: string[] }).teams.length === 0)).toBe(true);
    expect(await listTeams(env.auth.security.db, acme.id)).toEqual([]);
  });

  it("whatever the order of a person's changes, the event with the highest version is what Accounts holds", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const o = acmeOrg(acme);
    const ids: string[] = [];
    for (const name of ["A", "B", "C"]) ids.push(((await createTeam(env.auth.security, o, name, acme.owner.id)) as { id: string }).id);
    await drained(env);
    // Interleave adds and removes without awaiting each other, as concurrent requests would.
    const ops = [0, 1, 2, 0, 1, 2, 1, 0].map((i, n) => (n % 3 === 2 ? removeTeamMember : addTeamMember)(env.auth.security, o, ids[i]!, acme.member.id, acme.owner.id));
    await Promise.all(ops);
    const footings = (await drained(env))
      .filter((e) => e.type === ACCOUNTS_EVENT_TYPES.memberTeamsChanged)
      .map((e) => e.data as { teams: string[]; membershipVersion: number });
    // A product applying them in reverse order, under the version guard, ends where Accounts is.
    let mark: number | undefined;
    let held: string[] = [];
    for (const f of [...footings].reverse()) {
      if (!membershipChangeApplies(mark, f.membershipVersion)) continue;
      held = f.teams;
      mark = Math.max(mark ?? 0, f.membershipVersion);
    }
    expect(held).toEqual(await teamsOfMember(env.auth.security.db, acme.id, acme.member.id));
  });
});

describe("the members table (Ingot 03)", () => {
  it("counts people and invitations apart, as the Admetos app does", () => {
    expect(peopleCount(4, 1)).toBe("4 people, 1 invited");
    expect(peopleCount(1, 0)).toBe("1 person");
    expect(peopleCount(2, 3)).toBe("2 people, 3 invited");
  });


  it("shows owners and admins two-step and last activity, with the role changed in its row; members see neither", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    env.sqlite.prepare(`update "user" set "twoFactorEnabled" = 1 where "id" = ?`).run(acme.owner.id);
    await acme.owner.browser.post("/orgs/acme/teams/create", { name: "Design" });
    await acme.owner.browser.post("/orgs/acme/teams/add", { team: teamIdNamed(env, acme.id, "Design"), user: acme.member.id });

    const res = await acme.owner.browser.fetch("/orgs/acme");
    const owner = await res.text();
    expect(owner).toContain('<table class="ac-members">');
    expect(owner).toContain('<th scope="col">Approves for</th>');
    expect(owner).toContain('<span class="ac-chip" title="Design">Design</span>');
    // Off is worded and tinted; on is a word too, never a dot.
    expect(owner).toContain('<td data-label="Two-step"><span class="ui-state" data-tone="good">On</span></td>');
    expect(owner).toContain('<span class="ui-state" data-tone="bad">Off</span>');
    expect(owner).toMatch(/<td data-label="Active"><time datetime="[^"]+">Today<\/time><\/td>/);
    expect(owner).toContain(`aria-label="Role of ${acme.member.email}" data-autosubmit`);
    expect(owner).toContain(`aria-label="Remove ${acme.member.email}"`);
    // Every button in the row is the console's control, never a pill of its own.
    expect(owner).toContain(`<button type="submit" class="ui-btn rounded-control ac-nojs" aria-label="Save role of ${acme.member.email}">Save</button>`);
    expect(owner).toContain(`<button type="submit" class="ui-btn rounded-control" data-destructive aria-label="Remove ${acme.member.email}">`);
    expect(owner).toContain('<summary class="ui-btn rounded-control"');
    // Row actions share one column, and the count names people and invitations apart.
    expect(owner).toContain('<td class="ac-act"><details class="ac-menu">');
    expect(owner).toMatch(/<h2 class="ui-panel-h" id="members-h">Members <span class="ui-count">\d+ (person|people)(, \d+ invited)?<\/span><\/h2>/);
    // The one script it loads is this origin's, and only for those who can change roles.
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(owner).toContain('<script src="/assets/members.js" referrerpolicy="no-referrer" defer></script>');
    const script = await acme.owner.browser.fetch("/assets/members.js");
    expect(script.headers.get("content-type")).toContain("javascript");

    const memberRes = await acme.member.browser.fetch("/orgs/acme");
    const member = await memberRes.text();
    expect(member).toContain('<table class="ac-members">');
    expect(member).toContain('<span class="ac-chip" title="Design">Design</span>');
    expect(member).not.toContain("Two-step");
    expect(member).not.toContain('data-label="Active"');
    // Members get no role-change behaviour: not the role script, not its endpoint. Their page loads only the squircle
    // engine (STANDARD.md section 6) and the tab row's script, both from this origin.
    expect(member).not.toContain("/members/role");
    expect(member).not.toContain("/assets/members.js");
    expect(member).not.toContain("data-autosubmit");
    expect(member.match(/<script\b[^>]*>/g)).toEqual(['<script src="/assets/squircles.js" referrerpolicy="no-referrer" defer>', '<script src="/assets/tabs.js" referrerpolicy="no-referrer" defer>']);
    expect(member).not.toMatch(/<script\b[^>]*>[^<]/);
    const memberCsp = memberRes.headers.get("content-security-policy") ?? "";
    expect(memberCsp).toContain("script-src 'self';");
    expect(memberCsp).not.toContain("unsafe-inline");
  });
});
