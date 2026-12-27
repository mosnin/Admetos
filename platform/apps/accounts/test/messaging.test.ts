import { describe, expect, it } from "vitest";
import { decodeJwt } from "jose";
import { ACCOUNTS_EVENT_TYPES, MESSAGING_AUDIENCE, type EventEnvelope } from "@admetos/contracts";
import { bindAgent } from "../src/agents.js";
import { withMessagingLifecycle } from "../src/messaging.js";
import { org, person, setup } from "./helpers.js";

const URL_ = "https://messaging.example.com";
const HANDLE = "hdl_01jx0000000000000000000001";

/** A stand-in for the messaging service's manage API: remembers each call and the token's claims. */
function service(opts: { down?: boolean; refuse?: string; slack?: { team?: string; url?: string } } = {}) {
  const calls: { method: string; path: string; body: any; claims: Record<string, any> }[] = [];
  const state = {
    channels: ["imessage", "sms"],
    handles: [
      { id: HANDLE, channel: "imessage", address: "+1 ••• 0101", status: "verified", primary: true, stopped: false, approvals: true, verifiedAt: 1 },
      { id: "hdl_01jx0000000000000000000002", channel: "sms", address: "+1 ••• 0102", status: "pending", primary: false, stopped: false, approvals: true, verify: { code: "K7Q2XMPA", to: "+15550100901", expiresAt: 2 } },
    ],
    quietHours: null as null | { start: string; end: string; timeZone: string },
    defaultOrg: null as string | null,
    routes: [] as { org: string; destination: string; approvals: boolean }[],
    grants: [],
  };
  const f = (async (url: URL | string, init: RequestInit) => {
    const u = new URL(String(url));
    const token = String((init.headers as Record<string, string>).authorization).replace(/^Bearer /, "");
    calls.push({ method: init.method!, path: u.pathname, body: init.body ? JSON.parse(String(init.body)) : undefined, claims: decodeJwt(token) });
    if (opts.down) return new Response("{}", { status: 503 });
    if (opts.refuse && init.method !== "GET") return Response.json({ error: opts.refuse }, { status: 400 });
    if (u.pathname === "/v1/manage/state") return Response.json(state);
    if (u.pathname === "/v1/manage/installs/slack/T0001" && init.method === "DELETE") {
      if (opts.slack) delete opts.slack.team;
      return new Response(null, { status: 204 });
    }
    if (u.pathname === "/v1/manage/installs") {
      const team = opts.slack?.team;
      return Response.json({ providers: opts.slack ? ["slack"] : [], installs: team ? [{ provider: "slack", id: "T0001", name: team, installedAt: 1 }] : [] });
    }
    if (u.pathname === "/v1/manage/installs/slack") return Response.json({ url: opts.slack?.url ?? "https://slack.com/oauth/v2/authorize?state=s1" }, { status: 201 });
    if (u.pathname.startsWith("/v1/manage/handles")) return init.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ handle: state.handles[0] }, { status: 201 });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  return { calls, fetch: f, state };
}

