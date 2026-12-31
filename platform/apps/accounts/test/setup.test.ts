import { describe, expect, it } from "vitest";
import { ACCOUNTS_AUDIENCE, ACCOUNTS_EVENT_TYPES, AGENT_COLORS, AgentColorState, WorkspaceMembers, WorkspaceSetup, WEB_APP, accountsUrn, agentColorFor } from "@admetos/contracts";
import type { RegisteredApp } from "../src/clients.js";
import { install } from "../src/installations.js";
import { addTeamMember, createTeam } from "../src/teams.js";
import { Browser, ISSUER, follow, location, manifest, org, queryOf, register, setup, startAuthorize, tokenRequest, type Env } from "./helpers.js";

/**
 * Workspace setup as JSON (ADR 0051, src/setup.ts): the Admetos app's Worker
 * reads and saves setup as the person, with a token at the accounts audience.
 */

const WEB_SCOPES = ["openid", "profile", "email", "offline_access", "org:read"];

async function world() {
  const env = await setup();
  const web = await register(env, manifest({ id: WEB_APP, firstParty: true, scopes: WEB_SCOPES }));
  await register(env, manifest({ id: "operate", firstParty: true, scopes: ["openid", "org:read", "context:read"] }));
  await register(env, manifest({ id: "notes", firstParty: false }));
  const acme = await org(env, "acme");
  const globex = await org(env, "globex");
  return { env, web, acme, globex };
}

type World = Awaited<ReturnType<typeof world>>;

/** Sign `who` in to the app in `slug` and trade the refresh token for an accounts token, as the Worker does. */
async function accountsToken(w: World, who: { browser: Browser }, slug: string, orgId: string, app: RegisteredApp = w.web, scopes = WEB_SCOPES): Promise<string> {
  const pending = await startAuthorize(app, { scopes, orgHint: slug });
  let step = await follow(who.browser, pending.url);
  if (new URL(step.url).pathname.startsWith("/select-org")) {
    step = await follow(who.browser, location(await who.browser.post("/select-org", { organizationId: orgId, oauth_query: queryOf(step.url) })));
  }
  const code = new URL(step.url).searchParams.get("code");
  expect(code, step.url).toBeTruthy();
  const tokens = await tokenRequest(w.env, app, new URLSearchParams({ grant_type: "authorization_code", code: code!, code_verifier: pending.verifier, redirect_uri: `https://${app.appId}.example.com/callback` }));
  expect(tokens.status, JSON.stringify(tokens.json)).toBe(200);
  const res = await tokenRequest(w.env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string, resource: ACCOUNTS_AUDIENCE }));
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json.access_token as string;
}

