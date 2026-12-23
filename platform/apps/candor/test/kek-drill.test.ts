import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import { b64url, randomBytes } from "../src/core/crypto.js";
import { hmacKey } from "../src/core/crypto.js";
import { parseKeyring, pendingRewrap } from "../src/kek.js";
import { ensureViewer, eraseViewer, exportViewer, findViewer, type GuestKeys } from "../src/viewers.js";
import { testD1 } from "./d1.js";

/**
 * The KEK rotation drill (ADR 0078 decision 5; plan section 7, "a rotation
 * drill is required before GA"). It runs the procedure in `src/kek.ts` the
 * way an operator would, through the Worker's real scheduled handler and its
 * real environment parsing, not by calling the re-wrap function directly:
 *
 *   1. `CANDOR_KEK = k1`: guests exist, sealed under k1.
 *   2. Put k2 first and keep k1 second. New guests are sealed under k2 at
 *      once; the cron moves old rows a batch per tick.
 *   3. Wait until `pendingRewrap` is 0. Only then drop k1.
 *   4. With `CANDOR_KEK = k2` alone, every guest is still readable, erased
 *      guests stay shredded, and the disclosure log is untouched.
 *
 * It also shows what happens when the operator skips step 3: the rows still
 * under k1 become unreadable, and `pendingRewrap` is the number that says so.
 */
const ORG_A = "org_acme0001";
const ORG_B = "org_globex01";
const ADA = { type: "member" as const, id: "usr_ada00001" };
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const key32 = () => b64url(randomBytes(32));
const BATCH = 200; // rewrapViewers' default batch: one batch per cron tick

type Env = Parameters<typeof worker.scheduled>[1];
const tick = (env: Partial<Env>) => worker.scheduled({} as ScheduledController, env as Env);

