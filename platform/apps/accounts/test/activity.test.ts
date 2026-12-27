import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { EVENTS_AUDIENCE, hasScope, type AccessTokenClaims } from "@admetos/contracts";
import { memoryProvider, type RealtimeBrowserFeed } from "@admetos/sdk/realtime";
import { ACTIVITY_POLL_MS, ACTIVITY_SCRIPT, CONSOLE_BUS_TOKEN_TTL_SECONDS, type ActivityOptions } from "../src/activity.js";
import { install } from "../src/installations.js";
import { ISSUER, manifest, org, person, register, setup, verifier, type Env } from "./helpers.js";

const EVENTS_URL = "https://events.test";
const feed: RealtimeBrowserFeed = {
  origin: "https://live.test",
  url: (token, channels) => `https://live.test/sse?channels=${encodeURIComponent(channels.join(","))}&accessToken=${encodeURIComponent(token)}`,
};

/** What the bus holds per org, as full envelopes: the fake answers with more than a summary to prove Accounts drops it. */
type Stored = Record<string, unknown>;

/**
 * A fake Events API: verifies the console's token with Accounts' own JWKS,
 * answers `GET /v1/activity` and `POST /v1/realtime/token` (minted by the
 * memory realtime adapter, which refuses another org's channel), and records
 * every call.
 */
function fakeBus(envRef: { env?: Env }) {
  const store = new Map<string, Stored[]>();
  const calls: { path: string; token: string; claims: AccessTokenClaims; body?: unknown }[] = [];
  const realtime = memoryProvider();
  const state = { down: false, realtimeDown: false };
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== EVENTS_URL) throw new Error(`unexpected fetch ${url}`);
    if (state.down) return Response.json({ error: "down" }, { status: 503 });
    const token = /^Bearer (\S+)$/.exec(new Headers(init?.headers).get("authorization") ?? "")?.[1] ?? "";
    let claims: AccessTokenClaims;
    try {
      claims = await (await verifier(envRef.env!, EVENTS_AUDIENCE)).verifyAccessToken(token);
    } catch {
      return Response.json({ error: "invalid token" }, { status: 401 });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path: url.pathname, token, claims, body });
    if (url.pathname === "/v1/activity") {
      if (!hasScope(claims.scope, "events:read")) return Response.json({ error: "scope" }, { status: 403 });
      return Response.json({ activity: [...(store.get(claims.org.id) ?? [])].reverse() });
    }
    if (url.pathname === "/v1/realtime/token") {
      if (!hasScope(claims.scope, "realtime:subscribe")) return Response.json({ error: "scope" }, { status: 403 });
      if (state.realtimeDown) return Response.json({ error: "realtime unavailable" }, { status: 503 });
      try {
        return Response.json(await realtime.issueSubscribeToken({ orgId: claims.org.id, clientId: claims.sub, channels: body.channels, ttlSeconds: 3600 }));
      } catch {
        return Response.json({ error: "outside your org" }, { status: 403 });
      }
    }
    return Response.json({ error: "not found" }, { status: 404 });
  }) as typeof fetch;
  const publish = (orgId: string, e: Stored) => store.set(orgId, [...(store.get(orgId) ?? []), e]);
  return { fetch: fetcher, calls, publish, state };
}

let seq = 0;
function event(orgId: string, extra: Stored = {}): Stored {
  seq += 1;
  return {
    id: `evt_${String(seq).padStart(8, "0")}`,
    type: "com.admetos.operate.task.completed",
    subject: `tsk_${seq}`,
    source: "adm://operate",
    time: new Date(Date.UTC(2026, 11, 7, 10, seq)).toISOString(),
    actortype: "agent",
    // Never shown: the fake bus sends these to prove Accounts keeps only the summary.
    actorid: "agt_hidden0001",
    data: { title: "launch codes" },
    orgid: orgId,
    ...extra,
  };
}

async function world(activity: Partial<ActivityOptions> | null = {}) {
  const ref: { env?: Env } = {};
  const bus = fakeBus(ref);
  const env = await setup(activity === null ? {} : { activity: { eventsUrl: EVENTS_URL, feed, fetch: bus.fetch, ...activity } });
  ref.env = env;
  const acme = await org(env, "acme");
  return { env, bus, acme };
}

const get = async (browser: { fetch(url: string): Promise<Response> }, path: string) => {
  const res = await browser.fetch(path);
  return { status: res.status, headers: res.headers, html: await res.text() };
};

