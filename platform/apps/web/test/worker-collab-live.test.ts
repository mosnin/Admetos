// The Worker's POST /api/collab/live (PR #10): a signed-in person gets an SSE URL for one channel of their own
// workspace, minted by the real collab service over its in-process handler; everything else gets no URL.
import { CollabServer, collabHandler, memoryStore, type Principal } from "@admetos/collab";
import { memoryProvider } from "@admetos/sdk/realtime";
import { describe, expect, it } from "vitest";
import worker, { type CollabBinding, type Env, SESSION_COOKIE } from "../worker/index";
import { seal, sealKey } from "../worker/seal";
import { memoryStorage, type SessionRecord, Vault } from "../worker/vault";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
const ORIGIN = "https://app.admetos.test";
const record: SessionRecord = { sub: "usr_1", sid: "sid_1", name: "Ada", email: "ada@example.com", org: { id: "org_1", slug: "northwind", name: "Northwind", role: "member", personal: false }, refreshToken: "rt_0", createdAt: 0 };

async function harness(opts: { feed?: string; collab?: boolean } = {}) {
  const realtime = memoryProvider();
  const server = new CollabServer({ store: memoryStore(), realtime, tokens: realtime });
  const calls: { principal: Principal; path: string }[] = [];
  const COLLAB: CollabBinding = {
    async request(principal, method, path, body) {
      calls.push({ principal: principal as Principal, path });
      const res = await collabHandler(server, async () => principal as Principal)(new Request(`https://collab.internal${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }));
      return { status: res.status, body: await res.json().catch(() => null) };
    },
  };
  const vault = new Vault(memoryStorage(), async () => ({ error: "unavailable" as const }));
  await vault.create(record);
  const env = {
    APP_ORIGIN: ORIGIN,
    SESSION_KEY: KEY,
    REALTIME_FEED: opts.feed ?? "ably",
    VAULT: { idFromName: (s: string) => s, get: () => vault },
    ...(opts.collab === false ? {} : { COLLAB }),
  } as unknown as Env;
  const cookie = `${SESSION_COOKIE}=${await seal(await sealKey(KEY), SESSION_COOKIE, { sid: record.sid, sub: record.sub }, 600)}`;
  const live = async (body: unknown, origin: string | null = ORIGIN) => {
    const res = await worker.fetch(new Request(`${ORIGIN}/api/collab/live`, { method: "POST", headers: { cookie, "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) }), env);
    return { status: res.status, body: (await res.json()) as { url?: string | null; error?: string } };
  };
  // Rooms in the workspace, made by an admin there: one everyone may read, one only its admins may.
  const admin: Principal = { orgId: "org_1", id: "usr_admin", kind: "person", name: "Grace", role: "admin" };
  await server.createRoom(admin, { id: "work_open" });
  await server.createRoom(admin, { id: "work_private", permissions: { defaultAccess: "none" } });
  return { live, calls };
}

const channels = (url: string) => new URL(url).searchParams.get("channels")!.split(",");

describe("POST /api/collab/live", () => {
  it("gives a signed-in person a URL scoped to one room's channel, asked for as that person", async () => {
    const { live, calls } = await harness();
    const r = await live({ room: "work_open" });
    expect(r.status).toBe(200);
    expect(new URL(r.body.url!).origin).toBe("https://realtime.ably.io");
    expect(channels(r.body.url!)).toEqual(["org:org_1:collab:work_open"]);
    expect(calls).toEqual([{ principal: expect.objectContaining({ orgId: "org_1", id: "usr_1", kind: "person", role: "member" }), path: "/v1/rooms/work_open/token" }]);
    // The inbox is the person's own channel (their id, hex), and nobody else's.
    const inbox = await live({ inbox: true });
    expect(channels(inbox.body.url!)).toEqual(["org:org_1:collab:inbox:7573725f31"]);
  });

  it("gives no URL for a room the person cannot read, or one that is not there", async () => {
    const { live } = await harness();
    expect(await live({ room: "work_private" })).toEqual({ status: 200, body: { url: null } });
    expect(await live({ room: "work_missing" })).toEqual({ status: 200, body: { url: null } });
    expect((await live({ room: "../rooms" })).status).toBe(400);
    expect((await live({})).status).toBe(400);
  });

  it("gives no URL when live is off, and says collab is pending without its binding", async () => {
    const off = await harness({ feed: "poll" });
    expect(await off.live({ room: "work_open" })).toEqual({ status: 200, body: { url: null } });
    expect(off.calls).toEqual([]);
    const none = await harness({ collab: false });
    expect((await none.live({ room: "work_open" })).status).toBe(501);
  });

  it("refuses a write from another origin, or with none", async () => {
    const { live, calls } = await harness();
    expect(await live({ room: "work_open" }, "https://evil.example")).toEqual({ status: 403, body: { error: "forbidden" } });
    expect((await live({ room: "work_open" }, null)).status).toBe(403);
    expect(calls).toEqual([]);
  });
});
