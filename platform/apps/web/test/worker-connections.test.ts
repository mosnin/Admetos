// The Worker's connections routes: the person's connections and their own Slack link's channel choice,
// asked of Accounts as the person (ADR 0035, 0051, 0069). Accounts calls the connections service with its
// own credential; this Worker never does, and never passes on what Accounts or the service said.
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env, SESSION_COOKIE } from "../worker/index";
import { seal, sealKey } from "../worker/seal";
import { memoryStorage, type SessionRecord, Vault } from "../worker/vault";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const ORIGIN = "https://app.admetos.test";
const ISSUER = "https://accounts.admetos.test";
const SLACK = "con_0123456789abcdefghijklmnop";
const GITHUB = "con_1123456789abcdefghijklmnop";
const OTHERS = "con_2123456789abcdefghijklmnop";
const record: SessionRecord = { sub: "usr_1", sid: "sid_1", name: "Ada", email: "ada@example.com", org: { id: "org_1", slug: "northwind", name: "Northwind", role: "admin", personal: false }, refreshToken: "rt_0", createdAt: 0 };

const CONNECTIONS = {
  connections: [
    { id: SLACK, toolkit: "slack", name: "Slack", account: "ada@northwind.dev", owner: "me", ownerName: "You", direct: false, status: "active", createdAt: Date.UTC(2026, 11, 1), manageable: true, grants: [{ grantee: { kind: "agent", id: "agt_0123456789abcdefghijklmnop" }, name: "Scout" }] },
    { id: GITHUB, toolkit: "github", name: "GitHub", owner: "workspace", ownerName: "Workspace", direct: true, status: "failed", createdAt: Date.UTC(2026, 10, 1), manageable: true, grants: [{ grantee: { kind: "members" }, name: "Everyone in the workspace" }] },
    { id: OTHERS, toolkit: "gmail", name: "Gmail", owner: "member", ownerName: "Ben", direct: false, status: "active", createdAt: Date.UTC(2026, 10, 2), manageable: true, grants: [] },
  ],
};
const PAGE = { selected: ["C0ROADMAP"], readable: ["C0ROADMAP"], revision: 3, channels: [{ id: "C0ROADMAP", name: "roadmap", private: false, selected: true }], next: "dGVhbTpDMDE=" };

afterEach(() => vi.unstubAllGlobals());

type Asked = { url: string; method: string; auth: string | null; body: unknown };

function upstream(answer: (a: Asked) => Response | Promise<Response>) {
  const asked: Asked[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const a = { url, method: init.method ?? "GET", auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(init.body as string) : null };
    asked.push(a);
    return answer(a);
  });
  return asked;
}

async function harness(r: SessionRecord | null = record) {
  const vault = new Vault(memoryStorage(), async () => ({ accessToken: "at_accounts", expiresIn: 300, refreshToken: null }));
  if (r) await vault.create(r);
  const env = { APP_ORIGIN: ORIGIN, SESSION_KEY: KEY, ISSUER, VAULT: { idFromName: (s: string) => s, get: () => vault } } as unknown as Env;
  const cookie = r ? `${SESSION_COOKIE}=${await seal(await sealKey(KEY), SESSION_COOKIE, { sid: r.sid, sub: r.sub }, 600)}` : "";
  return async (path: string, init: { method?: string; body?: string; origin?: string } = {}) => {
    const headers: Record<string, string> = { cookie };
    if (init.method === "POST") headers.origin = init.origin ?? ORIGIN;
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method: init.method ?? "GET", headers, ...(init.body !== undefined ? { body: init.body } : {}) }), env);
    return { status: res.status, body: (await res.json()) as unknown };
  };
}

describe("GET /api/connections", () => {
  it("asks Accounts as the person, never the connections service, and answers in the app's shapes", async () => {
    const asked = upstream(() => new Response(JSON.stringify(CONNECTIONS), { status: 200 }));
    const r = await (await harness())("/api/connections");
    expect(r.status).toBe(200);
    expect(r.body).toEqual([
      { id: SLACK, provider: "composio", toolkit: "slack", label: "Slack", account: "ada@northwind.dev", owner: "me", status: "active", grants: [{ kind: "agent", id: "agt_0123456789abcdefghijklmnop", name: "Scout" }], connectedAt: "2026-12-01T00:00:00.000Z" },
      { id: GITHUB, provider: "github", toolkit: "github", label: "GitHub", account: null, owner: "workspace", status: "failed", grants: [{ kind: "members", id: "members", name: "Everyone in the workspace" }], connectedAt: "2026-11-01T00:00:00.000Z" },
    ]);
    expect(asked).toEqual([{ url: `${ISSUER}/v1/orgs/org_1/connections`, method: "GET", auth: "Bearer at_accounts", body: null }]);
  });

  it("refuses without a session and asks no one", async () => {
    const asked = upstream(() => new Response("{}"));
    expect(await (await harness(null))("/api/connections")).toEqual({ status: 401, body: { error: "unauthenticated" } });
    expect(asked).toEqual([]);
  });

  it("maps refusals and failures to the closed set, never Accounts' words", async () => {
    for (const [answer, status, error] of [
      [() => new Response(JSON.stringify({ error: "forbidden", error_description: "not a member of that workspace" }), { status: 403 }), 403, "forbidden"],
      [() => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }), 503, "unavailable"],
      [() => new Response("oops", { status: 500 }), 503, "unavailable"],
      [() => new Response(JSON.stringify({ connections: [{ id: 1 }] }), { status: 200 }), 503, "unavailable"],
      [() => new Response("x".repeat(300 * 1024), { status: 200 }), 503, "unavailable"],
      [() => Promise.reject(new Error("down")), 503, "unavailable"],
    ] as const) {
      upstream(answer);
      expect(await (await harness())("/api/connections")).toEqual({ status, body: { error } });
    }
  });
});