describe("activity page", () => {
  it("shows a member the org's newest events, summaries only", async () => {
    const { bus, acme } = await world();
    bus.publish(acme.id, event(acme.id, { type: "com.admetos.operate.task.created", actortype: "user" }));
    bus.publish(acme.id, event(acme.id, { subject: undefined, actortype: "system" }));
    const newest = event(acme.id, { traceId: "4bf92f3577b34da6a3ce929d0e0e4736" });
    bus.publish(acme.id, newest);

    const page = await get(acme.member.browser, "/orgs/acme/activity");
    expect(page.status).toBe(200);
    const ids = [...page.html.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids[0]).toBe(newest.id);
    expect(ids).toHaveLength(3);
    expect(page.html).toContain("task.completed");
    expect(page.html).toContain("task.created");
    expect(page.html).toContain(`<code>${newest.subject as string}</code>`);
    // The trace its webhook deliveries share, selectable in one click; rows without one show none.
    expect(page.html).toContain(`<code class="trace" title="Trace">4bf92f3577b34da6a3ce929d0e0e4736</code>`);
    expect(page.html.match(/class="trace"/g)).toHaveLength(1);
    expect(page.html).toContain("operate");
    for (const label of ["Agent", "Person", "App"]) expect(page.html).toContain(label);
    for (const leak of ["launch codes", "agt_hidden0001", "com.admetos.operate."]) expect(page.html).not.toContain(leak);
  });

  it("names the publishing app by its installed name", async () => {
    const { env, bus, acme } = await world();
    const app = await register(env, manifest({ id: "operate" }));
    await install((await env.auth.$context).adapter, { orgId: acme.id, appId: app.appId, declared: ["org:read"], by: acme.owner.id });
    bus.publish(acme.id, event(acme.id));
    bus.publish(acme.id, event(acme.id, { source: "adm://stored", type: "com.admetos.stored.memory.created" }));
    const page = await get(acme.owner.browser, "/orgs/acme/activity");
    expect(page.html).toMatch(/<span>Notes task\.completed <small><time/);
    expect(page.html).toMatch(/<span>stored memory\.created <small><time/);
  });

  it("refuses anyone outside the org, whether or not it exists, before reading the bus", async () => {
    const { env, bus, acme } = await world();
    bus.publish(acme.id, event(acme.id));
    const stranger = await person(env, "stranger@example.com");
    for (const path of ["/orgs/acme/activity", "/orgs/acme/activity/feed", "/orgs/nowhere/activity", "/orgs/nowhere/activity/feed"]) {
      const res = await get(stranger.browser, path);
      expect(res.status).toBe(403);
      expect(res.html).not.toContain("task.completed");
    }
    expect(bus.calls).toHaveLength(0);
  });

  it("has no HTTP route to the console's bus token", async () => {
    const { acme } = await world();
    const member = acme.member;
    for (const path of ["/console-bus-token", "/api/auth/console-bus-token"]) {
      const res = await member.browser.fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ISSUER },
        body: JSON.stringify({ org: { id: acme.id, slug: "acme", name: "Acme" } }),
      });
      expect(res.status).not.toBe(200);
      expect(await res.text()).not.toMatch(/eyJ[\w-]+\.eyJ/);
    }
  });

  it("sends a signed-out visitor to sign in and back", async () => {
    const { env } = await world();
    const res = await env.app.request(`${ISSUER}/orgs/acme/activity`);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/login?next=${encodeURIComponent("/orgs/acme/activity")}`);
  });

  it("reads the bus with a short, single-org, read-only token that never reaches the page", async () => {
    const { bus, acme } = await world();
    const page = await get(acme.member.browser, "/orgs/acme/activity");
    expect(bus.calls.map((c) => c.path).sort()).toEqual(["/v1/activity", "/v1/realtime/token"]);
    for (const call of bus.calls) {
      expect(call.claims.aud).toBe(EVENTS_AUDIENCE);
      expect(call.claims.scope.split(" ").sort()).toEqual(["events:read", "realtime:subscribe"]);
      expect(call.claims.org).toMatchObject({ id: acme.id, slug: "acme", role: "app" });
      expect(call.claims.app).toBe("accounts");
      expect(call.claims.sub).toBe("accounts");
      expect(call.claims.act).toBeUndefined();
      expect(call.claims.exp - call.claims.iat).toBeLessThanOrEqual(CONSOLE_BUS_TOKEN_TTL_SECONDS);
      expect(page.html).not.toContain(call.token);
    }
    // The realtime token asked for is the org's events channel and nothing else.
    expect(bus.calls.find((c) => c.path === "/v1/realtime/token")!.body).toEqual({ channels: [`org:${acme.id}:events`] });
  });

  it("hands the page a subscribe URL for its org's channel and allows only that origin", async () => {
    const { acme } = await world();
    const page = await get(acme.member.browser, "/orgs/acme/activity");
    const live = /data-live="([^"]+)"/.exec(page.html)?.[1]?.replaceAll("&amp;", "&");
    expect(live).toBeDefined();
    const url = new URL(live!);
    expect(url.origin).toBe(feed.origin);
    expect(url.searchParams.get("channels")).toBe(`org:${acme.id}:events`);
    // The memory adapter's token names its org and channels; it would have refused any other org's.
    expect(url.searchParams.get("accessToken")).toBe(`mem.${acme.id}.org:${acme.id}:events`);
    const csp = page.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(page.html).toContain('<body class="ac" data-layout="console">');
    expect(csp).toContain(`connect-src 'self' ${feed.origin};`);
    expect(page.html).toContain(`<script src="/assets/activity.js" referrerpolicy="no-referrer" defer></script>`);
    expect(page.html).toContain(`data-feed="/orgs/acme/activity/feed"`);
  });

  it("serves the script it names, with no vendor in it", async () => {
    const { env } = await world();
    const res = await env.app.request(`${ISSUER}/assets/activity.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
    const js = await res.text();
    expect(js).toBe(ACTIVITY_SCRIPT);
    expect(js.toLowerCase()).not.toContain("ably");
  });

  it("is linked from the org page", async () => {
    const { acme } = await world();
    expect((await get(acme.member.browser, "/orgs/acme")).html).toContain(`<a class="ui-tab" href="/orgs/acme/activity">Activity</a>`);
  });
});

