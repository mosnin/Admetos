import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import {
  ACCOUNTS_AUDIENCE,
  ACCOUNTS_EVENT_TYPES,
  AGENT_TOKEN_GRANT,
  CONNECTIONS_APP,
  CONNECTIONS_AUDIENCE,
  PersonConnections,
  SlackChannelsPageView,
  WEB_APP,
  mayUse,
  type EventEnvelope,
  type ProviderExecuteInput,
} from "@admetos/contracts";
import { signJWT } from "better-auth/plugins";
import { SLACK_LIST_TOOL } from "../../connections/src/slack.js";
import { JWKS_OPTIONS } from "../src/keys.js";
import { installFirstPartyApp, type RegisteredApp } from "../src/clients.js";
import { admetosVerifier, appAudience } from "@admetos/sdk/auth";
import { fakeConnectionsProvider, fakeDirectConnector } from "../../../packages/conformance/src/connections.js";
import { aesSealer } from "../../connections/src/crypto.js";
import type { DirectDeps } from "../../connections/src/direct.js";
import { createApp as createConnectionsApp } from "../../connections/src/app.js";
import { connectionsManifest } from "../../connections/src/manifest.js";
import { listConnections } from "../../connections/src/store.js";
import { testD1 } from "../../connections/test/d1.js";
import { linkCookie, linkParams, readLinkCookie, withConnectionsLifecycle } from "../src/connections.js";
import { install } from "../src/installations.js";
import type { BusPublisher } from "../src/outbox.js";
import { Browser, ISSUER, follow, location, manifest, org, person, queryOf, register, setup, startAuthorize, tokenRequest, type Env } from "./helpers.js";

const CONNECTIONS_URL = "https://connections.test";

/**
 * Accounts against the real connections service (apps/connections) over a
 * fake provider: the screen's tokens are checked by the service's own
 * verifier with Accounts' JWKS, as in production.
 */
async function world(opts: { configured?: boolean; direct?: boolean } = {}) {
  const ref: { env?: Env; down?: boolean; answer?: (path: string) => Response | undefined } = {};
  const provider = fakeConnectionsProvider();
  const { d1 } = testD1();
  const fakes = { github: fakeDirectConnector("github"), vercel: fakeDirectConnector("vercel"), cloudflare: fakeDirectConnector("cloudflare") };
  const direct: DirectDeps | undefined = opts.direct ? { connectors: fakes, sealer: await aesSealer(btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))) } : undefined;
  const core = { db: d1, provider, wallet: null, now: Date.now, ...(direct ? { direct } : {}) };
  let service: ReturnType<typeof createConnectionsApp> | undefined;
  const requests: { method: string; path: string; token: string }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== CONNECTIONS_URL) throw new Error(`unexpected fetch ${url}`);
    if (ref.down) return Response.json({ error: "internal" }, { status: 500 });
    const answered = ref.answer?.(url.pathname);
    if (answered) return answered;
    if (!service) {
      const jwks = createLocalJWKSet((await (await ref.env!.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);
      const v = admetosVerifier({ issuer: ISSUER, audience: CONNECTIONS_AUDIENCE, jwks });
      const p = admetosVerifier({ issuer: ISSUER, audience: appAudience(CONNECTIONS_APP), jwks });
      service = createConnectionsApp({
        core,
        verify: (t) => v.verifyAccessToken(t),
        verifyPerson: (t) => p.verifyAccessToken(t),
        verifyAgent: () => Promise.reject(new Error("no agents here")),
        manifest: connectionsManifest(CONNECTIONS_URL),
        publicUrl: CONNECTIONS_URL,
        webhooks: { cloudflareKey: "a-test-only-webhook-key-of-enough-length" },
      });
    }
    const token = /^Bearer (\S+)$/.exec(new Headers(init?.headers).get("authorization") ?? "")?.[1] ?? "";
    requests.push({ method: init?.method ?? "GET", path: url.pathname, token });
    return service.request(url.pathname + url.search, init);
  }) as typeof globalThis.fetch;
  const env = await setup(opts.configured === false ? {} : { connections: { url: CONNECTIONS_URL, fetch } });
  ref.env = env;
  const acme = await org(env, "acme");
  return { env, acme, provider, core, requests, fetch, ref, fakes };
}

const html = async (res: Response | Promise<Response>) => (await res).text();