function call(env: Env, path: string, token: string, body?: unknown, key = "intent-0001") {
  return env.app.request(`${ISSUER}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json", "idempotency-key": key }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const count = (env: Env, query: string, ...args: unknown[]) => (env.sqlite.prepare(query).get(...args) as { n: number }).n;
const input = { workspaceName: "  Acme Works ", products: ["operate", "unknown-app"], agent: { name: "Scout", orb: 3 }, client: "codex", invites: ["Ada@Example.com", "bo@example.com"] };

describe("workspace setup", () => {
  it("a fresh workspace reads as not set up", async () => {
    const w = await world();
    const token = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    const res = await call(w.env, "/v1/orgs/acme/setup", token);
    expect(res.status).toBe(200);
    const state = WorkspaceSetup.parse(await res.json());
    expect(state).toEqual({ done: false, workspaceName: "ACME", products: [], agent: null, client: null, invited: 0, mcpUrl: "https://mcp.admetos.org/acme" });
  });

  it("an owner saves it once: the name, the product, the first agent, the client and the invitations", async () => {
    const w = await world();
    const token = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    const res = await call(w.env, `/v1/orgs/${w.acme.id}/setup`, token, input);
    expect(res.status, await res.clone().text()).toBe(200);
    const { state } = (await res.json()) as { state: WorkspaceSetup };
    expect(state).toMatchObject({ done: true, workspaceName: "Acme Works", products: ["operate"], agent: { name: "Scout", orb: 3 }, client: "codex", invited: 2 });
    expect(state.agent!.id).toMatch(/^agt_[a-z0-9]{26}$/);
    // The agent is in the workspace's registry under Govern, as Govern's first token would bind it.
    expect(w.env.sqlite.prepare(`select "organizationId", "appId", "status" from "agentPrincipal" where "agentId" = ?`).get(state.agent!.id)).toEqual({ organizationId: w.acme.id, appId: "govern", status: "active" });
    expect(w.env.mail.filter((m) => m.tag === "invitation").map((m) => m.to).sort()).toEqual(["ada@example.com", "bo@example.com"]);
    const actions = (w.env.sqlite.prepare(`select "action" from "auditLog" where "organizationId" = ? order by "at"`).all(w.acme.id) as { action: string }[]).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["organization.renamed", "installation.created", "agent.created", "member.invited", "workspace.setup"]));
    // And reads back the same.
    expect(await (await call(w.env, "/v1/orgs/acme/setup", token)).json()).toEqual(state);
  });

  it("a repeat with the same key returns the same answer and does nothing again", async () => {
    const w = await world();
    const token = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    const first = await (await call(w.env, "/v1/orgs/acme/setup", token, input)).json();
    const again = await call(w.env, "/v1/orgs/acme/setup", token, input);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect(count(w.env, `select count(*) as "n" from "agentPrincipal" where "organizationId" = ?`, w.acme.id)).toBe(1);
    expect(count(w.env, `select count(*) as "n" from "invitation" where "organizationId" = ?`, w.acme.id)).toBe(2);
    expect(w.env.mail.filter((m) => m.tag === "invitation")).toHaveLength(2);
    // The same key with other answers is a conflict; a new key never makes a second first agent or doubles an invitation.
    expect((await call(w.env, "/v1/orgs/acme/setup", token, { ...input, workspaceName: "Other" })).status).toBe(409);
    const later = (await (await call(w.env, "/v1/orgs/acme/setup", token, input, "intent-0002")).json()) as { state: WorkspaceSetup };
    expect(later.state.agent).toEqual((first as { state: WorkspaceSetup }).state.agent);
    expect(count(w.env, `select count(*) as "n" from "agentPrincipal" where "organizationId" = ?`, w.acme.id)).toBe(1);
    expect(count(w.env, `select count(*) as "n" from "invitation" where "organizationId" = ?`, w.acme.id)).toBe(2);
  });

  it("a member reads setup but cannot save it", async () => {
    const w = await world();
    const token = await accountsToken(w, w.acme.member, "acme", w.acme.id);
    expect((await call(w.env, "/v1/orgs/acme/setup", token)).status).toBe(200);
    const res = await call(w.env, "/v1/orgs/acme/setup", token, input);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "forbidden" });
    expect(w.env.sqlite.prepare(`select "name" from "organization" where "id" = ?`).get(w.acme.id)).toEqual({ name: "ACME" });
    expect(count(w.env, `select count(*) as "n" from "agentPrincipal"`)).toBe(0);
  });

  it("refuses invalid answers and changes nothing", async () => {
    const w = await world();
    const token = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    for (const bad of [
      { ...input, workspaceName: "   " },
      { ...input, agent: { name: "Scout", orb: 99 } },
      { ...input, client: "clippy" },
      { ...input, invites: ["not an address"] },
      { ...input, products: ["notes"] }, // a third-party app is installed from its own page, where its scopes are shown
      { ...input, extra: true },
      "not json",
    ]) {
      const res = await call(w.env, "/v1/orgs/acme/setup", token, bad, `bad-${Math.random().toString(36).slice(2)}`);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    const noKey = await w.env.app.request(`${ISSUER}/v1/orgs/acme/setup`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(input) });
    expect(noKey.status).toBe(400);
    expect(w.env.sqlite.prepare(`select "name" from "organization" where "id" = ?`).get(w.acme.id)).toEqual({ name: "ACME" });
    expect(count(w.env, `select count(*) as "n" from "workspaceSetupIntent"`)).toBe(0);
  });

  it("refuses another workspace, a removed member, and anything but an accounts token", async () => {
    const w = await world();
    const acmeOwner = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    // acme's owner, aiming at globex by slug or id: refused, and globex is untouched.
    for (const path of ["/v1/orgs/globex/setup", `/v1/orgs/${w.globex.id}/setup`]) {
      expect((await call(w.env, path, acmeOwner)).status).toBe(403);
      expect((await call(w.env, path, acmeOwner, input)).status).toBe(403);
    }
    expect(w.env.sqlite.prepare(`select "name" from "organization" where "id" = ?`).get(w.globex.id)).toEqual({ name: "GLOBEX" });
    expect((await call(w.env, "/v1/orgs/nowhere/setup", acmeOwner)).status).toBe(403);

    // A member removed after the token was minted is refused at once.
    const memberToken = await accountsToken(w, w.acme.member, "acme", w.acme.id);
    w.env.sqlite.prepare(`delete from "member" where "organizationId" = ? and "userId" = ?`).run(w.acme.id, w.acme.member.id);
    expect((await call(w.env, "/v1/orgs/acme/setup", memberToken)).status).toBe(403);

    // No token, a garbage token, or the app's own token (another audience): 401.
    expect((await w.env.app.request(`${ISSUER}/v1/orgs/acme/setup`)).status).toBe(401);
    expect((await call(w.env, "/v1/orgs/acme/setup", "nope")).status).toBe(401);
    const pending = await startAuthorize(w.web, { scopes: WEB_SCOPES, orgHint: "acme" });
    const step = await follow(w.acme.owner.browser, pending.url);
    const own = await tokenRequest(w.env, w.web, new URLSearchParams({ grant_type: "authorization_code", code: new URL(step.url).searchParams.get("code")!, code_verifier: pending.verifier, redirect_uri: `https://${WEB_APP}.example.com/callback` }));
    expect((await call(w.env, "/v1/orgs/acme/setup", own.json.access_token as string)).status).toBe(401);
  });

  it("links only the Admetos app's web client to the accounts audience", async () => {
    const w = await world();
    expect(w.web.accountsAudience).toBe(ACCOUNTS_AUDIENCE);
    const other = await register(w.env, manifest({ id: "ledger", firstParty: true, scopes: WEB_SCOPES }));
    expect(other.accountsAudience).toBeUndefined();
    const tokens = await (async () => {
      const pending = await startAuthorize(other, { scopes: WEB_SCOPES, orgHint: "acme" });
      let step = await follow(w.acme.owner.browser, pending.url);
      if (new URL(step.url).pathname.startsWith("/select-org")) step = await follow(w.acme.owner.browser, location(await w.acme.owner.browser.post("/select-org", { organizationId: w.acme.id, oauth_query: queryOf(step.url) })));
      return tokenRequest(w.env, other, new URLSearchParams({ grant_type: "authorization_code", code: new URL(step.url).searchParams.get("code")!, code_verifier: pending.verifier, redirect_uri: "https://ledger.example.com/callback" }));
    })();
    const res = await tokenRequest(w.env, other, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string, resource: ACCOUNTS_AUDIENCE }));
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_target");
  });

  it("a workspace in use before setup existed reads as done, and a personal workspace takes no invitations", async () => {
    const w = await world();
    w.env.sqlite
      .prepare(`insert into "agentPrincipal" ("id", "agentId", "organizationId", "name", "status", "appId", "createdAt", "updatedAt") values ('p1', 'agt_existing01', ?, 'Old', 'active', 'govern', ?, ?)`)
      .run(w.globex.id, Date.now(), Date.now());
    const globex = await accountsToken(w, w.globex.owner, "globex", w.globex.id);
    expect(((await (await call(w.env, "/v1/orgs/globex/setup", globex)).json()) as WorkspaceSetup).done).toBe(true);

    const personal = w.env.sqlite.prepare(`select o."id", o."slug" from "organization" o join "member" m on m."organizationId" = o."id" where m."userId" = ? and o."metadata" like '%personal%'`).get(w.acme.owner.id) as { id: string; slug: string };
    const token = await accountsToken(w, w.acme.owner, personal.slug, personal.id);
    const res = await call(w.env, `/v1/orgs/${personal.slug}/setup`, token, input);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "personal_workspace" });
    expect((await call(w.env, `/v1/orgs/${personal.slug}/setup`, token, { ...input, invites: [] }, "intent-0003")).status).toBe(200);
  });
});