describe("the KEK rotation drill", () => {
  it("rotates every guest onto a new key through the cron, and the old key can then be dropped", async () => {
    const { d1, raw } = testD1();
    const K1 = `k1:${key32()}`;
    const K2 = `k2:${key32()}`;
    const HMAC = key32();
    const hmac = await hmacKey(HMAC);
    const ring = async (spec: string): Promise<GuestKeys> => ({ hmac, ring: await parseKeyring(spec) });
    const before = await ring(K1);

    // 1. Guests in two workspaces, all under k1; one erased before the rotation starts.
    const total = BATCH * 2 + 37;
    const guests: { org: string; id: string; email: string }[] = [];
    for (let i = 0; i < total; i++) {
      const org = i % 3 === 0 ? ORG_B : ORG_A;
      const email = `reviewer${i}@customer${i % 7}.example`;
      guests.push({ org, id: (await ensureViewer(d1, before, org, email, NOW)).id, email });
    }
    const erasedBefore = guests.shift()!;
    expect(await eraseViewer(d1, erasedBefore.org, erasedBefore.id, ADA, NOW)).toBe(true);
    const logBefore = raw.prepare("SELECT org_id, seq, hash FROM disclosure_log ORDER BY org_id, seq").all();
    expect(raw.prepare("SELECT DISTINCT kek_id FROM viewers WHERE kek_id IS NOT NULL").all()).toEqual([{ kek_id: "k1" }]);

    // 2. Start the rotation: k2 first, k1 kept.
    const rotatingEnv = { DB: d1, CANDOR_KEK: `${K2},${K1}`, CANDOR_HMAC_KEY: HMAC };
    const rotating = await ring(`${K2},${K1}`);
    expect(await pendingRewrap(d1, rotating.ring)).toBe(guests.length);

    // A guest who arrives during the rotation is sealed under the new key at once.
    const late = { org: ORG_A, email: "late@customer.example", id: (await ensureViewer(d1, rotating, ORG_A, "late@customer.example", NOW)).id };
    expect(raw.prepare("SELECT kek_id FROM viewers WHERE id = ?").get(late.id)).toEqual({ kek_id: "k2" });

    // The cron moves one batch per tick; between ticks every guest is readable with the rotating ring.
    const pending: number[] = [];
    for (let t = 0; t < 10 && (await pendingRewrap(d1, rotating.ring)) > 0; t++) {
      await tick(rotatingEnv);
      pending.push(await pendingRewrap(d1, rotating.ring));
      const sample = guests[(t * 97) % guests.length]!;
      expect((await exportViewer(d1, rotating, sample.org, sample.id, ADA, NOW))?.viewer.email).toBe(sample.email);
    }
    expect(pending).toEqual([guests.length - BATCH, guests.length - 2 * BATCH, 0]);

    // A guest erased mid-rotation stays shredded: the re-wrap never brings its key back.
    const erasedDuring = guests.pop()!;
    expect(await eraseViewer(d1, erasedDuring.org, erasedDuring.id, ADA, NOW)).toBe(true);
    await tick(rotatingEnv);
    expect(raw.prepare("SELECT dek_wrapped, kek_id FROM viewers WHERE id IN (?, ?)").all(erasedBefore.id, erasedDuring.id)).toEqual([
      { dek_wrapped: null, kek_id: null },
      { dek_wrapped: null, kek_id: null },
    ]);

    // 3. pendingRewrap is 0: nothing is left under k1.
    expect(raw.prepare("SELECT DISTINCT kek_id FROM viewers WHERE kek_id IS NOT NULL").all()).toEqual([{ kek_id: "k2" }]);

    // 4. Drop k1. Everyone is readable with k2 alone, found by the same keyed hash, and the cron has nothing to do.
    const after = await ring(K2);
    expect(await pendingRewrap(d1, after.ring)).toBe(0);
    for (const g of [...guests, late]) {
      expect((await exportViewer(d1, after, g.org, g.id, ADA, NOW))?.viewer.email).toBe(g.email);
      expect((await findViewer(d1, after, g.org, g.email))?.id).toBe(g.id);
    }
    for (const g of [erasedBefore, erasedDuring]) expect(await exportViewer(d1, after, g.org, g.id, ADA, NOW)).toBeNull();
    const snapshot = raw.prepare("SELECT id, dek_wrapped FROM viewers ORDER BY id").all();
    await tick({ DB: d1, CANDOR_KEK: K2, CANDOR_HMAC_KEY: HMAC });
    expect(raw.prepare("SELECT id, dek_wrapped FROM viewers ORDER BY id").all()).toEqual(snapshot);

    // The rotation rewrote nothing in the disclosure log: every entry from before it is exactly as it was
    // (the exports above added entries of their own, after these).
    const logAfter = raw.prepare("SELECT org_id, seq, hash FROM disclosure_log ORDER BY org_id, seq").all();
    expect(logBefore.length).toBeGreaterThan(0);
    expect(logAfter).toEqual(expect.arrayContaining(logBefore));
  });

  it("dropping the old key before pendingRewrap reaches 0 leaves those guests unreadable, and the count says so", async () => {
    const { d1, raw } = testD1();
    const K1 = `k1:${key32()}`;
    const K2 = `k2:${key32()}`;
    const HMAC = key32();
    const hmac = await hmacKey(HMAC);
    const before: GuestKeys = { hmac, ring: await parseKeyring(K1) };
    const ids: string[] = [];
    for (let i = 0; i < BATCH + 5; i++) ids.push((await ensureViewer(d1, before, ORG_A, `r${i}@customer.example`, NOW)).id);

    await tick({ DB: d1, CANDOR_KEK: `${K2},${K1}`, CANDOR_HMAC_KEY: HMAC });
    const tooEarly: GuestKeys = { hmac, ring: await parseKeyring(K2) };
    expect(await pendingRewrap(d1, tooEarly.ring)).toBe(5);

    // The operator dropped k1 too soon: the cron cannot move the rest, leaves them as they are and counts them failed.
    const stuck = raw.prepare("SELECT id, dek_wrapped FROM viewers WHERE kek_id = 'k1' ORDER BY id").all() as { id: string }[];
    expect(stuck).toHaveLength(5);
    await tick({ DB: d1, CANDOR_KEK: K2, CANDOR_HMAC_KEY: HMAC });
    expect(raw.prepare("SELECT id, dek_wrapped FROM viewers WHERE kek_id = 'k1' ORDER BY id").all()).toEqual(stuck);
    await expect(exportViewer(d1, tooEarly, ORG_A, stuck[0]!.id, ADA, NOW)).rejects.toThrow();

    // Recovery: put k1 back second, let the cron finish, then drop it.
    await tick({ DB: d1, CANDOR_KEK: `${K2},${K1}`, CANDOR_HMAC_KEY: HMAC });
    expect(await pendingRewrap(d1, tooEarly.ring)).toBe(0);
    for (const [i, id] of ids.entries()) expect((await exportViewer(d1, tooEarly, ORG_A, id, ADA, NOW))?.viewer.email).toBe(`r${i}@customer.example`);
  });

  it("a malformed keyring in the environment moves nothing", async () => {
    const { d1, raw } = testD1();
    const K1 = `k1:${key32()}`;
    const HMAC = key32();
    const before: GuestKeys = { hmac: await hmacKey(HMAC), ring: await parseKeyring(K1) };
    await ensureViewer(d1, before, ORG_A, "a@customer.example", NOW);
    const snapshot = raw.prepare("SELECT dek_wrapped, kek_id FROM viewers").all();
    await tick({ DB: d1, CANDOR_KEK: `k2:short,${K1}`, CANDOR_HMAC_KEY: HMAC });
    await tick({ DB: d1, CANDOR_KEK: `${K1},${K1}`, CANDOR_HMAC_KEY: HMAC });
    expect(raw.prepare("SELECT dek_wrapped, kek_id FROM viewers").all()).toEqual(snapshot);
  });
});
