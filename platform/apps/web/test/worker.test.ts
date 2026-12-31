import { AppManifest, manifestProblems, WEB_APP } from "@admetos/contracts";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { readFileSync } from "node:fs";
import { JWKS_CACHE_MAX_AGE_MS } from "@admetos/sdk/auth";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyIdToken, verifyLogoutToken } from "../worker/oidc";
import { open, seal, sealKey } from "../worker/seal";
import { collabPrincipalOf, looksPersonal, toWallet, toWorkPage, viewerOf } from "../worker/shapes";
import { memoryStorage, type Refresher, type SessionRecord, Vault } from "../worker/vault";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const record: SessionRecord = { sub: "usr_1", sid: "sid_1", name: "Ada", email: "ada@example.com", org: { id: "org_1", slug: "northwind", name: "Northwind", role: "admin", personal: false }, refreshToken: "rt_0", createdAt: 0 };

describe("sealed cookies", () => {
  it("opens only under the same name, before expiry, untampered", async () => {
    const key = await sealKey(KEY);
    const v = await seal(key, "__Host-admetos", { sid: "s" }, 60, 1_000);
    expect(await open(key, "__Host-admetos", v, 2_000)).toEqual({ sid: "s" });
    expect(await open(key, "__Host-admetos-flow", v, 2_000)).toBeNull();
    expect(await open(key, "__Host-admetos", v, 62_000)).toBeNull();
    expect(await open(key, "__Host-admetos", `${v.slice(0, -2)}AA`, 2_000)).toBeNull();
    await expect(sealKey(btoa("short"))).rejects.toThrow("32 bytes");
  });
});

describe("session vault", () => {
  const refresher = () => {
    let n = 0;
    const calls: string[] = [];
    const fn: Refresher = async (rt, resource) => {
      calls.push(`${rt}>${resource}`);
      await new Promise((r) => setTimeout(r, 5));
      n++;
      return { accessToken: `at_${n}`, expiresIn: 300, refreshToken: `rt_${n}` };
    };
    return { fn, calls };
  };

  it("runs one refresh at a time, always with the newest refresh token, and caches each audience", async () => {
    const { fn, calls } = refresher();
    const v = new Vault(memoryStorage(), fn, () => 0);
    await v.create(record);
    const [a, b, c] = await Promise.all([v.token("urn:admetos:events"), v.token("urn:admetos:events"), v.token("urn:admetos:billing")]);
    expect(a).toEqual(b);
    expect(c?.token).toBe("at_2");
    expect(calls).toEqual(["rt_0>urn:admetos:events", "rt_1>urn:admetos:billing"]);
    await v.token("urn:admetos:events");
    expect(calls).toHaveLength(2);
    expect((await v.session())?.refreshToken).toBe("rt_2");
  });

  it("ends the session when the issuer refuses the refresh token, and keeps it through an outage", async () => {
    const down = new Vault(memoryStorage(), async () => ({ error: "unavailable" }));
    await down.create(record);
    await expect(down.token("urn:admetos:events")).rejects.toThrow();
    expect(await down.session()).toBeDefined();
    const dead = new Vault(memoryStorage(), async () => ({ error: "invalid_grant" }));
    await dead.create(record);
    expect(await dead.token("urn:admetos:events")).toBeNull();
    expect(await dead.session()).toBeUndefined();
  });

  it("keeps a delayed refresh in the old workspace and rejects a stale tab", async () => {
    const { fn } = refresher();
    const v = new Vault(memoryStorage(), fn);
    await v.create({ ...record, context: "first" });
    const prior = v.token("events", "first");
    const switchOrg = v.create({ ...record, context: "second", refreshToken: "other" });
    expect((await prior)?.token).toBe("at_1");
    await switchOrg;
    expect(await v.token("events", "first")).toBeNull();
    expect((await v.token("events", "second"))?.token).toBe("at_2");
    expect((await v.session())?.context).toBe("second");
    const pending = v.token("accounts", "second");
    const logout = v.end();
    await pending;
    await logout;
    expect(await v.session()).toBeUndefined();
    expect(await v.token("accounts", "second")).toBeNull();
  });

  it("logout empties the vault and hands back the refresh token to revoke", async () => {
    const storage = memoryStorage();
    const v = new Vault(storage, refresher().fn);
    await v.create(record);
    await v.token("urn:admetos:events");
    expect(await v.end()).toBe("rt_1");
    expect(storage.size()).toBe(0);
    expect(await v.token("urn:admetos:events")).toBeNull();
  });
});

