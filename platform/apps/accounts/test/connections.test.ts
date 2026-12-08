import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { ACCOUNTS_EVENT_TYPES, CONNECTIONS_APP, CONNECTIONS_AUDIENCE, mayUse, type EventEnvelope } from "@admetos/contracts";
import { admetosVerifier, appAudience } from "@admetos/sdk/auth";
import { fakeConnectionsProvider } from "../../../packages/conformance/src/connections.js";
import { createApp as createConnectionsApp } from "../../connections/src/app.js";
import { connectionsManifest } from "../../connections/src/manifest.js";
import { listConnections } from "../../connections/src/store.js";
import { testD1 } from "../../connections/test/d1.js";
import { withConnectionsLifecycle } from "../src/connections.js";
import { install } from "../src/installations.js";
import type { BusPublisher } from "../src/outbox.js";
import { ISSUER, manifest, org, register, setup, type Env } from "./helpers.js";

const CONNECTIONS_URL = "https://connections.test";

/**
 * Accounts against the real connections service (apps/connections) over a
 * fake provider: the screen's tokens are checked by the service's own
 * verifier with Accounts' JWKS, as in production.
 */
async function world(opts: { configured?: boolean } = {}) {
  const ref: { env?: Env; down?: boolean } = {};
  const provider = fakeConnectionsProvider();
  const { d1 } = testD1();
  const core = { db: d1, provider, wallet: null, now: Date.now };
  let service: ReturnType<typeof createConnectionsApp> | undefined;
  const requests: { method: string; path: string; token: string }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== CONNECTIONS_URL) throw new Error(`unexpected fetch ${url}`);
    if (ref.down) return Response.json({ error: "internal" }, { status: 500 });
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
      });
    }
    const token = /^Bearer (\S+)$/.exec(new Headers(init?.headers).get("authorization") ?? "")?.[1] ?? "";
    requests.push({ method: init?.method ?? "GET", path: url.pathname, token });
    return service.request(url.pathname + url.search, init);
  }) as typeof globalThis.fetch;
  const env = await setup(opts.configured === false ? {} : { connections: { url: CONNECTIONS_URL, fetch } });
  ref.env = env;
  const acme = await org(env, "acme");
  return { env, acme, provider, core, requests, fetch, ref };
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
    expect(body).toContain("<p>None</p>");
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
    expect(page).toMatch(/>Gmail<\/a> <small>You<\/small>/);
    const [c] = await listConnections(core.db, acme.id);
    expect(c).toMatchObject({ status: "active", owner: { kind: "person", id: acme.member.id } });
    // An admin sees a member's own connection by the member's name, and may disconnect it (never use it).
    const admin = await html(acme.owner.browser.fetch("/orgs/acme/connections"));
    expect(admin).toMatch(/>Gmail<\/a> <small>member<\/small>/);
    const detail = await html(acme.owner.browser.fetch(`/orgs/acme/connections/${c!.id}`));
    expect(detail).toContain("<h1>Gmail</h1>");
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
    expect(list).toMatch(/>Slack<\/a> <small>Workspace<\/small>/);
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
    expect(await html(owner.fetch("/orgs/acme/connections"))).toContain("<small>Workspace · Everyone in the workspace, Notes, Scout</small>");
    // Names, never ids.
    expect(shown.replace(/value="[^"]*"/g, "")).not.toContain("agt_0123456789abcdef");

    const [c] = await listConnections(core.db, acme.id);
    expect(mayUse(c!, { kind: "person", id: acme.member.id })).toBe(true);
    expect(mayUse(c!, { kind: "agent", id: "agt_0123456789abcdef" })).toBe(true);
    expect(mayUse(c!, { kind: "app", id: "podium" })).toBe(true);

    // A member sees the workspace's connection but cannot change it.
    const member = await html(acme.member.browser.fetch(`/orgs/acme/connections/${id}`));
    expect(member).toContain("<h1>Slack</h1>");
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
