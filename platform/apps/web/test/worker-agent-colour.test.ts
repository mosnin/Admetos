// The Worker's POST /api/agents/:id/color: an agent's colour saved in Accounts as the person, by palette name.
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env, SESSION_COOKIE } from "../worker/index";
import { seal, sealKey } from "../worker/seal";
import { memoryStorage, type SessionRecord, Vault } from "../worker/vault";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const ORIGIN = "https://app.admetos.test";
const ISSUER = "https://accounts.admetos.test";
const record: SessionRecord = { sub: "usr_1", sid: "sid_1", name: "Ada", email: "ada@example.com", org: { id: "org_1", slug: "northwind", name: "Northwind", role: "admin", personal: false }, refreshToken: "rt_0", createdAt: 0 };

afterEach(() => vi.unstubAllGlobals());

describe("POST /api/agents/:id/color", () => {
  it("the Worker asks Accounts as the person, by palette name, and answers with the index", async () => {
    const vault = new Vault(memoryStorage(), async () => ({ accessToken: "at_accounts", expiresIn: 300, refreshToken: null }));
    await vault.create(record);
    const env = { APP_ORIGIN: ORIGIN, SESSION_KEY: KEY, ISSUER, VAULT: { idFromName: (s: string) => s, get: () => vault } } as unknown as Env;
    const cookie = `${SESSION_COOKIE}=${await seal(await sealKey(KEY), SESSION_COOKIE, { sid: record.sid, sub: record.sub }, 600)}`;
    const upstream: { url: string; method: string; auth: string | null; body: unknown }[] = [];
    let answer = (body: { color: string | null }) => new Response(JSON.stringify({ agentId: "agt_01scout", color: body.color, version: 2 }), { status: 200 });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const body = JSON.parse(init.body as string) as { color: string | null };
      upstream.push({ url, method: init.method ?? "GET", auth: new Headers(init.headers).get("authorization"), body });
      return answer(body);
    });
    const post = async (body: unknown, origin = ORIGIN) => {
      const res = await worker.fetch(new Request(`${ORIGIN}/api/agents/agt_01scout/color`, { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify(body) }), env);
      return { status: res.status, body: await res.json() };
    };
    expect(await post({ orb: 8 })).toEqual({ status: 200, body: { orb: 8 } });
    expect(upstream).toEqual([{ url: `${ISSUER}/v1/orgs/org_1/agents/agt_01scout/color`, method: "PUT", auth: "Bearer at_accounts", body: { color: "moss" } }]);
    expect(await post({ orb: null })).toEqual({ status: 200, body: { orb: null } });
    expect((await post({ orb: 12 })).status).toBe(400);
    expect((await post({ orb: "moss" })).status).toBe(400);
    expect((await post({ orb: 1 }, "https://evil.example")).status).toBe(403);
    answer = () => new Response(JSON.stringify({ error: "forbidden", error_description: "only owners and admins" }), { status: 403 });
    expect(await post({ orb: 1 })).toEqual({ status: 403, body: { error: "forbidden" } });
    expect(upstream).toHaveLength(3);
  });
});