describe("the Messaging page", () => {
  it("shows handles, the codes to send, and a route per workspace with its agents", async () => {
    const s = service();
    const env = await setup({ messaging: { url: URL_, fetch: s.fetch } });
    const acme = await org(env, "acme");
    await bindAgent((await env.auth.$context).adapter, { orgId: acme.id, agentId: "agt_live_ledger001", name: "Ledger bot", appId: "govern" });
    const res = await acme.member.browser.fetch("/messaging");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<h1>Messaging</h1>");
    expect(html).toContain("<strong>K7Q2XMPA</strong> to <strong>+15550100901</strong>");
    expect(html).toContain('<option value="agt_live_ledger001">Ledger bot</option>');
    // No script of its own: the only one is the squircle engine every signed-in page loads.
    expect(html.match(/<script[^>]*>/g)).toEqual(['<script src="/assets/squircles.js" referrerpolicy="no-referrer" defer>']);
    // The manage token: Accounts' own, at the messaging audience, naming the person in a workspace they belong to.
    const claims = s.calls[0]!.claims;
    expect(claims).toMatchObject({ aud: MESSAGING_AUDIENCE, app: "accounts", scope: "messaging:manage", sub: acme.member.id });
    expect(claims.org.role).toMatch(/owner|member/);
    // The account page links to it.
    expect(await (await acme.member.browser.fetch("/")).text()).toContain('href="/messaging"');
  });

  it("routes to an active agent of the workspace only, with that workspace's token", async () => {
    const s = service();
    const env = await setup({ messaging: { url: URL_, fetch: s.fetch } });
    const acme = await org(env, "acme");
    const globex = await org(env, "globex");
    await bindAgent((await env.auth.$context).adapter, { orgId: acme.id, agentId: "agt_live_ledger001", name: "Ledger bot", appId: "govern" });
    await bindAgent((await env.auth.$context).adapter, { orgId: globex.id, agentId: "agt_live_globex001", name: "Other", appId: "govern" });
    const ok = await acme.member.browser.post("/messaging/route", { org: "acme", agent: "agt_live_ledger001", approvals: "on" });
    expect(ok.status).toBe(303);
    const put = s.calls.find((c) => c.path === "/v1/manage/route")!;
    expect(put.body).toEqual({ destination: { kind: "agent", id: "agt_live_ledger001" }, approvals: true });
    expect(put.claims.org.id).toBe(acme.id);
    // An agent of another workspace, or a workspace the person is not in: refused before the service is asked.
    const before = s.calls.length;
    expect((await acme.member.browser.post("/messaging/route", { org: "acme", agent: "agt_live_globex001" })).status).toBe(400);
    expect((await acme.member.browser.post("/messaging/route", { org: "globex", agent: "agt_live_globex001" })).status).toBe(400);
    expect(s.calls.slice(before).filter((c) => c.path === "/v1/manage/route")).toEqual([]);
  });

  it("adds, confirms and removes handles, and refuses posts from elsewhere", async () => {
    const s = service();
    const env = await setup({ messaging: { url: URL_, fetch: s.fetch } });
    const me = await person(env, "ada@example.com");
    expect((await me.browser.post("/messaging/handles", { channel: "imessage", address: "+1 555 010 0101" })).status).toBe(303);
    expect(s.calls.find((c) => c.method === "POST" && c.path === "/v1/manage/handles")!.body).toEqual({ channel: "imessage", address: "+1 555 010 0101" });
    expect((await me.browser.post("/messaging/confirm", { handle: HANDLE, code: "ABCD2345" })).status).toBe(200);
    expect(s.calls.find((c) => c.path === `/v1/manage/handles/${HANDLE}/confirm`)!.body).toEqual({ code: "ABCD2345" });
    expect((await me.browser.post("/messaging/remove", { handle: HANDLE })).status).toBe(303);
    expect((await me.browser.post("/messaging/remove", { handle: "../state" })).status).toBe(400);
    const forged = await me.browser.fetch("/messaging/remove", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" }, body: `handle=${HANDLE}` });
    expect(forged.status).toBe(403);
  });

  it("says what went wrong in its own words, and when the service is down", async () => {
    const env = await setup({ messaging: { url: URL_, fetch: service({ refuse: "handle_taken" }).fetch } });
    const me = await person(env, "ada@example.com");
    const r = await me.browser.post("/messaging/confirm", { handle: HANDLE, code: "ABCD2345" });
    expect(r.status).toBe(400);
    expect(await r.text()).toContain('<p role="alert" id="error">That&#39;s linked to another account</p>');

    const down = await setup({ messaging: { url: URL_, fetch: service({ down: true }).fetch } });
    const you = await person(down, "bo@example.com");
    const page = await you.browser.fetch("/messaging");
    expect(page.status).toBe(503);
    expect(await page.text()).toContain("Messaging is unavailable right now");
  });

  it("lets owners and admins add Slack to a workspace, and says how it went", async () => {
    const s = service({ slack: {} });
    const env = await setup({ messaging: { url: URL_, fetch: s.fetch } });
    const acme = await org(env, "acme");
    // The owner sees the control; a member does not, and cannot start an install by posting.
    const owner = await (await acme.owner.browser.fetch("/messaging")).text();
    expect(owner).toContain('<form method="post" action="/messaging/slack"><input type="hidden" name="org" value="acme"><button type="submit">Add to Slack</button></form>');
    expect(await (await acme.member.browser.fetch("/messaging")).text()).not.toContain("Add to Slack");
    expect((await acme.member.browser.post("/messaging/slack", { org: "acme" })).status).toBe(403);
    expect(s.calls.filter((c) => c.method === "POST" && c.path === "/v1/manage/installs/slack")).toEqual([]);
    // The owner is sent to Slack, as the owner of that workspace.
    const go = await acme.owner.browser.post("/messaging/slack", { org: "acme" });
    expect(go.status).toBe(303);
    expect(go.headers.get("location")).toBe("https://slack.com/oauth/v2/authorize?state=s1");
    const start = s.calls.find((c) => c.method === "POST" && c.path === "/v1/manage/installs/slack")!;
    expect(start.claims.org).toMatchObject({ id: acme.id, role: "owner" });
    // Back from Slack: one line for each outcome, and an unknown one reads as a failure.
    expect(await (await acme.owner.browser.fetch("/messaging?slack=installed")).text()).toContain('<p role="status">Slack added</p>');
    expect(await (await acme.owner.browser.fetch("/messaging?slack=taken")).text()).toContain("already added to another workspace");
    expect(await (await acme.owner.browser.fetch("/messaging?slack=nonsense")).text()).toContain("Slack couldn&#39;t be added. Try again.");
    // Only Slack's own page is a place to send someone.
    const elsewhere = await setup({ messaging: { url: URL_, fetch: service({ slack: { url: "https://evil.example/x" } }).fetch } });
    const other = await org(elsewhere, "acme");
    expect((await other.owner.browser.post("/messaging/slack", { org: "acme" })).status).toBe(503);
  });

  it("shows the Slack workspace bound to a workspace by name", async () => {
    const env = await setup({ messaging: { url: URL_, fetch: service({ slack: { team: "Acme <HQ>" } }).fetch } });
    const acme = await org(env, "acme");
    const html = await (await acme.owner.browser.fetch("/messaging")).text();
    expect(html).toContain("<p>Slack: Acme &lt;HQ&gt;</p>");
    expect(html).not.toContain("Add to Slack");
  });

  it("lets owners and admins disconnect the bound Slack workspace, after a second step", async () => {
    const s = service({ slack: { team: "Acme HQ" } });
    const env = await setup({ messaging: { url: URL_, fetch: s.fetch } });
    const acme = await org(env, "acme");
    // The owner sees Disconnect behind its own disclosure; a member sees neither, and cannot post it.
    const owner = await (await acme.owner.browser.fetch("/messaging")).text();
    expect(owner).toContain('<details><summary>Disconnect Slack</summary><form method="post" action="/messaging/slack/remove"><input type="hidden" name="org" value="acme"><input type="hidden" name="install" value="T0001">');
    expect(owner).toContain("<p>Messages in Acme HQ stop reaching ACME.</p>");
    expect(await (await acme.member.browser.fetch("/messaging")).text()).not.toContain("Disconnect Slack");
    expect((await acme.member.browser.post("/messaging/slack/remove", { org: "acme", install: "T0001" })).status).toBe(403);
    expect((await acme.owner.browser.post("/messaging/slack/remove", { org: "acme", install: "../state" })).status).toBe(403);
    const forged = await acme.owner.browser.fetch("/messaging/slack/remove", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" }, body: "org=acme&install=T0001" });
    expect(forged.status).toBe(403);
    expect(s.calls.filter((c) => c.method === "DELETE")).toEqual([]);
    // The owner disconnects it, as the owner of that workspace; the page says so and offers Add to Slack again.
    const done = await acme.owner.browser.post("/messaging/slack/remove", { org: "acme", install: "T0001" });
    expect(done.status).toBe(200);
    const html = await done.text();
    expect(html).toContain('<p role="status">Slack disconnected</p>');
    expect(html).toContain("Add to Slack");
    const del = s.calls.find((c) => c.method === "DELETE")!;
    expect(del.path).toBe("/v1/manage/installs/slack/T0001");
    expect(del.claims.org).toMatchObject({ id: acme.id, role: "owner" });
  });

  it("is absent without the service", async () => {
    const env = await setup();
    const me = await person(env, "ada@example.com");
    expect((await me.browser.fetch("/messaging")).status).toBe(404);
    expect(await (await me.browser.fetch("/")).text()).not.toContain('href="/messaging"');
  });
});

describe("lifecycle events reach the messaging service", () => {
  it("forwards only the events that end access, after the bus", async () => {
    const sent: string[] = [];
    const posted: { url: string; body: any; auth: string }[] = [];
    const bus = { publish: async (_o: unknown, events: EventEnvelope[]) => void sent.push(...events.map((e) => e.type)) };
    const f = (async (url: URL, init: RequestInit) => {
      posted.push({ url: String(url), body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).authorization! });
      return new Response(JSON.stringify({ applied: 1 }));
    }) as unknown as typeof fetch;
    const pub = withMessagingLifecycle(bus, { url: URL_, fetch: f, token: async () => "tok" });
    const org = { id: "org_1", slug: "acme", name: "Acme" };
    const envelope = (type: string, id: string) => ({ id, type, orgid: "org_1", data: { org: "org_1" } }) as unknown as EventEnvelope;
    await pub.publish(org, [envelope("com.admetos.accounts.member.added", "evt_a"), envelope(ACCOUNTS_EVENT_TYPES.personErased, "evt_b")]);
    expect(sent).toHaveLength(2);
    expect(posted).toEqual([{ url: `${URL_}/v1/lifecycle`, auth: "Bearer tok", body: { events: [{ id: "evt_b", type: ACCOUNTS_EVENT_TYPES.personErased, orgid: "org_1", data: { org: "org_1" } }] } }]);
  });
});