describe("the connections page", () => {
  it("is linked from the workspace and answers only when the service is configured", async () => {
    const off = await world({ configured: false });
    expect(await html(off.acme.member.browser.fetch("/orgs/acme"))).not.toContain("/connections");
    expect((await off.acme.member.browser.fetch("/orgs/acme/connections")).status).toBe(404);

    const { acme } = await world();
    expect(await html(acme.member.browser.fetch("/orgs/acme"))).toContain(`href="/orgs/acme/connections">Connections</a>`);
    const page = await acme.member.browser.fetch("/orgs/acme/connections");
    expect(page.status).toBe(200);
    const body = await page.text();
    expect(body).toContain("<h1>Connections</h1>");
    expect(body).toContain(`<option value="gmail">Gmail</option>`);
    // A member connects for themselves only, and never sees the workspace's paid tools.
    expect(body).toContain(`<input type="hidden" name="owner" value="person">`);
    expect(body).not.toContain("Instant tools");
    expect(body).toContain("<p>Nothing connected yet</p>");
  });

  it("calls the service as Accounts, for the person at the screen, with the internal scope", async () => {
    const { acme, requests } = await world();
    await acme.member.browser.fetch("/orgs/acme/connections");
    const claims = decodeJwt(requests[0]!.token);
    expect(claims).toMatchObject({ iss: ISSUER, aud: CONNECTIONS_AUDIENCE, sub: acme.member.id, app: "accounts", client_id: "accounts", scope: "connections:manage" });
    expect(claims.org).toMatchObject({ id: acme.id, slug: "acme", role: "member" });
    expect((claims.exp as number) - (claims.iat as number)).toBe(300);
  });

  it("connects through the provider and comes back to the page", async () => {
    const { acme, provider, core } = await world();
    const res = await acme.member.browser.post("/orgs/acme/connections/connect", { toolkit: "gmail", owner: "person" });
    expect(res.status).toBe(303);
    const to = new URL(res.headers.get("location")!);
    expect(to.origin).toBe("https://provider.example");
    const [account] = [...provider.accounts.values()];
    expect(account).toMatchObject({ toolkit: "gmail", userId: `adm:${acme.id}:${acme.member.id}` });

    // The member finishes consent; the provider sends them back.
    provider.complete(account!.id);
    const back = await acme.member.browser.fetch("/orgs/acme/connections/return?status=success");
    expect(back.status).toBe(303);
    expect(back.headers.get("location")).toBe("/orgs/acme/connections");
    const page = await html(acme.member.browser.fetch("/orgs/acme/connections"));
    expect(page).toMatch(/>Gmail<\/a><\/span><\/span><\/th>\n<td data-label="Owner">You<\/td>/);
    const [c] = await listConnections(core.db, acme.id);
    expect(c).toMatchObject({ status: "active", owner: { kind: "person", id: acme.member.id } });
    // An admin sees a member's own connection by the member's name, and may disconnect it (never use it).
    const admin = await html(acme.owner.browser.fetch("/orgs/acme/connections"));
    expect(admin).toMatch(/>Gmail<\/a><\/span><\/span><\/th>\n<td data-label="Owner">member<\/td>/);
    const detail = await html(acme.owner.browser.fetch(`/orgs/acme/connections/${c!.id}`));
    expect(detail).toContain(`<h1 class="cred"><span>Gmail</span></h1>`);
    expect(detail).toContain("<p>Only member</p>");
    expect(detail).toContain(`<button type="submit" data-destructive>Disconnect</button>`);
    expect(mayUse(c!, { kind: "person", id: acme.owner.id })).toBe(false);
  });

  it("lets an admin connect for the workspace and choose, by name, who uses it", async () => {
    const { env, acme, provider, core } = await world();
    const app = await register(env, manifest({ id: "podium" }));
    await install((await env.auth.$context).adapter, { orgId: acme.id, appId: app.appId, declared: ["org:read"], by: acme.owner.id });
    env.sqlite
      .prepare(`insert into "agentPrincipal" ("id", "agentId", "organizationId", "name", "status", "appId", "createdAt", "updatedAt") values (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run("ap_1", "agt_0123456789abcdef", acme.id, "Scout", "active", "govern", Date.now(), Date.now());

    const owner = acme.owner.browser;
    const page = await html(owner.fetch("/orgs/acme/connections"));
    expect(page).toContain(`<option value="org">The workspace</option>`);
    expect(page).toContain("Instant tools");
    await owner.post("/orgs/acme/connections/connect", { toolkit: "slack", owner: "org" });
    provider.complete([...provider.accounts.keys()][0]!);

    const list = await html(owner.fetch("/orgs/acme/connections"));
    expect(list).toMatch(/>Slack<\/a><\/span><\/span><\/th>\n<td data-label="Owner">Workspace<\/td>/);
    const id = /href="\/orgs\/acme\/connections\/(con_[0-9a-z]{26})"/.exec(list)![1]!;
    let shown = await html(owner.fetch(`/orgs/acme/connections/${id}`));
    expect(shown).toContain("<p>No one yet</p>");
    for (const label of ["Everyone in the workspace", "member", "Notes", "Scout"]) expect(shown).toContain(`>${label}</option>`);

    for (const grantee of ["members", "app:podium", "agent:agt_0123456789abcdef"]) {
      const res = await owner.post("/orgs/acme/connections/grant", { connection: id, grantee });
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(`/orgs/acme/connections/${id}`);
    }
    shown = await html(owner.fetch(`/orgs/acme/connections/${id}`));
    expect(shown).toContain(`aria-label="Remove Scout"`);
    expect(await html(owner.fetch("/orgs/acme/connections"))).toContain(`<td data-label="Used by">Everyone in the workspace, Notes, Scout</td>`);
    // Names, never ids.
    expect(shown.replace(/value="[^"]*"/g, "")).not.toContain("agt_0123456789abcdef");

    const [c] = await listConnections(core.db, acme.id);
    expect(mayUse(c!, { kind: "person", id: acme.member.id })).toBe(true);
    expect(mayUse(c!, { kind: "agent", id: "agt_0123456789abcdef" })).toBe(true);
    expect(mayUse(c!, { kind: "app", id: "podium" })).toBe(true);

    // A member sees the workspace's connection but cannot change it.
    const member = await html(acme.member.browser.fetch(`/orgs/acme/connections/${id}`));
    expect(member).toContain(`<h1 class="cred"><span>Slack</span></h1>`);
    expect(member).not.toContain("<form");
    const refused = await acme.member.browser.post("/orgs/acme/connections/ungrant", { connection: id, grantee: "members" });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("You can&#39;t change that");

    await owner.post("/orgs/acme/connections/ungrant", { connection: id, grantee: "agent:agt_0123456789abcdef" });
    expect(mayUse((await listConnections(core.db, acme.id))[0]!, { kind: "agent", id: "agt_0123456789abcdef" })).toBe(false);
    await owner.post("/orgs/acme/connections/disconnect", { connection: id });
    expect(await html(owner.fetch("/orgs/acme/connections"))).not.toContain(">Slack</a>");
    expect((await owner.fetch(`/orgs/acme/connections/${id}`)).status).toBe(404);
    expect(provider.accounts.size).toBe(0);
  });

  it("offers a personal connection to apps and agents only", async () => {
    const { env, acme, provider } = await world();
    const app = await register(env, manifest({ id: "podium" }));
    await install((await env.auth.$context).adapter, { orgId: acme.id, appId: app.appId, declared: ["org:read"], by: acme.owner.id });
    await acme.owner.browser.post("/orgs/acme/connections/connect", { toolkit: "github", owner: "person" });
    provider.complete([...provider.accounts.keys()][0]!);
    const list = await html(acme.owner.browser.fetch("/orgs/acme/connections"));
    const id = /href="\/orgs\/acme\/connections\/(con_[0-9a-z]{26})"/.exec(list)![1]!;
    const page = await html(acme.owner.browser.fetch(`/orgs/acme/connections/${id}`));
    expect(page).toContain("<p>Only you</p>");
    const select = /name="grantee">(.*?)<\/select>/.exec(page)![1]!;
    expect(select).toContain(">Notes</option>");
    expect(select).not.toContain("Everyone in the workspace");
    expect(select).not.toContain(">member</option>");
  });

  it("turns Instant tools on and off for admins only", async () => {
    const { acme, core } = await world();
    expect((await acme.member.browser.post("/orgs/acme/connections/instant", { enabled: "true" })).status).toBe(400);
    expect((await acme.owner.browser.post("/orgs/acme/connections/instant", { enabled: "true" })).status).toBe(303);
    expect(await html(acme.owner.browser.fetch("/orgs/acme/connections"))).toContain(">Turn off</button>");
    const row = await core.db.prepare("SELECT instant_enabled FROM org_settings WHERE org_id = ?").bind(acme.id).first<{ instant_enabled: number }>();
    expect(row?.instant_enabled).toBe(1);
  });

  it("goes back only to an app installed in the workspace", async () => {
    const { env, acme, provider } = await world();
    const app = await register(env, manifest({ id: "podium" }));
    await install((await env.auth.$context).adapter, { orgId: acme.id, appId: app.appId, declared: ["org:read"], by: acme.owner.id });
    const good = "https://podium.example.com/settings";
    const page = await html(acme.member.browser.fetch(`/orgs/acme/connections?toolkit=notion&return_to=${encodeURIComponent(good)}`));
    expect(page).toContain(`<a href="${good}">Back to Notes</a>`);
    expect(page).toContain(`<option value="notion" selected>Notion</option>`);
    expect(page).toContain(`<input type="hidden" name="return_to" value="${good}">`);
    for (const bad of ["https://evil.example/", "http://podium.example.com/x", "javascript:alert(1)", "https://notes.example.com/"]) {
      expect(await html(acme.member.browser.fetch(`/orgs/acme/connections?return_to=${encodeURIComponent(bad)}`))).not.toContain("Back to");
    }
    // The way back survives the trip through the provider.
    await acme.member.browser.post("/orgs/acme/connections/connect", { toolkit: "notion", owner: "person", return_to: good });
    const [account] = [...provider.accounts.values()];
    expect(account).toBeDefined();
    const back = await acme.member.browser.fetch(`/orgs/acme/connections/return?return_to=${encodeURIComponent(good)}`);
    expect(back.headers.get("location")).toBe(`/orgs/acme/connections?return_to=${encodeURIComponent(good)}`);
  });

  it("refuses another origin and non-members, and says so when the service is down", async () => {
    const { env, acme, ref } = await world();
    const cross = await acme.member.browser.fetch("/orgs/acme/connections/instant", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
      body: "enabled=true",
    });
    expect(cross.status).toBe(403);
    const other = await org(env, "globex");
    expect((await other.member.browser.fetch("/orgs/acme/connections")).status).toBe(403);

    ref.down = true;
    const page = await html(acme.member.browser.fetch("/orgs/acme/connections"));
    expect(page).toContain("Connections are unavailable right now");
    expect(page).not.toContain("<form");
  });
});

describe("connecting a developer platform (ADR 0045)", () => {
  /** Install, authorize, come back: the two returns GitHub makes, through the one link route. */
  async function linkGithub(browser: Awaited<ReturnType<typeof world>>["acme"]["owner"]["browser"], installation: string) {
    const step = await browser.fetch(`/connections/link/github?installation_id=${installation}&setup_action=install`);
    expect(step.status).toBe(303);
    const authorize = new URL(step.headers.get("location")!);
    expect(authorize.href).toMatch(/^https:\/\/fake\.example\/github\/authorize/);
    return browser.fetch(`/connections/link/github?code=a-code&state=${encodeURIComponent(authorize.searchParams.get("state")!)}`);
  }

  it("links GitHub for the person who started it, with the state only their browser holds", async () => {
    const { acme, core } = await world({ direct: true });
    const start = await acme.owner.browser.post("/orgs/acme/connections/connect", { toolkit: "github", owner: "org" });
    expect(start.status).toBe(303);
    expect(start.headers.get("location")).toMatch(/^https:\/\/fake\.example\/github\/install\?state=/);
    const cookie = start.headers.getSetCookie().find((c) => c.startsWith("__Host-adm_link="))!;
    expect(cookie).toMatch(/^__Host-adm_link=acme\.con_[0-9a-z]{26}\.[A-Za-z0-9_-]{16,}\.; Path=\/; Max-Age=900; HttpOnly; Secure; SameSite=Lax$/);

    // A browser that did not start it gets nowhere, and learns nothing.
    const stranger = await acme.member.browser.fetch("/connections/link/github?installation_id=1001");
    expect(stranger.headers.get("location")).toBe("/");

    const done = await linkGithub(acme.owner.browser, "1001");
    expect(done.status).toBe(303);
    const [c] = await listConnections(core.db, acme.id);
    expect(done.headers.get("location")).toBe(`/orgs/acme/connections/${c!.id}`);
    expect(done.headers.getSetCookie()).toContain("__Host-adm_link=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
    expect(c).toMatchObject({ status: "active", provider: "github", providerAccountId: "github:1001", label: "fake 1001" });

    const page = await html(acme.owner.browser.fetch("/orgs/acme/connections"));
    expect(page).toMatch(/<svg class="brand-logo"[^>]*aria-hidden="true"[^>]*><path fill="currentColor" d="M12 \.297/);
    expect(page).toContain(">GitHub</a><small>fake 1001</small>");
    expect(page).toContain(`<td data-label="Token">New each call</td>`);
    expect(page).toContain(`<td data-label="Last used"><small>Never</small></td>`);
    expect(page).toContain(`<span class="chip" data-tone="ok">Active</span>`);
    expect(page).toContain("1 of 1</span> connections give agents short-lived tokens");
  });

  it("refuses an installation the person cannot use, and says so on the page", async () => {
    const { acme, core } = await world({ direct: true });
    await acme.owner.browser.post("/orgs/acme/connections/connect", { toolkit: "github", owner: "org" });
    const refused = await linkGithub(acme.owner.browser, "2002");
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("That installation isn&#39;t yours to connect");
    expect(refused.headers.getSetCookie()).toContain("__Host-adm_link=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
    expect((await listConnections(core.db, acme.id)).map((c) => c.status)).toEqual(["failed"]);
  });

  it("counts long-lived tokens against the target, one link from the list of them", async () => {
    const { acme } = await world({ direct: true });
    const owner = acme.owner.browser;
    await owner.post("/orgs/acme/connections/connect", { toolkit: "github", owner: "org" });
    await linkGithub(owner, "1001");
    await owner.post("/orgs/acme/connections/connect", { toolkit: "vercel", owner: "org" });
    const step = await owner.fetch("/connections/link/vercel?installation_id=1001");
    const state = new URL(step.headers.get("location")!).searchParams.get("state")!;
    expect((await owner.fetch(`/connections/link/vercel?code=a-code&state=${encodeURIComponent(state)}`)).status).toBe(303);

    const page = await html(owner.fetch("/orgs/acme/connections"));
    expect(page).toContain("1 of 2</span> connections give agents short-lived tokens · target 90%");
    expect(page).toContain(`<a href="/orgs/acme/connections?lifetime=long">Show the long-lived one</a>`);
    expect(page).toMatch(/<meter min="0" max="2" value="1"[^>]*aria-label="Short-lived connections, below target">/);
    expect(page).toContain(`<span class="chip" data-tone="warn">Long-lived</span>`);
    const long = await html(owner.fetch("/orgs/acme/connections?lifetime=long"));
    expect(long).toContain(">Vercel</a>");
    expect(long).not.toContain(">GitHub</a>");
    expect(long).toContain(`<a href="/orgs/acme/connections">Show all</a>`);
  });

  it("shows a workspace Cloudflare connection's alert address and secret to admins only", async () => {
    const { acme } = await world({ direct: true });
    const owner = acme.owner.browser;
    await owner.post("/orgs/acme/connections/connect", { toolkit: "cloudflare", owner: "org" });
    const step = await owner.fetch("/connections/link/cloudflare?installation_id=1001");
    const state = new URL(step.headers.get("location")!).searchParams.get("state")!;
    const done = await owner.fetch(`/connections/link/cloudflare?code=a-code&state=${encodeURIComponent(state)}`);
    const path = done.headers.get("location")!;
    const id = path.split("/").pop()!;
    const admin = await html(owner.fetch(path));
    expect(admin).toContain(`<code class="trace">${CONNECTIONS_URL}/v1/webhooks/cloudflare/${id}</code>`);
    expect(admin).toMatch(/<code class="trace">adm_whk_[0-9a-f]{64}<\/code>/);
    const member = await html(acme.member.browser.fetch(path));
    expect(member).not.toContain("adm_whk_");
    expect(member).toContain("<dt>Token</dt><dd>Renews hourly</dd>");
  });
});

describe("the link cookie and parameters", () => {
  it("round-trips, refuses anything malformed, and forwards only what a platform sends", () => {
    const id = "con_0123456789abcdefghijklmnop";
    const set = linkCookie({ org: "acme", connection: id, state: "s".repeat(43), returnTo: "https://podium.example.com/x?y=1" });
    const header = set.split(";")[0]!;
    expect(readLinkCookie(`a=b; ${header}`)).toEqual({ org: "acme", connection: id, state: "s".repeat(43), returnTo: "https://podium.example.com/x?y=1" });
    expect(readLinkCookie(header.split(".").slice(0, 2).join("."))).toBeUndefined();
    for (const bad of ["__Host-adm_link=ACME.con_x.s.", `__Host-adm_link=acme.${id}.s<script>.`, `__Host-adm_link=acme.${id}.s.%E0%A4%A`, undefined]) {
      const r = readLinkCookie(bad);
      expect(r === undefined || r.returnTo === undefined).toBe(true);
    }
    expect(linkParams({ code: "c", state: "s", installation_id: "1", redirect_uri: "https://evil.example", token: "t" })).toEqual({ code: "c", state: "s", installation_id: "1" });
  });
});

describe("lifecycle delivery", () => {
  it("sends Accounts' lifecycle events to the service as well as the bus, and the service revokes", async () => {
    const { env, acme, provider, core, fetch } = await world();
    await acme.member.browser.post("/orgs/acme/connections/connect", { toolkit: "gmail", owner: "person" });
    provider.complete([...provider.accounts.keys()][0]!);
    await html(acme.member.browser.fetch("/orgs/acme/connections"));
    expect((await listConnections(core.db, acme.id))[0]).toMatchObject({ status: "active" });

    const memberId = (env.sqlite.prepare(`select "id" from "member" where "userId" = ? and "organizationId" = ?`).get(acme.member.id, acme.id) as { id: string }).id;
    await acme.owner.browser.post("/orgs/acme/members/remove", { member: memberId });

    const published: EventEnvelope[] = [];
    const bus: BusPublisher = {
      async publish(_org, events) {
        published.push(...events);
      },
    };
    const composite = withConnectionsLifecycle(bus, { url: CONNECTIONS_URL, fetch, token: async (o) => (await env.auth.api.connectionsLifecycleToken({ body: { org: o } })).token });
    expect(await env.auth.security.outbox.drain(composite)).toBe(1);
    expect(published.map((e) => e.type)).toEqual([ACCOUNTS_EVENT_TYPES.memberRemoved]);
    expect(await listConnections(core.db, acme.id)).toEqual([]);
    // Revoked, then removed at the provider.
    expect(provider.accounts.size).toBe(0);
  });

  it("signs the lifecycle token as Accounts with the lifecycle scope only, and skips other events", async () => {
    const { env } = await world();
    const { token } = await env.auth.api.connectionsLifecycleToken({ body: { org: { id: "org_x", slug: "x", name: "X" } } });
    expect(decodeJwt(token)).toMatchObject({ aud: CONNECTIONS_AUDIENCE, sub: "accounts", app: "accounts", scope: "connections:lifecycle", org: { id: "org_x", role: "app" } });

    const posts: string[] = [];
    const composite = withConnectionsLifecycle(
      { publish: async () => undefined },
      {
        url: CONNECTIONS_URL,
        token: async () => "t",
        fetch: (async (input: RequestInfo | URL) => {
          posts.push(String(input));
          return new Response(null, { status: 500 });
        }) as typeof fetch,
      },
    );
    const envelope = (type: string) => ({ id: `acc_${type.length}xxxxxxxx`, type, orgid: "org_x", data: { org: "org_x" } }) as unknown as EventEnvelope;
    await composite.publish({ id: "org_x", slug: "x", name: "X" }, [envelope(ACCOUNTS_EVENT_TYPES.signingKeyRetired)]);
    expect(posts).toEqual([]);
    // A refusal throws, so the outbox keeps the event and sends it again.
    await expect(composite.publish({ id: "org_x", slug: "x", name: "X" }, [envelope(ACCOUNTS_EVENT_TYPES.agentRevoked)])).rejects.toThrow("HTTP 500");
  });
});

describe("a person's connections as JSON, for the Admetos app (ADR 0035, 0051, 0069)", () => {
  const WEB_SCOPES = ["openid", "profile", "email", "offline_access", "org:read"];
  const CHANNEL = (i: number) => `C${String(i).padStart(8, "0")}`;

  async function jsonWorld() {
    const w = await world();
    const web = await register(w.env, manifest({ id: WEB_APP, firstParty: true, scopes: WEB_SCOPES }));
    // Slack as the fake provider answers it: one page of four channels, the person is in the even ones.
    w.provider.answers.set(SLACK_LIST_TOOL, (_: ProviderExecuteInput) => ({
      ok: true,
      data: { channels: [0, 1, 2, 3].map((i) => ({ id: CHANNEL(i), name: `channel-${i}`, is_private: false, is_member: i % 2 === 0, is_archived: false })), response_metadata: { next_cursor: "" } },
    }));
    return { ...w, web };
  }
  type JsonWorld = Awaited<ReturnType<typeof jsonWorld>>;

  /** Sign `who` in to the Admetos app and trade the refresh token for an accounts token, as its Worker does. */
  async function accountsToken(w: JsonWorld, who: { browser: Browser }, app: RegisteredApp = w.web, scopes = WEB_SCOPES, resource = ACCOUNTS_AUDIENCE): Promise<string> {
    const pending = await startAuthorize(app, { scopes, orgHint: "acme" });
    let step = await follow(who.browser, pending.url);
    if (new URL(step.url).pathname.startsWith("/select-org")) {
      step = await follow(who.browser, location(await who.browser.post("/select-org", { organizationId: w.acme.id, oauth_query: queryOf(step.url) })));
    }
    const code = new URL(step.url).searchParams.get("code")!;
    const tokens = await tokenRequest(w.env, app, new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: pending.verifier, redirect_uri: `https://${app.appId}.example.com/callback` }));
    const res = await tokenRequest(w.env, app, new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.json.refresh_token as string, resource }));
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json.access_token as string;
  }

  function call(env: Env, method: string, path: string, token: string | undefined, body?: unknown, headers: Record<string, string> = {}) {
    return env.app.request(`${ISSUER}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
  }

  /** A connection made on the Connections page by `who`, finished at the provider; its id. */
  async function connected(w: JsonWorld, who: { browser: Browser }, toolkit: string, owner: "person" | "org"): Promise<string> {
    const before = new Set(w.provider.accounts.keys());
    await who.browser.post("/orgs/acme/connections/connect", { toolkit, owner });
    w.provider.complete([...w.provider.accounts.keys()].find((k) => !before.has(k))!);
    // Back from the provider: the page reads the connection again, which makes it active.
    await who.browser.fetch("/orgs/acme/connections");
    const rows = await listConnections(w.core.db, w.acme.id);
    return rows.filter((c) => c.toolkit === toolkit).sort((a, b) => b.createdAt - a.createdAt)[0]!.id;
  }

  const channelsPath = (id: string) => `/v1/orgs/acme/connections/${id}/slack/channels`;

  it("lists what the Connections page shows the person, with names and who may manage each", async () => {
    const w = await jsonWorld();
    const mine = await connected(w, w.acme.member, "slack", "person");
    const shared = await connected(w, w.acme.owner, "gmail", "org");
    await w.acme.owner.browser.post("/orgs/acme/connections/grant", { connection: shared, grantee: "members" });

    const member = await call(w.env, "GET", "/v1/orgs/acme/connections", await accountsToken(w, w.acme.member));
    expect(member.status, await member.clone().text()).toBe(200);
    const rows = PersonConnections.parse(await member.json()).connections;
    expect(rows.map((r) => [r.id, r.toolkit, r.owner, r.ownerName, r.manageable, r.grants])).toEqual(
      expect.arrayContaining([
        [mine, "slack", "me", "You", true, []],
        [shared, "gmail", "workspace", "Workspace", false, [{ grantee: { kind: "members" }, name: "Everyone in the workspace" }]],
      ]),
    );
    expect(rows).toHaveLength(2);

    // An owner sees the member's own connection by the member's name and may manage it, as on the page.
    const owner = PersonConnections.parse(await (await call(w.env, "GET", "/v1/orgs/acme/connections", await accountsToken(w, w.acme.owner))).json()).connections;
    expect(owner.find((r) => r.id === mine)).toMatchObject({ owner: "member", ownerName: "member", manageable: true });
    expect(owner.find((r) => r.id === shared)).toMatchObject({ owner: "workspace", manageable: true });
  });

  it("lets a person review just one meeting from their linked calendar through Files", async () => {
    const w = await jsonWorld();
    const id = await connected(w, w.acme.member, "googlecalendar", "person");
    const path = `/v1/orgs/acme/connections/${id}/files/meetings`;
    const day = { from: "2026-12-29T00:00:00Z", until: "2026-12-30T00:00:00Z", consent: "primary-calendar-day" };
    const member = await accountsToken(w, w.acme.member),
      owner = await accountsToken(w, w.acme.owner);
    let invited = "guest@example.test";
    w.provider.answers.set("GOOGLECALENDAR_EVENTS_LIST", () => ({
      ok: true,
      data: {
        items: [
          {
            id: "private-provider-identifier",
            summary: "Review cycle",
            status: "confirmed",
            description: "Not needed",
            start: { dateTime: "2026-12-29T08:00:00Z" },
            end: { dateTime: "2026-12-29T09:00:00Z" },
            attendees: [{ email: invited }],
          },
        ],
      },
    }));
    for (const bad of [undefined, owner]) {
      const res = await call(w.env, "POST", path, bad, day);
      expect([401, 404]).toContain(res.status);
    }
    expect((await call(w.env, "POST", path, member, { ...day, connection: "another" })).status).toBe(400);
    const list = await call(w.env, "POST", path, member, day);
    expect(list.status, await list.clone().text()).toBe(200);
    expect(list.headers.get("cache-control")).toBe("no-store");
    const body = (await list.json()) as { meetings: { ref: string }[] };
    expect(JSON.stringify(body)).not.toMatch(/@|private-provider|Not needed/);
    const pick = body.meetings[0]!.ref;
    const selected = await call(w.env, "POST", path, member, { ...day, pick });
    expect(await selected.json()).toMatchObject({ kind: "attendees", attendees: [invited] });
    invited = "changed@example.test";
    expect((await call(w.env, "POST", path, member, { ...day, pick })).status).toBe(409);
    await call(w.env, "DELETE", "/v1/orgs/acme/connections/" + id, member);
    expect((await call(w.env, "POST", path, member, { ...day, pick })).status).toBe(404);
  });

  it("lets the owner read and save their Slack choice, passing the revision through; a stale one is a conflict", async () => {
    const w = await jsonWorld();
    const id = await connected(w, w.acme.member, "slack", "person");
    const token = await accountsToken(w, w.acme.member);
    const read = await call(w.env, "GET", channelsPath(id), token);
    expect(read.status, await read.clone().text()).toBe(200);
    const page = SlackChannelsPageView.parse(await read.json());
    expect(page).toEqual({ selected: [], readable: [], revision: 1, next: null, channels: [0, 2].map((i) => ({ id: CHANNEL(i), name: `channel-${i}`, private: false, selected: false })) });

    const saved = await call(w.env, "PUT", channelsPath(id), token, { channels: [CHANNEL(2)], revision: 1 });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await saved.json()).toEqual({ selected: [CHANNEL(2)], readable: [CHANNEL(2)], revision: 2 });

    const stale = await call(w.env, "PUT", channelsPath(id), token, { channels: [], revision: 1 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "stale_revision", error_description: "the choice changed since it was read" });
    expect(SlackChannelsPageView.parse(await (await call(w.env, "GET", channelsPath(id), token)).json()).selected).toEqual([CHANNEL(2)]);
  });

  it("answers anyone but the link's owner not_found, whoever the request names", async () => {
    const w = await jsonWorld();
    const id = await connected(w, w.acme.member, "slack", "person");
    const memberToken = await accountsToken(w, w.acme.member);
    await call(w.env, "PUT", channelsPath(id), memberToken, { channels: [CHANNEL(0)], revision: 1 });
    const owner = await accountsToken(w, w.acme.owner);
    // The person is the token's, never the request's: naming the owner of the link changes nothing.
    const named = `?person=${w.acme.member.id}&user=${w.acme.member.id}&sub=${w.acme.member.id}`;
    const as = { "x-admetos-person": w.acme.member.id, "x-admetos-user": w.acme.member.id };
    for (const [method, path, body] of [
      ["GET", channelsPath(id), undefined],
      ["GET", channelsPath(id) + named, undefined],
      ["PUT", channelsPath(id), { channels: [], revision: 2 }],
      ["PUT", channelsPath(id) + named, { channels: [], revision: 2, person: w.acme.member.id }],
    ] as const) {
      const res = await call(w.env, method, path, owner, body, as);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await res.json()).toMatchObject({ error: "not_found" });
    }
    // A second member of the workspace, too.
    const other = await (async () => {
      const ben = await person(w.env, "ben@acme.example");
      await w.env.auth.api.addMember({ body: { userId: ben.id, organizationId: w.acme.id, role: "member" } });
      return accountsToken(w, ben);
    })();
    expect((await call(w.env, "GET", channelsPath(id) + named, other)).status).toBe(404);
    // Nothing changed for the owner of the link.
    expect(SlackChannelsPageView.parse(await (await call(w.env, "GET", channelsPath(id), memberToken)).json()).selected).toEqual([CHANNEL(0)]);
  });

  it("disconnects only what the page lets the person disconnect", async () => {
    const w = await jsonWorld();
    const mine = await connected(w, w.acme.member, "gmail", "person");
    const shared = await connected(w, w.acme.owner, "notion", "org");
    const member = await accountsToken(w, w.acme.member);
    const refused = await call(w.env, "DELETE", `/v1/orgs/acme/connections/${shared}`, member);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "forbidden" });
    expect((await call(w.env, "DELETE", "/v1/orgs/acme/connections/not-a-connection", member)).status).toBe(404);
    expect((await call(w.env, "DELETE", `/v1/orgs/acme/connections/${mine}`, member)).status).toBe(204);
    expect((await listConnections(w.core.db, w.acme.id)).map((c) => c.id)).toEqual([shared]);
    expect((await call(w.env, "DELETE", `/v1/orgs/acme/connections/${mine}`, member)).status).toBe(404);
    expect((await call(w.env, "DELETE", `/v1/orgs/acme/connections/${shared}`, await accountsToken(w, w.acme.owner))).status).toBe(204);
  });

  it("refuses no token, an agent, a product's token and another workspace", async () => {
    const w = await jsonWorld();
    const id = await connected(w, w.acme.member, "slack", "person");
    const paths = ["/v1/orgs/acme/connections", channelsPath(id)];
    for (const path of paths) expect((await call(w.env, "GET", path, undefined)).status).toBe(401);

    // An agent token signed by this issuer for the accounts audience: refused as an agent.
    const ctx = { context: await w.env.auth.$context } as unknown as Parameters<typeof signJWT>[0];
    const now = Math.floor(Date.now() / 1000);
    const agent = await signJWT(ctx, {
      options: { jwks: JWKS_OPTIONS, jwt: { issuer: ISSUER } },
      header: { typ: "at+jwt" },
      payload: { iss: ISSUER, aud: ACCOUNTS_AUDIENCE, sub: "agent:agt_0123456789abcdef", agent: { id: "agt_0123456789abcdef", name: "Scout" }, scope: "org:read", org: { id: w.acme.id, slug: "acme", name: "ACME", role: "agent" }, iat: now, exp: now + 300 },
    });
    for (const path of paths) {
      const res = await call(w.env, "GET", path, agent);
      expect(res.status, path).toBe(403);
    }
    expect((await call(w.env, "PUT", channelsPath(id), agent, { channels: [], revision: 0 })).status).toBe(403);
    // An agent cannot be issued an accounts token at all.
    const govern = await register(w.env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read", "events:publish", "agents:read", "agents:act"] }));
    await register(w.env, manifest({ id: "operate", firstParty: true, scopes: ["openid", "org:read", "context:read"], agentScopes: ["org:read", "context:read"] }));
    await installFirstPartyApp(w.env.auth, w.env.config, { org: "acme", appId: "govern" }, { headers: w.env.operator });
    await installFirstPartyApp(w.env.auth, w.env.config, { org: "acme", appId: "operate" }, { headers: w.env.operator });
    const minted = await tokenRequest(w.env, govern, new URLSearchParams({ grant_type: AGENT_TOKEN_GRANT, org: "acme", agent_id: "agt_live_abc12345", agent_name: "Scout", resource: ACCOUNTS_AUDIENCE }));
    expect(minted.status).toBe(400);
    const agentForOperate = await tokenRequest(w.env, govern, new URLSearchParams({ grant_type: AGENT_TOKEN_GRANT, org: "acme", agent_id: "agt_live_abc12345", agent_name: "Scout", resource: appAudience("operate") }));
    expect(agentForOperate.status).toBe(200);
    for (const path of paths) expect((await call(w.env, "GET", path, agentForOperate.json.access_token as string)).status).toBe(401);

    // A product's token for the same person (its own audience): refused.
    const product = await register(w.env, manifest({ id: "ledger", firstParty: true, scopes: WEB_SCOPES }));
    const productToken = await accountsToken(w, w.acme.member, product, WEB_SCOPES, appAudience("ledger"));
    for (const path of paths) expect((await call(w.env, "GET", path, productToken)).status).toBe(401);

    // The member's own token, aimed at another workspace: refused.
    const globex = await org(w.env, "globex");
    expect((await call(w.env, "GET", `/v1/orgs/${globex.id}/connections`, await accountsToken(w, w.acme.member))).status).toBe(403);
  });

  it("answers unavailable when Connections is down or answers badly, and relays a refusal's words scrubbed", async () => {
    const w = await jsonWorld();
    const id = await connected(w, w.acme.member, "slack", "person");
    const token = await accountsToken(w, w.acme.member);
    w.ref.down = true;
    for (const [method, path, body] of [
      ["GET", "/v1/orgs/acme/connections", undefined],
      ["GET", channelsPath(id), undefined],
      ["PUT", channelsPath(id), { channels: [], revision: 0 }],
      ["DELETE", `/v1/orgs/acme/connections/${id}`, undefined],
    ] as const) {
      const res = await call(w.env, method, path, token, body);
      expect(res.status, `${method} ${path}`).toBe(503);
      expect(await res.json()).toEqual({ error: "unavailable" });
    }
    w.ref.down = false;
    // Too long an answer is never read; an unreadable one is unavailable.
    w.ref.answer = () => new Response("x".repeat(1024 * 1024 + 1), { status: 200, headers: { "content-type": "application/json" } });
    expect(await (await call(w.env, "GET", channelsPath(id), token)).json()).toEqual({ error: "unavailable" });
    w.ref.answer = () => Response.json({ selected: "all", channels: [] });
    expect(await (await call(w.env, "GET", channelsPath(id), token)).json()).toEqual({ error: "unavailable" });
    // A refusal's words come through with credentials taken out.
    w.ref.answer = () => Response.json({ error: "invalid_request", message: "header was Bearer abcdefgh12345678XYZ" }, { status: 400 });
    const refused = await call(w.env, "GET", channelsPath(id), token);
    expect(refused.status).toBe(400);
    const body = (await refused.json()) as { error: string; error_description: string };
    expect(body.error).toBe("invalid_request");
    expect(body.error_description).not.toContain("abcdefgh12345678XYZ");
    w.ref.answer = undefined;
    // A body past the bound is refused before it reaches Connections.
    const big = await call(w.env, "PUT", channelsPath(id), token, JSON.stringify({ channels: ["C".repeat(300 * 1024)], revision: 0 }));
    expect(big.status).toBe(400);
  });

  it("is not there when the service is not configured", async () => {
    const off = await world({ configured: false });
    const web = await register(off.env, manifest({ id: WEB_APP, firstParty: true, scopes: WEB_SCOPES }));
    const token = await accountsToken({ ...off, web } as unknown as JsonWorld, off.acme.member);
    expect((await call(off.env, "GET", "/v1/orgs/acme/connections", token)).status).toBe(404);
  });
});