describe("tokens from Accounts", async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" };
  const issuer = "https://issuer.example";
  const fetcher = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith("/.well-known/openid-configuration")) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
    if (u.endsWith("/jwks")) return Response.json({ keys: [jwk] });
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  vi.stubGlobal("fetch", fetcher);
  const c = { issuer, clientId: "admetos", clientSecret: "s", fetch: fetcher };
  const sign = (claims: Record<string, unknown>, typ = "JWT") => new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid: "k1", typ }).setIssuer(issuer).setAudience("admetos").setIssuedAt().setExpirationTime("5m").sign(privateKey);

  it("accepts an ID token only with the flow's nonce and a sid", async () => {
    expect((await verifyIdToken(c, await sign({ sub: "u", sid: "s", nonce: "n" }), "n")).sid).toBe("s");
    await expect(verifyIdToken(c, await sign({ sub: "u", sid: "s", nonce: "x" }), "n")).rejects.toThrow("nonce");
    await expect(verifyIdToken(c, await sign({ sub: "u", nonce: "n" }), "n")).rejects.toThrow("sid");
  });

  it("accepts a logout token only with its typ, event and sid, and no nonce", async () => {
    const events = { "http://schemas.openid.net/event/backchannel-logout": {} };
    expect(await verifyLogoutToken(c, await sign({ sid: "s", events }, "logout+jwt"))).toEqual({ sid: "s" });
    await expect(verifyLogoutToken(c, await sign({ sid: "s", events }))).rejects.toThrow();
    await expect(verifyLogoutToken(c, await sign({ sid: "s" }, "logout+jwt"))).rejects.toThrow();
    await expect(verifyLogoutToken(c, await sign({ sid: "s", events, nonce: "n" }, "logout+jwt"))).rejects.toThrow();
  });
});

describe("Accounts' signing keys", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("stops accepting a key two minutes after Accounts stops publishing it (ADR 0028)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { publicKey, privateKey } = await generateKeyPair("ES256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "rotated", alg: "ES256" };
    const issuer = "https://rotating.example";
    let published = [jwk];
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/.well-known/openid-configuration")) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
      if (u.endsWith("/jwks")) return Response.json({ keys: published });
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetcher);
    const c = { issuer, clientId: "admetos", clientSecret: "s", fetch: fetcher };
    const sign = () => new SignJWT({ sub: "u", sid: "s", nonce: "n" }).setProtectedHeader({ alg: "ES256", kid: "rotated" }).setIssuer(issuer).setAudience("admetos").setIssuedAt().setExpirationTime("5m").sign(privateKey);

    expect((await verifyIdToken(c, await sign(), "n")).sid).toBe("s");
    published = [];
    vi.setSystemTime(Date.now() + JWKS_CACHE_MAX_AGE_MS + 1_000);
    await expect(verifyIdToken(c, await sign(), "n")).rejects.toThrow();
  });
});

