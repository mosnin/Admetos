// The Worker's GET /api/members: the workspace's people and teams from Accounts, asked as the person, in the
// app's shapes. Accounts keeps no presence, so only the viewer is here now; last activity and invitations
// come through only where Accounts gave them (owners and admins).
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env, SESSION_COOKIE } from "../worker/index";
import { seal, sealKey } from "../worker/seal";
import { toMembers } from "../worker/shapes";
import { memoryStorage, type SessionRecord, Vault } from "../worker/vault";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const ORIGIN = "https://app.admetos.test";
const ISSUER = "https://accounts.admetos.test";
const record: SessionRecord = { sub: "usr_1", sid: "sid_1", name: "Ada", email: "ada@example.com", org: { id: "org_1", slug: "northwind", name: "Northwind", role: "admin", personal: false }, refreshToken: "rt_0", createdAt: 0 };
const TEAM = "tem_0123456789abcdefghijklmnop";
const ANSWER = {
  members: [
    { userId: "usr_1", name: "Ada", email: "ada@example.com", role: "admin", teams: [TEAM], lastActiveAt: "2026-12-12T10:00:00.000Z" },
    { userId: "usr_2", name: "", email: "ben@example.com", role: "member", teams: [], lastActiveAt: null },
  ],
  teams: [{ id: TEAM, name: "Platform", members: 1 }],
  invitations: [{ id: "inv_1", email: "cy@example.com", role: "member" }],
};

afterEach(() => vi.unstubAllGlobals());

async function harness(r: SessionRecord = record, path = "/api/members") {
  const vault = new Vault(memoryStorage(), async () => ({ accessToken: "at_accounts", expiresIn: 300, refreshToken: null }));
  await vault.create(r);
  const env = { APP_ORIGIN: ORIGIN, SESSION_KEY: KEY, ISSUER, VAULT: { idFromName: (s: string) => s, get: () => vault } } as unknown as Env;
  const cookie = `${SESSION_COOKIE}=${await seal(await sealKey(KEY), SESSION_COOKIE, { sid: r.sid, sub: r.sub }, 600)}`;
  return async () => {
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie } }), env);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
}

describe("GET /api/members", () => {
  it("asks Accounts as the person and answers in the app's shapes", async () => {
    const asked: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      asked.push({ url, auth: new Headers(init.headers).get("authorization") });
      return new Response(JSON.stringify(ANSWER), { status: 200 });
    });
    const r = await (await harness())();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      members: [
        { id: "usr_1", name: "Ada", email: "ada@example.com", role: "admin", teams: [TEAM], online: true, lastSeenAt: "2026-12-12T10:00:00.000Z" },
        { id: "usr_2", name: "ben@example.com", email: "ben@example.com", role: "member", teams: [], online: false, lastSeenAt: null },
        { id: "inv_1", name: "cy@example.com", email: "cy@example.com", role: "member", teams: [], online: false, lastSeenAt: null, invited: true },
      ],
      teams: [{ id: TEAM, name: "Platform", members: 1 }],
    });
    expect(asked).toEqual([{ url: `${ISSUER}/v1/orgs/org_1/members`, auth: "Bearer at_accounts" }]);
  });

  it("leaves last activity out where Accounts did not give it", () => {
    const { members } = toMembers({ members: [{ userId: "usr_2", name: "Ben", email: "ben@example.com", role: "member", teams: [] }], teams: [] }, "usr_1");
    expect(members).toEqual([{ id: "usr_2", name: "Ben", email: "ben@example.com", role: "member", teams: [], online: false }]);
    expect("lastSeenAt" in members[0]!).toBe(false);
  });

  it("maps Accounts' refusals and failures to the closed set, never its words", async () => {
    for (const [answer, status, error] of [
      [() => new Response(JSON.stringify({ error: "forbidden", error_description: "not a member of that workspace" }), { status: 403 }), 403, "forbidden"],
      [() => new Response("oops", { status: 500 }), 503, "unavailable"],
      [() => new Response(JSON.stringify({ members: [{ userId: 1 }] }), { status: 200 }), 503, "unavailable"],
      [() => Promise.reject(new Error("down")), 503, "unavailable"],
    ] as const) {
      vi.stubGlobal("fetch", answer);
      expect(await (await harness())()).toEqual({ status, body: { error } });
    }
  });

  it("never follows a redirect with the person's token, and reads no answer past its cap", async () => {
    const redirects: RequestInit["redirect"][] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
      redirects.push(init.redirect);
      return new Response(JSON.stringify(ANSWER), { status: 200 });
    });
    expect((await (await harness())()).status).toBe(200);
    expect(redirects).toEqual(["error"]);
    // An answer that says it is too big, or turns out to be, is not read to the end.
    const huge = JSON.stringify({ ...ANSWER, pad: "x".repeat(1024 * 1024) });
    let pulled = 0;
    for (const answer of [
      () => new Response(huge, { status: 200, headers: { "content-length": String(huge.length) } }),
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(c) {
              pulled++;
              c.enqueue(new Uint8Array(64 * 1024).fill(32));
              if (pulled > 1000) c.close();
            },
          }),
          { status: 200 },
        ),
    ]) {
      vi.stubGlobal("fetch", answer);
      expect(await (await harness())()).toEqual({ status: 503, body: { error: "unavailable" } });
    }
    expect(pulled).toBeLessThan(40);
  });

  it("a session with no workspace has no members to read", async () => {
    vi.stubGlobal("fetch", () => {
      throw new Error("must not be called");
    });
    expect((await (await harness({ ...record, org: null }))()).status).toBe(404);
  });
});

describe("GET /api/audit", () => {
  it("uses the vault workspace, validates cursors and strips unknown fields", async () => {
    const fetcher = vi.fn(async () => Response.json({items:[],next:"45",privateDetail:"excluded"}));
    vi.stubGlobal("fetch", fetcher);
    const request = await harness(record,"/api/audit?org=ignored&cursor=123");
    expect(await request()).toEqual({status:200,body:{items:[],next:"45"}});
    expect(fetcher).toHaveBeenCalledWith(ISSUER+"/v1/orgs/org_1/audit?before=123",expect.objectContaining({redirect:"error"}));
    expect((await (await harness(record,"/api/audit?cursor=0"))()).status).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.stubGlobal("fetch", async () => Response.json({items:[{}],next:null}));
    expect((await request()).status).toBe(503);
    vi.stubGlobal("fetch", async () => new Response("",{status:403}));
    expect((await request()).status).toBe(403);
  });
});