describe("an agent's colour", () => {
  const put = (env: Env, path: string, token: string, body: unknown) =>
    env.app.request(`${ISSUER}${path}`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
  const looks = (env: Env, agentId: string) =>
    (env.sqlite.prepare(`select "envelope" from "eventOutbox" order by "createdAt", rowid`).all() as { envelope: string }[])
      .map((r) => JSON.parse(r.envelope) as { type: string; subject: string; data: Record<string, unknown> })
      .filter((e) => e.type === ACCOUNTS_EVENT_TYPES.agentUpdated && e.subject === accountsUrn("agent", agentId));

  it("is recorded once by setup, changed by an owner or admin, and published each time it changes", async () => {
    const w = await world();
    const token = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    const { state } = (await (await call(w.env, "/v1/orgs/acme/setup", token, input)).json()) as { state: WorkspaceSetup };
    const id = state.agent!.id;
    expect(looks(w.env, id).map((e) => e.data)).toEqual([{ org: w.acme.id, agentId: id, color: "dawn", version: 1, by: w.acme.owner.id }]);

    const path = `/v1/orgs/acme/agents/${id}/color`;
    const res = await put(w.env, path, token, { color: "moss" });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(AgentColorState.parse(await res.json())).toEqual({ agentId: id, color: "moss", version: 2 });
    // Setup reads the one record.
    expect(((await (await call(w.env, "/v1/orgs/acme/setup", token)).json()) as WorkspaceSetup).agent!.orb).toBe(8);
    // The same colour again changes and publishes nothing.
    expect(await (await put(w.env, path, token, { color: "moss" })).json()).toEqual({ agentId: id, color: "moss", version: 2 });
    // Cleared: the agent wears its id's colour, and setup shows that one.
    expect(await (await put(w.env, path, token, { color: null })).json()).toEqual({ agentId: id, color: null, version: 3 });
    expect(((await (await call(w.env, "/v1/orgs/acme/setup", token)).json()) as WorkspaceSetup).agent!.orb).toBe(AGENT_COLORS.indexOf(agentColorFor(id)));
    expect(looks(w.env, id).map((e) => [e.data.color, e.data.version])).toEqual([["dawn", 1], ["moss", 2], [null, 3]]);
    const actions = (w.env.sqlite.prepare(`select "action" from "auditLog" where "organizationId" = ? and "action" = 'agent.updated'`).all(w.acme.id) as unknown[]).length;
    expect(actions).toBe(3);
    // A save repeated later does not repaint it.
    await call(w.env, "/v1/orgs/acme/setup", token, input, "intent-0009");
    expect(looks(w.env, id)).toHaveLength(3);
  });

  it("refuses a member, a colour outside the palette, and an agent of another workspace", async () => {
    const w = await world();
    const token = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    const { state } = (await (await call(w.env, "/v1/orgs/acme/setup", token, input)).json()) as { state: WorkspaceSetup };
    const path = `/v1/orgs/acme/agents/${state.agent!.id}/color`;
    const member = await accountsToken(w, w.acme.member, "acme", w.acme.id);
    expect((await put(w.env, path, member, { color: "moss" })).status).toBe(403);
    expect((await put(w.env, path, token, { color: "neon" })).status).toBe(400);
    expect((await put(w.env, path, token, { colour: "moss" })).status).toBe(400);
    const globex = await accountsToken(w, w.globex.owner, "globex", w.globex.id);
    expect((await put(w.env, `/v1/orgs/globex/agents/${state.agent!.id}/color`, globex, { color: "moss" })).status).toBe(404);
    expect((await put(w.env, "/v1/orgs/acme/agents/agt_nobody/color", token, { color: "moss" })).status).toBe(404);
    expect(looks(w.env, state.agent!.id)).toHaveLength(1);
  });
});

describe("a workspace's members as JSON", () => {
  it("every member reads people and teams; only owners and admins see last activity and invitations", async () => {
    const w = await world();
    const o = { id: w.acme.id, slug: "acme", name: "ACME", personal: false };
    const design = (await createTeam(w.env.auth.security, o, "Design", w.acme.owner.id)) as { id: string };
    expect(await addTeamMember(w.env.auth.security, o, design.id, w.acme.member.id, w.acme.owner.id)).toBeUndefined();
    const owner = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    expect((await call(w.env, "/v1/orgs/acme/setup", owner, { ...input, products: [], agent: null, client: null, invites: ["ada@example.com"] })).status).toBe(200);

    const asOwner = await call(w.env, `/v1/orgs/${w.acme.id}/members`, owner);
    expect(asOwner.status).toBe(200);
    const all = WorkspaceMembers.parse(await asOwner.json());
    expect(all.members.map((m) => [m.userId, m.email, m.role, m.teams])).toEqual([
      [w.acme.owner.id, "owner@acme.example", "owner", []],
      [w.acme.member.id, "member@acme.example", "member", [design.id]],
    ]);
    expect(all.teams).toEqual([{ id: design.id, name: "Design", members: 1 }]);
    expect(all.members.every((m) => m.lastActiveAt !== undefined)).toBe(true);
    expect(all.invitations).toEqual([{ id: expect.any(String), email: "ada@example.com", role: "member" }]);

    const member = await accountsToken(w, w.acme.member, "acme", w.acme.id);
    const asMember = await call(w.env, "/v1/orgs/acme/members", member);
    expect(asMember.status).toBe(200);
    const seen = (await asMember.json()) as Record<string, unknown> & { members: Record<string, unknown>[] };
    expect(seen.invitations).toBeUndefined();
    expect(seen.members.every((m) => !("lastActiveAt" in m))).toBe(true);
    expect(WorkspaceMembers.parse(seen).members.map((m) => [m.email, m.teams])).toEqual([
      ["owner@acme.example", []],
      ["member@acme.example", [design.id]],
    ]);
    expect(WorkspaceMembers.parse(seen).teams).toEqual(all.teams);
  });

  it("refuses a non-member, another workspace, a token without org:read, and anything but an accounts token", async () => {
    const w = await world();
    const acmeOwner = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    for (const path of ["/v1/orgs/globex/members", `/v1/orgs/${w.globex.id}/members`, "/v1/orgs/nowhere/members"]) {
      const res = await call(w.env, path, acmeOwner);
      expect(res.status).toBe(403);
      expect(JSON.stringify(await res.json())).not.toContain("globex.example");
    }
    const memberToken = await accountsToken(w, w.acme.member, "acme", w.acme.id);
    w.env.sqlite.prepare(`delete from "member" where "organizationId" = ? and "userId" = ?`).run(w.acme.id, w.acme.member.id);
    expect((await call(w.env, "/v1/orgs/acme/members", memberToken)).status).toBe(403);

    // Without org:read no accounts token is minted at all, so none can read members.
    await expect(accountsToken(w, w.acme.owner, "acme", w.acme.id, w.web, ["openid", "profile", "email", "offline_access"])).rejects.toThrow(/invalid_scope/);

    expect((await w.env.app.request(`${ISSUER}/v1/orgs/acme/members`)).status).toBe(401);
    expect((await call(w.env, "/v1/orgs/acme/members", "nope")).status).toBe(401);
    const pending = await startAuthorize(w.web, { scopes: WEB_SCOPES, orgHint: "acme" });
    const step = await follow(w.acme.owner.browser, pending.url);
    const own = await tokenRequest(w.env, w.web, new URLSearchParams({ grant_type: "authorization_code", code: new URL(step.url).searchParams.get("code")!, code_verifier: pending.verifier, redirect_uri: `https://${WEB_APP}.example.com/callback` }));
    expect((await call(w.env, "/v1/orgs/acme/members", own.json.access_token as string)).status).toBe(401);
  });

  it("a personal workspace has no teams", async () => {
    const w = await world();
    const personal = w.env.sqlite.prepare(`select o."id", o."slug" from "organization" o join "member" m on m."organizationId" = o."id" where m."userId" = ? and o."metadata" like '%personal%'`).get(w.acme.owner.id) as { id: string; slug: string };
    const token = await accountsToken(w, w.acme.owner, personal.slug, personal.id);
    const res = await call(w.env, `/v1/orgs/${personal.slug}/members`, token);
    expect(res.status).toBe(200);
    const body = WorkspaceMembers.parse(await res.json());
    expect(body.teams).toEqual([]);
    expect(body.members).toEqual([expect.objectContaining({ userId: w.acme.owner.id, role: "owner", teams: [] })]);
  });
});

describe("openers (ADR 0053 decision 25)", () => {
  const FILE = "urn:admetos:drive:file:fil_abcdefgh12345678";
  const opensOf = (app: string) => [{ label: `${app} page`, types: ["text/*"], url: `https://${app}.example.com/open?file={urn}` }];
  const path = (orgId: string, urn: string, type: string) => `/v1/orgs/${orgId}/openers?urn=${encodeURIComponent(urn)}&type=${encodeURIComponent(type)}`;
  const listed = async (res: Response) => ((await res.json()) as { openers: { app: string }[] }).openers;

  it("lists only apps installed in the caller's workspace, with the page for this file", async () => {
    const env = await setup();
    const web = await register(env, manifest({ id: WEB_APP, firstParty: true, scopes: WEB_SCOPES }));
    const notes = await register(env, { ...(manifest({ id: "notes" }) as object), opens: opensOf("notes") });
    await register(env, { ...(manifest({ id: "ledger" }) as object), opens: opensOf("ledger") });
    const acme = await org(env, "acme");
    const globex = await org(env, "globex");
    const w = { env, web, acme, globex };
    const token = await accountsToken(w, acme.owner, "acme", acme.id);

    expect(await listed(await call(env, path(acme.id, FILE, "text/markdown"), token))).toEqual([]);
    const db = (await env.auth.$context).adapter;
    await install(db, { orgId: acme.id, appId: notes.appId, declared: ["org:read"], by: acme.owner.id });
    await install(db, { orgId: globex.id, appId: "ledger", declared: ["org:read"], by: globex.owner.id });
    const res = await call(env, path(acme.id, FILE, "text/markdown"), token);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(await res.json()).toEqual({ openers: [{ app: "notes", label: "notes page", url: `https://notes.example.com/open?file=${encodeURIComponent(FILE)}` }] });
    expect(await listed(await call(env, path(acme.id, FILE, "application/pdf"), token))).toEqual([]);
    expect((await call(env, path(acme.id, "urn:admetos:notes:note:1", "text/plain"), token)).status).toBe(400);
    expect((await call(env, path(acme.id, FILE, ""), token)).status).toBe(400);

    // Another workspace's session, and no session at all, learn nothing.
    expect((await call(env, path(globex.id, FILE, "text/markdown"), token)).status).toBeGreaterThanOrEqual(401);
    expect((await env.app.request(`${ISSUER}${path(acme.id, FILE, "text/markdown")}`)).status).toBe(401);
    // The public route is gone.
    expect((await env.app.request(`${ISSUER}/v1/openers?urn=${encodeURIComponent(FILE)}&type=text/plain`)).status).toBe(404);

    // An opener whose page moved off the app's hosts is never offered.
    const row = env.sqlite.prepare(`select "metadata" from "oauthClient" where "clientId" = ?`).get(notes.clientId) as { metadata: string };
    env.sqlite.prepare(`update "oauthClient" set "metadata" = ? where "clientId" = ?`).run(row.metadata.replace("notes.example.com/open", "evil.example/open"), notes.clientId);
    expect(await listed(await call(env, path(acme.id, FILE, "text/plain"), token))).toEqual([]);
  });
});

describe("Files picker", () => {
  it("requires an exact web origin, a current workspace installation and the requested grant", async () => {
    const w = await world();
    const run=[{id:"format",label:"Format text",types:["text/plain"],purpose:"Format this note",access:"edit",url:"https://papers.example.com/tools/format"}];
    const start={kind:"form",url:"https://papers.example.com/form",purpose:"Collect feedback",responses:"https://papers.example.com/answers"};
    const actions = {run, create: [{ id:"note",label:"Save a note",type:"text/plain",extensions:[".txt"],maxBytes:50000,start }],share:true };
    const addon = await register(w.env, { ...manifest({ id: "papers", scopes: ["openid", "org:read", "drive:app", "drive:read"] }) as object, fileActions:actions, objects:[{kind:"paper",is:"document",url:"https://papers.example.com/paper/{id}"}] });
    const db = (await w.env.auth.$context).adapter;
    const token = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    const path = (origin: string, mode = "reference", org = w.acme.id) =>
      "/v1/orgs/" + org + "/files/recipient?" + new URLSearchParams({ app: addon.appId, origin, mode });
    const site = "https://papers.example.com";
    expect((await call(w.env, path(site), token)).status).toBe(404);
    await install(db, { orgId: w.acme.id, appId: addon.appId, declared: ["org:read", "drive:app"], by: w.acme.owner.id });
    expect(await (await call(w.env, path(site), token)).json()).toMatchObject({ app: "papers", origin: site, mode: "reference", workspace: w.acme.id });
    expect((await call(w.env, path(site, "copy"), token)).status).toBe(200);
    const {fileInstallation,fileTarget,fileTemplates}=await import("../src/files.js");
    expect(await fileTemplates(db,w.acme.id)).toMatchObject([{app:"papers",action:"note",label:"Save a note",start}]);
    expect(await fileTemplates(db,w.globex.id)).toEqual([]);
    const openers=await call(w.env,"/v1/orgs/"+w.acme.id+"/openers?urn="+encodeURIComponent("urn:admetos:drive:file:fil_abcdefghijklmnop")+"&type=text/plain",token);
    expect(await openers.json()).toEqual({openers:[{app:"papers",action:"format",label:"Format text",url:site+"/tools/format"}]});
    const ref="urn:admetos:papers:paper:123";
    expect(await fileTarget(db,w.acme.id,ref)).toMatchObject({url:site+"/paper/123",app:"papers",is:"document"});
    expect(await fileTarget(db,w.globex.id,ref)).toBeNull();
    expect(await fileTarget(db,w.acme.id,"urn:admetos:papers:paper:..")).toBeNull();
    expect((await call(w.env,path(site,"grant"),token)).status).toBe(200);
    expect((await call(w.env,path(site,"folder"),token)).status).toBe(200);
    expect(await fileInstallation(db,w.acme.id,"papers",site)).toMatchObject({epoch:expect.any(String),actions});
    expect(await fileInstallation(db,w.acme.id,"papers","https://untrusted.test")).toBeNull();
    for (const value of [site + ":448", site + "/foo", site + ".example.org", "http://papers.example.com", "https://user@papers.example.com", "*"])
      expect((await call(w.env, path(value), token)).status).toBe(404);
    expect((await call(w.env, path(site, "reference", w.globex.id), token)).status).toBeGreaterThanOrEqual(401);
    expect((await w.env.app.request(ISSUER + path(site))).status).toBe(401);
    w.env.sqlite.prepare('UPDATE "appInstallation" SET "status" = ? WHERE "appId" = ?').run("removed", addon.appId);
    expect((await call(w.env, path(site, "copy"), token)).status).toBe(404);
    expect(await fileInstallation(db,w.acme.id,"papers",site)).toBeNull();
    expect(await fileTarget(db,w.acme.id,ref)).toBeNull();
    expect(await fileTemplates(db,w.acme.id)).toEqual([]);
  });
});

describe("workspace audit summaries", () => {
  it("uses a current manager membership in the selected workspace and strips private fields", async () => {
    const w = await world();
    const owner = await accountsToken(w, w.acme.owner, "acme", w.acme.id);
    const member = await accountsToken(w, w.acme.member, "acme", w.acme.id);
    const path = "/v1/orgs/acme/audit";
    expect((await call(w.env, path, member)).status).toBe(403);
    expect((await call(w.env, "/v1/orgs/globex/audit", owner)).status).toBe(403);
    expect((await call(w.env, path + "?before=-1", owner)).status).toBe(400);
    const save = await call(w.env, "/v1/orgs/acme/setup", owner, input);
    expect(save.status).toBe(200);
    const res = await call(w.env, path, owner);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const data = await res.json() as { items: {seq:number}[] };
    expect(data.items.length).toBeGreaterThan(1);
    expect(JSON.stringify(data)).not.toMatch(/@|detail|actorId|userId|organizationId|ipAddress/);
    const seq = data.items[0]!.seq;
    const older = await (await call(w.env, path + "?before=" + seq, owner)).json() as typeof data;
    expect(older.items.every(e => e.seq < seq)).toBe(true);
  });
});