describe("activity feed", () => {
  it("returns the rows the page merges, and checks membership on every call", async () => {
    const { env, bus, acme } = await world();
    bus.publish(acme.id, event(acme.id));
    const first = await get(acme.member.browser, "/orgs/acme/activity/feed");
    expect(first.status).toBe(200);
    expect(first.html.startsWith("<li data-id=")).toBe(true);
    const later = event(acme.id);
    bus.publish(acme.id, later);
    const second = await get(acme.member.browser, "/orgs/acme/activity/feed");
    expect(/data-id="([^"]+)"/.exec(second.html)?.[1]).toBe(later.id);
    expect(second.html).not.toContain("launch codes");

    await env.auth.api.removeMember({ headers: acme.owner.headers, body: { memberIdOrEmail: acme.member.email, organizationId: acme.id } });
    expect((await get(acme.member.browser, "/orgs/acme/activity/feed")).status).toBe(403);
  });
});

describe("fallback", () => {
  it("polls when realtime is not configured", async () => {
    const { bus, acme } = await world({ feed: undefined });
    const page = await get(acme.member.browser, "/orgs/acme/activity");
    expect(page.status).toBe(200);
    expect(page.html).not.toContain("data-live");
    expect(page.html).toContain(`data-poll="${ACTIVITY_POLL_MS}"`);
    expect(page.headers.get("content-security-policy")).toContain("connect-src 'self';");
    expect(bus.calls.map((c) => c.path)).toEqual(["/v1/activity"]);
  });

  it("polls when the bus will not mint a realtime token", async () => {
    const { bus, acme } = await world();
    bus.state.realtimeDown = true;
    bus.publish(acme.id, event(acme.id));
    const page = await get(acme.member.browser, "/orgs/acme/activity");
    expect(page.status).toBe(200);
    expect(page.html).not.toContain("data-live");
    expect(page.html).toContain("task.completed");
  });

  it("says so when the bus is down or not configured, and keeps the page", async () => {
    const { bus, acme } = await world();
    bus.state.down = true;
    const page = await get(acme.member.browser, "/orgs/acme/activity");
    expect(page.status).toBe(200);
    expect(page.html).toContain("Activity is unavailable right now");
    expect(page.html).toContain(`<p id="activity-empty" hidden>`);
    expect((await get(acme.member.browser, "/orgs/acme/activity/feed")).status).toBe(503);

    const none = await world(null);
    const off = await get(none.acme.member.browser, "/orgs/acme/activity");
    expect(off.status).toBe(200);
    expect(off.html).toContain("Activity is unavailable right now");
    expect(off.html).not.toContain("data-live");
  });
});

// ---- the page's script, run against a minimal DOM -------------------------

class FakeLi {
  parent?: FakeList;
  constructor(readonly dataset: { id?: string }) {}
  remove() {
    this.parent?.items.splice(this.parent.items.indexOf(this), 1);
  }
}

class FakeList {
  items: FakeLi[] = [];
  constructor(readonly dataset: Record<string, string>) {}
  get children() {
    return [...this.items];
  }
  get lastElementChild() {
    return this.items[this.items.length - 1];
  }
  prepend(...nodes: FakeLi[]) {
    for (const n of nodes) n.parent = this;
    this.items.unshift(...nodes);
  }
  replaceChildren(...nodes: FakeLi[]) {
    for (const n of nodes) n.parent = this;
    this.items = nodes;
  }
}