describe("the Slack channel choice", () => {
  it("reads a page through Accounts, with the cursor passed on", async () => {
    const asked = upstream(() => new Response(JSON.stringify(PAGE), { status: 200 }));
    const r = await (await harness())(`/api/connections/${SLACK}/slack/channels?cursor=dGVhbTpDMDE%3D`);
    expect(r).toEqual({ status: 200, body: PAGE });
    expect(asked).toEqual([{ url: `${ISSUER}/v1/orgs/org_1/connections/${SLACK}/slack/channels?cursor=dGVhbTpDMDE%3D`, method: "GET", auth: "Bearer at_accounts", body: null }]);
  });

  it("saves through Accounts with the revision unchanged, and a stale one is a conflict", async () => {
    const asked = upstream((a) =>
      (a.body as { revision?: number }).revision === 3 ? new Response(JSON.stringify({ selected: [], readable: [], revision: 4 }), { status: 200 }) : new Response(JSON.stringify({ error: "stale_revision", error_description: "the choice changed since it was read" }), { status: 409 }),
    );
    const call = await harness();
    expect(await call(`/api/connections/${SLACK}/slack/channels`, { method: "POST", body: JSON.stringify({ channels: [], revision: 3 }) })).toEqual({ status: 200, body: { selected: [], readable: [], revision: 4 } });
    expect(await call(`/api/connections/${SLACK}/slack/channels`, { method: "POST", body: JSON.stringify({ channels: [], revision: 2 }) })).toEqual({ status: 409, body: { error: "conflict" } });
    expect(asked.map((a) => [a.url, a.method, a.auth, a.body])).toEqual([
      [`${ISSUER}/v1/orgs/org_1/connections/${SLACK}/slack/channels`, "PUT", "Bearer at_accounts", { channels: [], revision: 3 }],
      [`${ISSUER}/v1/orgs/org_1/connections/${SLACK}/slack/channels`, "PUT", "Bearer at_accounts", { channels: [], revision: 2 }],
    ]);
  });

  it("another person's link is not found, as Accounts answers it", async () => {
    upstream(() => new Response(JSON.stringify({ error: "not_found", error_description: "no such connection" }), { status: 404 }));
    expect(await (await harness())(`/api/connections/${OTHERS}/slack/channels`)).toEqual({ status: 404, body: { error: "not_found" } });
  });

  it("refuses a cross-site save, a malformed one, an oversized one and a malformed id, asking no one", async () => {
    const asked = upstream(() => new Response("{}"));
    const call = await harness();
    const path = `/api/connections/${SLACK}/slack/channels`;
    expect((await call(path, { method: "POST", body: JSON.stringify({ channels: [], revision: 1 }), origin: "https://evil.test" })).status).toBe(403);
    expect((await call(path, { method: "POST", body: JSON.stringify({ channels: "C0", revision: 1 }) })).status).toBe(400);
    expect((await call(path, { method: "POST", body: JSON.stringify({ channels: [] }) })).status).toBe(400);
    expect((await call(path, { method: "POST", body: "not json" })).status).toBe(400);
    expect((await call(path, { method: "POST", body: JSON.stringify({ channels: ["C".repeat(300 * 1024)], revision: 1 }) })).status).toBe(413);
    expect((await call("/api/connections/nope/slack/channels")).status).toBe(404);
    expect((await call("/api/connections/nope/slack/channels", { method: "POST", body: "{}" })).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it("is unavailable, in the app's words, when Accounts or the service behind it is down", async () => {
    upstream(() => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }));
    const call = await harness();
    expect(await call(`/api/connections/${SLACK}/slack/channels`)).toEqual({ status: 503, body: { error: "unavailable" } });
    expect(await call(`/api/connections/${SLACK}/slack/channels`, { method: "POST", body: JSON.stringify({ channels: [], revision: 3 }) })).toEqual({ status: 503, body: { error: "unavailable" } });
  });
});