describe("platform records to app shapes", () => {
  it("reads the session's claims; personal chrome follows the unchosen slug", () => {
    expect(viewerOf(record).workspace).toMatchObject({ slug: "northwind", personal: false, role: "admin" });
    expect(looksPersonal("p-8k2m4q7xw1za")).toBe(true);
    expect(looksPersonal("p-northwind")).toBe(false);
  });

  it("turns activity into work, never claiming to know who acted", () => {
    const activity = [
      { id: "evt_00000001", type: "com.admetos.operate.task.completed", source: "urn:admetos:app:operate", subject: "urn:admetos:operate:task:t1", time: "2026-12-08T14:00:00Z", actortype: "agent", traceId: null },
      { id: "evt_00000002", type: "com.admetos.podium.call.ended", source: "urn:admetos:app:podium", subject: null, time: "2026-12-08T13:00:00Z", actortype: "user", traceId: null },
    ];
    const all = toWorkPage({ activity }, "everything");
    expect(all.items.map((w) => [w.app, w.type, w.actor])).toEqual([
      ["operate", "task.completed", { kind: "agent", name: null }],
      ["podium", "call.ended", { kind: "user", name: null }],
    ]);
    expect(toWorkPage({ activity }, "agents").items).toHaveLength(1);
    expect(toWorkPage({ activity }, "mine").items).toHaveLength(0);
  });

  it("reads budgets in credits as micro-dollars and leaves unlimited budgets out", () => {
    const w = toWallet(
      { wallet: { balanceMicros: 5_000_000, availableMicros: 5_000_000 }, budgets: [{ id: "b1", subject: { kind: "org" }, window: "month", limitCredits: 10_000, usedMicros: 2_000_000 }, { id: "b2", subject: { kind: "org" }, window: "day", limitCredits: null, usedMicros: 0 }] },
      { entries: [{ id: "l1", kind: "usage", amountMicros: -1_500, agentId: "agt_1", app: "operate", description: null, at: "2026-12-08T10:00:00Z" }] },
    );
    expect(w.budgets).toEqual([{ id: "b1", scope: "Whole workspace", limitMicros: 10_000_000, usedMicros: 2_000_000, period: "month" }]);
    expect(w.byAgent).toEqual([{ agent: { id: "agt_1", name: "agt_1" }, spendMicros: 1_500 }]);
    expect(w.ledger[0]).toMatchObject({ kind: "charge", memo: "Used in operate" });
  });
});

describe("manifest", () => {
  it("is a valid app manifest that asks only for what the app reads", () => {
    const m = AppManifest.parse(JSON.parse(readFileSync(new URL("../admetos-app.json", import.meta.url), "utf8")));
    expect(m.id).toBe(WEB_APP);
    expect(manifestProblems(m)).toEqual([]);
    expect(m.auth.scopes).not.toContain("org:admin");
  });
});

describe("Drive listing", async () => {
  const { driveCallerOf, driveKind, toDriveItems } = await import("../worker/shapes");
  it("calls collab as the person in the session's workspace, with a role collab knows", () => {
    expect(collabPrincipalOf(record)).toEqual({ orgId: "org_1", id: "usr_1", kind: "person", role: "admin", name: "Ada" });
    expect(collabPrincipalOf({ ...record, org: { ...record.org!, role: "guest" } })?.role).toBe("member");
    expect(collabPrincipalOf({ ...record, org: null })).toBeNull();
  });

  it("calls Drive as the person, in the session's workspace, and maps its records without guessing names", () => {
    expect(driveCallerOf(record)).toEqual({ orgId: "org_1", userId: "usr_1", role: "admin", personal: false });
    expect(driveCallerOf({ ...record, org: null })).toBeNull();
    expect([driveKind("image/png"), driveKind("text/csv"), driveKind("text/markdown"), driveKind("application/javascript"), driveKind("application/zip")]).toEqual(["image", "data", "document", "code", "other"]);
    const base = { orgId: "org_1", space: { kind: "workspace" as const }, trashedAt: null, createdAt: "2026-12-01T00:00:00.000Z" };
    const file = (id: string, by: { type: "user" | "agent" | "app"; id: string }, extra: object = {}) => ({
      ...base,
      id,
      urn: `urn:admetos:drive:file:${id}`,
      folderId: null,
      name: `${id}.md`,
      mediaType: "text/markdown",
      bytes: 10,
      sha256: "0".repeat(64),
      version: 1,
      versionId: "ver_aaaaaaaaaaaaaaaa",
      scan: "clean" as const,
      createdBy: by,
      updatedAt: "2026-12-02T00:00:00.000Z",
      excerpt: null,
      ...extra,
    });
    const items = toDriveItems(
      {
        folder: null,
        folders: [{ ...base, id: "fld_aaaaaaaaaaaaaaaa", urn: "urn:admetos:drive:folder:fld_aaaaaaaaaaaaaaaa", parentId: null, name: "Reports" }],
        files: [file("fil_aaaaaaaaaaaaaaaa", { type: "user", id: "usr_1" }), file("fil_bbbbbbbbbbbbbbbb", { type: "agent", id: "agt_1" }), file("fil_cccccccccccccccc", { type: "user", id: "usr_1" }, { scan: "blocked" })],
      },
      { id: "usr_1", name: "Ada" },
    );
    expect(items.map((i) => [i.kind, i.by.name])).toEqual([
      ["folder", null],
      ["document", "Ada"],
      ["document", null],
    ]);
  });
});
