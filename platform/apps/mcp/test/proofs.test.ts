import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { base64url, calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from "jose";
import { verifyPresentation, durableProofs, McpProofStore, PROOF_TTL_MS, ProofStoreUnavailable, type ProofStore } from "../src/proofs.js";

const now = Date.UTC(2026, 11, 25, 9);
const key = (id: number) => (id % 2 ? "X" : "Y") + String(id).padStart(42, "0");
const reserve = (store: ProofStore, id = 1) => store.reserve({
  key: key(id), now: new Date(now), expiresAt: new Date(now + 50_000),
});

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  let alarm: number | null = null;
  const sql = { exec(query: string, ...values: (string | number)[]) {
    const rows = sqlite.prepare(query).all(...values);
    return { toArray: () => rows };
  } };
  const storage = {
    sql,
    async getAlarm() { return alarm; },
    async setAlarm(at: number) { alarm = at; },
  };
  const shards: string[] = [];
  let object = new McpProofStore({ storage });
  const store = durableProofs({
    idFromName: name => { shards.push(name); return name; },
    get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }),
  });
  return {
    store, shards, storage,
    count: () => sqlite.prepare("select count(*) n from proof").all()[0]?.n,
    restart() { object = new McpProofStore({ storage }); },
    async fire() { alarm = null; await object.alarm(); },
  };
}
afterEach(() => { vi.useRealTimers(); });

describe("sender proof storage", () => {
  it("enforces an inclusive 60 second lifetime and 5 second future allowance before storage", async () => {
    vi.useFakeTimers({ now });
    const { publicKey, privateKey } = await generateKeyPair("ES256");
    const jwk = await exportJWK(publicKey);
    const claims = { cnf: { jkt: await calculateJwkThumbprint(jwk) } };
    const url = "https://mcp.example/acme";
    const token = "local-test-token";
    const ath = base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
    const reserve = vi.fn(() => true);
    for (const delta of [-61, -60, 0, 5, 6]) {
      const proof = await new SignJWT({ htm: "POST", htu: url, ath })
        .setProtectedHeader({ typ: "dpop+jwt", alg: "ES256", jwk }).setJti(crypto.randomUUID())
        .setIssuedAt(now / 1000 + delta).sign(privateKey);
      const result = verifyPresentation(claims, token, { proof, url, method: "POST", store: { reserve } });
      if (delta < -60 || delta > 5) await expect(result).rejects.toThrow();
      else await expect(result).resolves.toBeUndefined();
    }
    expect(reserve).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(reserve.mock.calls)).not.toContain(token);
    expect(JSON.stringify(reserve.mock.calls)).not.toContain(claims.cnf.jkt);
    expect(JSON.stringify(reserve.mock.calls)).not.toContain("mcp.example");
  });

  it("reserves once across concurrency and eviction, then releases at the exclusive end", async () => {
    vi.useFakeTimers({ now });
    const f = fixture();
    const accepted = await Promise.all(Array.from({ length: 32 }, () => reserve(f.store)));
    expect(accepted.filter(Boolean)).toHaveLength(1);
    expect(f.count()).toBe(1);
    expect(new Set(f.shards)).toEqual(new Set(["mcp-proof-v1:X"]));
    f.restart();
    expect(await reserve(f.store)).toBe(false);
    expect(await reserve(f.store, 2)).toBe(true);
    expect(f.shards.at(-1)).toBe("mcp-proof-v1:Y");
    vi.setSystemTime(now + PROOF_TTL_MS - 1);
    expect(await reserve(f.store)).toBe(false);
    vi.setSystemTime(now + PROOF_TTL_MS);
    expect(await reserve(f.store)).toBe(true);
    await f.fire();
    expect(f.count()).toBe(1);
    expect(await reserve(f.store)).toBe(false);
  });

  it("bounds each sweep, reschedules a backlog and preserves future rows", async () => {
    vi.useFakeTimers({ now });
    const f = fixture();
    for (let i = 1; i <= 515; i++) expect(await reserve(f.store, i)).toBe(true);
    vi.setSystemTime(now + PROOF_TTL_MS);
    expect(await reserve(f.store, 516)).toBe(true);
    await f.fire();
    expect(f.count()).toBe(4);
    expect(await f.storage.getAlarm()).toBe(now + PROOF_TTL_MS + 1000);
    await f.fire();
    expect(f.count()).toBe(1);
    const next = await f.storage.getAlarm();
    expect(next).toBeGreaterThan(now + 2 * PROOF_TTL_MS);
    vi.setSystemTime(next!);
    await f.fire();
    expect(f.count()).toBe(0);
    expect(await f.storage.getAlarm()).toBeNull();
  });

  it("cannot turn a broken reply or a deadline into admission", async () => {
    const unavailable = (fetch: () => Promise<Response>) => durableProofs({ idFromName: name => name, get: () => ({ fetch }) }, 10);
    await expect(reserve(unavailable(async () => new Response(null, { status: 200 })))).rejects.toBeInstanceOf(ProofStoreUnavailable);
    await expect(reserve(unavailable(() => new Promise(() => {})))).rejects.toBeInstanceOf(ProofStoreUnavailable);
    const read = vi.fn();
    const store = durableProofs({ idFromName: read, get: () => { throw new Error(); } });
    await expect(store.reserve({ key: "unsafe", now: new Date(), expiresAt: new Date() })).rejects.toBeInstanceOf(ProofStoreUnavailable);
    expect(read).not.toHaveBeenCalled();
  });
});
