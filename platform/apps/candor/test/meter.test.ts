import { describe, expect, it } from "vitest";
import { drainMeter, MAX_METER_ATTEMPTS, meterBackoffMs, meterStatement, METERS, PRICES, recordTrustPageDays } from "../src/meter.js";
import { testD1 } from "./d1.js";
import { fakeWallet } from "./fake-wallet.js";
import { ORG_A, ORG_B } from "./harness.js";

/**
 * Metering (specs/candor.md "Money"): every charge is recorded once by its
 * key, sent until billing takes it or refuses it, and charged at most once
 * whatever the number of sends; one trust-page day per workspace per UTC
 * day with a published page.
 */

const NOW = Date.parse("2026-12-19T12:00:00Z");
const DAY = 86_400_000;

describe("the meter outbox", () => {
  it("records a key once, sends it once, and a second drain sends nothing more", async () => {
    const { d1, raw } = testD1();
    const wallet = fakeWallet({ [ORG_A]: 1e12 });
    const c = { org: ORG_A, key: `${METERS.review}:rev_1`, meter: METERS.review, quantity: 1 };
    await d1.batch([meterStatement(d1, c, NOW), meterStatement(d1, c, NOW + 1)]);
    expect(raw.prepare("SELECT micros FROM meter_outbox").all()).toEqual([{ micros: PRICES[METERS.review] }]);
    expect(await drainMeter(d1, wallet.port, NOW)).toEqual({ sent: 1, refused: 0, waiting: 0 });
    expect(await drainMeter(d1, wallet.port, NOW)).toEqual({ sent: 0, refused: 0, waiting: 0 });
    expect(wallet.spent(ORG_A)).toBe(PRICES[METERS.review]);
  });

  it("billing taking the same key twice charges once (a lost answer is safe to resend)", async () => {
    const wallet = fakeWallet({ [ORG_A]: 1e12 });
    const q = { org: ORG_A, idempotencyKey: "candor.review:rev_1", meter: METERS.review, micros: PRICES[METERS.review], quantity: 1 } as const;
    expect(await wallet.port.charge(q)).toEqual({ ok: true });
    expect(await wallet.port.charge(q)).toEqual({ ok: true });
    expect(wallet.spent(ORG_A)).toBe(PRICES[METERS.review]);
  });

  it("billing down leaves charges waiting; a refusal is recorded and never retried", async () => {
    const { d1, raw } = testD1();
    const wallet = fakeWallet({ [ORG_A]: 1e12, [ORG_B]: 0 });
    await d1.batch([meterStatement(d1, { org: ORG_A, key: "candor.review:a", meter: METERS.review, quantity: 1 }, NOW), meterStatement(d1, { org: ORG_B, key: "candor.review:b", meter: METERS.review, quantity: 1 }, NOW)]);
    wallet.state.down = true;
    expect(await drainMeter(d1, wallet.port, NOW)).toEqual({ sent: 0, refused: 0, waiting: 2 });
    wallet.state.down = false;
    // Not tried again before its backoff.
    expect(await drainMeter(d1, wallet.port, NOW + 30_000)).toEqual({ sent: 0, refused: 0, waiting: 0 });
    expect(await drainMeter(d1, wallet.port, NOW + 60_000)).toEqual({ sent: 1, refused: 1, waiting: 0 });
    expect(raw.prepare("SELECT org_id, refused_code, attempts FROM meter_outbox WHERE refused_at IS NOT NULL").all()).toEqual([{ org_id: ORG_B, refused_code: "insufficient_funds", attempts: 2 }]);
    expect(await drainMeter(d1, wallet.port, NOW + 120_000)).toEqual({ sent: 0, refused: 0, waiting: 0 });
  });

  it("backs off while billing does not answer, so a day-long outage still leaves the charge to send", async () => {
    const { d1, raw } = testD1();
    const wallet = fakeWallet({ [ORG_A]: 1e12 });
    wallet.state.down = true;
    await d1.batch([meterStatement(d1, { org: ORG_A, key: "candor.review:a", meter: METERS.review, quantity: 1 }, NOW)]);
    // The cron runs every minute for a whole day of billing being down.
    for (let t = NOW; t < NOW + DAY; t += 60_000) await drainMeter(d1, wallet.port, t);
    const row = raw.prepare("SELECT attempts, sent_at FROM meter_outbox").get() as { attempts: number; sent_at: string | null };
    expect(row.sent_at).toBeNull();
    expect(row.attempts).toBeLessThan(MAX_METER_ATTEMPTS);
    expect(meterBackoffMs(1)).toBe(60_000);
    expect(meterBackoffMs(30)).toBe(6 * 3600_000);
    wallet.state.down = false;
    expect(await drainMeter(d1, wallet.port, NOW + 2 * DAY)).toEqual({ sent: 1, refused: 0, waiting: 0 });
    expect(wallet.spent(ORG_A)).toBe(PRICES[METERS.review]);
  });

  it("stops retrying a charge billing never answered after the limit", async () => {
    const { d1, raw } = testD1();
    const wallet = fakeWallet({ [ORG_A]: 1e12 });
    wallet.state.down = true;
    await d1.batch([meterStatement(d1, { org: ORG_A, key: "candor.review:a", meter: METERS.review, quantity: 1 }, NOW)]);
    raw.prepare("UPDATE meter_outbox SET attempts = ?").run(MAX_METER_ATTEMPTS);
    expect(await drainMeter(d1, wallet.port, NOW)).toEqual({ sent: 0, refused: 0, waiting: 0 });
  });
});

describe("trust-page days", () => {
  it("one per workspace with a published page per UTC day, whatever the number of runs", async () => {
    const { d1, raw } = testD1();
    const page = raw.prepare("INSERT INTO trust_pages (org_id, id, current_version, published_version, state, created_at) VALUES (?, ?, 1, ?, ?, ?)");
    page.run(ORG_A, "tpg_a", 1, "published", "2026-12-01T00:00:00Z");
    page.run(ORG_B, "tpg_b", null, "draft", "2026-12-01T00:00:00Z");
    expect(await recordTrustPageDays(d1, NOW)).toBe(1);
    expect(await recordTrustPageDays(d1, NOW + 3_600_000)).toBe(0);
    expect(await recordTrustPageDays(d1, NOW + DAY)).toBe(1);
    expect(raw.prepare("SELECT org_id, idempotency_key, micros FROM meter_outbox ORDER BY idempotency_key").all()).toEqual([
      { org_id: ORG_A, idempotency_key: `${METERS.trustPageDay}:${ORG_A}:2026-12-19`, micros: PRICES[METERS.trustPageDay] },
      { org_id: ORG_A, idempotency_key: `${METERS.trustPageDay}:${ORG_A}:2026-12-20`, micros: PRICES[METERS.trustPageDay] },
    ]);
  });
});