function rows(...ids: string[]) {
  return ids.map((id) => `<li data-id="${id}">${id}</li>`).join("");
}

function runScript(dataset: Record<string, string>) {
  const list = new FakeList({ feed: "/orgs/acme/activity/feed", max: "3", poll: String(ACTIVITY_POLL_MS), ...dataset });
  const empty = { hidden: false };
  const intervals: { ms: number; cleared: boolean }[] = [];
  const timeouts: (() => void)[] = [];
  const fetches: string[] = [];
  const responder = { next: () => new Response(rows("a"), { status: 200 }) };
  const sources: { url: string; readyState: number; closed: boolean; onopen?: () => void; onmessage?: () => void; onerror?: () => void; close(): void }[] = [];
  class EventSource {
    static CLOSED = 2;
    readyState = 1;
    closed = false;
    onopen?: () => void;
    onmessage?: () => void;
    onerror?: () => void;
    constructor(readonly url: string) {
      sources.push(this);
    }
    close() {
      this.closed = true;
    }
  }
  const window: Record<string, unknown> = { EventSource };
  const document = {
    getElementById: (id: string) => (id === "activity" ? list : id === "activity-empty" ? empty : null),
    createElement: () => {
      const t = { content: { children: [] as FakeLi[] } };
      return Object.defineProperty(t, "innerHTML", {
        set(html: string) {
          t.content.children = [...html.matchAll(/<li data-id="([^"]+)"/g)].map((m) => new FakeLi({ id: m[1]! }));
        },
      });
    },
  };
  runInNewContext(ACTIVITY_SCRIPT, {
    window,
    document,
    EventSource,
    Array,
    Set,
    Number,
    fetch: async (url: string) => {
      fetches.push(url);
      return responder.next();
    },
    setInterval: (_fn: () => void, ms: number) => intervals.push({ ms, cleared: false }),
    clearInterval: (id: number) => {
      if (id) intervals[id - 1]!.cleared = true;
    },
    setTimeout: (fn: () => void) => timeouts.push(fn),
    clearTimeout: () => {},
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { list, empty, intervals, timeouts, fetches, sources, responder, settle };
}

describe("activity script", () => {
  it("polls every 15 seconds without a live URL", () => {
    const s = runScript({});
    expect(s.sources).toHaveLength(0);
    expect(s.intervals).toEqual([{ ms: ACTIVITY_POLL_MS, cleared: false }]);
  });

  it("refetches on each nudge, merges newest first, and keeps at most max rows", async () => {
    const s = runScript({ live: "https://live.test/sse?x=1" });
    expect(s.sources[0]!.url).toBe("https://live.test/sse?x=1");
    expect(s.intervals).toHaveLength(0);

    s.sources[0]!.onmessage!();
    s.sources[0]!.onmessage!();
    expect(s.fetches).toHaveLength(0); // debounced
    s.timeouts.at(-1)!();
    await s.settle();
    expect(s.fetches).toEqual(["/orgs/acme/activity/feed"]);
    expect(s.list.items.map((i) => i.dataset.id)).toEqual(["a"]);
    expect(s.empty.hidden).toBe(true);

    s.responder.next = () => new Response(rows("d", "c", "b", "a"), { status: 200 });
    s.timeouts.at(-1)!();
    await s.settle();
    expect(s.list.items.map((i) => i.dataset.id)).toEqual(["d", "c", "b"]);
  });

  it("falls back to polling when the stream closes", async () => {
    const s = runScript({ live: "https://live.test/sse" });
    s.sources[0]!.readyState = 1;
    s.sources[0]!.onerror!(); // a reconnecting stream is left to reconnect
    expect(s.intervals).toHaveLength(0);
    s.sources[0]!.readyState = 2;
    s.sources[0]!.onerror!();
    await s.settle();
    expect(s.intervals).toEqual([{ ms: ACTIVITY_POLL_MS, cleared: false }]);
    expect(s.fetches).toHaveLength(1);
  });

  it("stops listening once the viewer is refused", async () => {
    const s = runScript({ live: "https://live.test/sse" });
    s.responder.next = () => new Response("", { status: 403 });
    s.sources[0]!.onopen!();
    await s.settle();
    expect(s.sources[0]!.closed).toBe(true);
    s.sources[0]!.onmessage!();
    s.timeouts.at(-1)!();
    await s.settle();
    expect(s.fetches).toHaveLength(1);
  });
});
