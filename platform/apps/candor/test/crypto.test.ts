import { describe, expect, it } from "vitest";
import { b64url, generateDek, importKek, openText, randomBytes, rewrapDek, sealText, unwrapDek, wrapDek } from "../src/core/crypto.js";
import { parseKeyring, pendingRewrap, rewrapViewers } from "../src/kek.js";
import { ensureViewer, eraseViewer, exportViewer, type GuestKeys } from "../src/viewers.js";
import { hmacKey } from "../src/core/crypto.js";
import { testD1 } from "./d1.js";

/**
 * ADR 0078 decision 5 as tests: sealing round-trips with the row id as
 * additional data and fails with another; re-wrapping keeps data readable
 * and moves every row off an old key; erasure shreds.
 */
const ORG = "org_acme0001";
const ADA = { type: "member" as const, id: "usr_ada00001" };
const key32 = () => b64url(randomBytes(32));
const NOW = Date.parse("2026-12-19T12:00:00.000Z");

async function keys(kekSpec: string): Promise<GuestKeys> {
  return { hmac: await hmacKey(key32()), ring: await parseKeyring(kekSpec) };
}

describe("the envelope", () => {
  it("re-wrapping keeps sealed data readable and binds the wrapped key to its row", async () => {
    const k1 = await importKek("k1", key32());
    const k2 = await importKek("k2", key32());
    const dek = generateDek();
    const sealed = await sealText(dek, "secret", "vwr_a");
    const w1 = await wrapDek(dek, k1, "vwr_a");
    const w2 = await rewrapDek(w1, k1, k2, "vwr_a");
    expect(w2.kekId).toBe("k2");
    expect(await openText(await unwrapDek(w2, k2, "vwr_a"), sealed, "vwr_a")).toBe("secret");
    await expect(unwrapDek(w2, k1, "vwr_a")).rejects.toThrow();
    await expect(rewrapDek(w1, k1, k2, "vwr_b")).rejects.toThrow();
  });

  it("refuses malformed keys and keyrings", async () => {
    await expect(importKek("k1", b64url(randomBytes(16)))).rejects.toThrow();
    await expect(importKek("bad id!", key32())).rejects.toThrow();
    await expect(parseKeyring("")).rejects.toThrow();
    await expect(parseKeyring(`k1:${key32()},k1:${key32()}`)).rejects.toThrow();
    await expect(parseKeyring("nocolon")).rejects.toThrow();
  });
});

describe("viewer identities", () => {
  it("seal the address, find it only by a keyed hash, and never store it in clear", async () => {
    const { d1, raw } = testD1();
    const k = await keys(`k1:${key32()}`);
    const v = await ensureViewer(d1, k, ORG, " Reviewer@Customer.example ", NOW);
    expect(v.created).toBe(true);
    expect((await ensureViewer(d1, k, ORG, "reviewer@customer.example", NOW)).id).toBe(v.id);
    const dump = JSON.stringify(raw.prepare("SELECT * FROM viewers").all());
    expect(dump).not.toMatch(/customer\.example/i);
    expect(v.pseudonym).toMatch(/^gst_[0-9a-f]{32}$/);
    const ex = await exportViewer(d1, k, ORG, v.id, ADA, NOW);
    expect(ex?.viewer.email).toBe("reviewer@customer.example");
  });

  it("re-wrap moves every row to the new key and the data stays readable; then the old key can go", async () => {
    const { d1 } = testD1();
    const old = `k1:${key32()}`;
    const fresh = `k2:${key32()}`;
    const before = await keys(old);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await ensureViewer(d1, before, ORG, `r${i}@customer.example`, NOW)).id);
    const rotating: GuestKeys = { hmac: before.hmac, ring: await parseKeyring(`${fresh},${old}`) };
    expect(await pendingRewrap(d1, rotating.ring)).toBe(5);
    expect(await rewrapViewers(d1, rotating.ring, 3)).toEqual({ rewrapped: 3, failed: 0 });
    expect(await rewrapViewers(d1, rotating.ring, 3)).toEqual({ rewrapped: 2, failed: 0 });
    expect(await pendingRewrap(d1, rotating.ring)).toBe(0);
    const after: GuestKeys = { hmac: before.hmac, ring: await parseKeyring(fresh) };
    for (const [i, id] of ids.entries()) expect((await exportViewer(d1, after, ORG, id, ADA, NOW))?.viewer.email).toBe(`r${i}@customer.example`);
  });

  it("a row whose key is unknown is counted as failed and left alone", async () => {
    const { d1, raw } = testD1();
    const k = await keys(`k1:${key32()}`);
    await ensureViewer(d1, k, ORG, "a@customer.example", NOW);
    const ring = await parseKeyring(`k3:${key32()}`);
    const before = raw.prepare("SELECT dek_wrapped FROM viewers").get();
    expect(await rewrapViewers(d1, ring)).toEqual({ rewrapped: 0, failed: 1 });
    expect(raw.prepare("SELECT dek_wrapped FROM viewers").get()).toEqual(before);
  });

  it("erasure shreds: the key and the sealed address are gone, and the address no longer finds the row", async () => {
    const { d1, raw } = testD1();
    const k = await keys(`k1:${key32()}`);
    const v = await ensureViewer(d1, k, ORG, "gone@customer.example", NOW);
    expect(await eraseViewer(d1, ORG, v.id, ADA, NOW)).toBe(true);
    const row = raw.prepare("SELECT sealed_identity, dek_wrapped, kek_id, email_hmac, erased_at FROM viewers WHERE id = ?").get(v.id) as Record<string, unknown>;
    expect(row).toMatchObject({ sealed_identity: null, dek_wrapped: null, kek_id: null, email_hmac: `erased:${v.id}` });
    expect(row.erased_at).toBeTruthy();
    expect(await exportViewer(d1, k, ORG, v.id, ADA, NOW)).toBeNull();
    expect(await eraseViewer(d1, ORG, v.id, ADA, NOW)).toBe(false);
    const again = await ensureViewer(d1, k, ORG, "gone@customer.example", NOW);
    expect(again.id).not.toBe(v.id);
  });
});
