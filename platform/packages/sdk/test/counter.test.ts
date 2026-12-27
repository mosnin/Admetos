import { describe, expect, it } from "vitest";
import { TokenBuckets, memoryLimiter, validLimits, type Limit } from "../src/ratelimit.js";

const base = Date.UTC(2026, 11, 27);
const limit = (key: string, max = 1, windowSeconds = 60): Limit => ({ key, max, windowSeconds });
const wait = (key: string, retryAfterSeconds: number) => ({ ok: false, key, retryAfterSeconds });

describe("admission with occupied counters", () => {
  it("charges all distinct keys or none even when the request itself needs two places", () => {
    const counters = new TokenBuckets(3);
    const job = [limit("app", 2), limit("org", 4)];
    expect(counters.take([limit("early", 1, 2), limit("late", 1, 4)], base).ok).toBe(true);
    expect(counters.take(job, base)).toEqual(wait("app", 2));
    expect(counters.size).toBe(2);
    expect(counters.take(job, base + 2_000).ok).toBe(true);
    expect(counters.size).toBe(3);
    expect(counters.take([limit("late", 1, 4)], base + 2_000)).toEqual(wait("late", 2));
    expect(counters.take(job, base + 2_000).ok).toBe(true);
    expect(counters.take(job, base + 2_000)).toEqual(wait("app", 30));
  });

  it("keeps every active counter while admitting traffic within a full table", () => {
    const c = new TokenBuckets(3);
    const ks = ["a", "b", "c"].map((key) => limit(key, 2));
    c.take(ks, base);
    for (const row of [[ks[0]!, ks[1]!], [ks[2]!]]) expect(c.take(row, base).ok).toBe(true);
    for (const l of ks) expect(c.take([l], base)).toEqual(wait(l.key, 30));
    c.sweep(base + 59_999);
    expect(c.size).toBe(3);
    c.sweep(base + 60_000);
    expect(c.size).toBe(0);
  });

  it("waits for the second reusable place and excludes all requested places", () => {
    const c = new TokenBuckets(4);
    const known = limit("known", 1, 1);
    c.take([known, limit("second", 1, 2), limit("third", 1, 3), limit("last", 1, 4)], base);
    const job = [known, limit("first-new"), limit("second-new")];
    expect(c.take(job, base)).toEqual(wait("first-new", 3));
    // The previously known key has refilled. It is now the first cold
    // input, whether or not explicit cleanup has removed its old row.
    expect(c.take(job, base + 2_999)).toEqual(wait("known", 1));
    c.sweep(base + 2_999);
    expect(c.take(job, base + 2_999)).toEqual(wait("known", 1));
    expect(c.take(job, base + 3_000).ok).toBe(true);
    expect(c.take([limit("last", 1, 4)], base + 3_000)).toEqual(wait("last", 1));
    expect(c.size).toBe(4);
  });

  it("an existing bucket can outwait unrelated storage pressure", () => {
    const c = new TokenBuckets(2);
    const old = limit("held", 1, 17);
    c.take([limit("old", 1, 9), old], base);
    expect(c.take([limit("new"), old], base)).toEqual(wait("held", 17));
    expect(c.take([limit("new"), old], base + 17_000)).toEqual({ ok: true });
    expect(c.size).toBe(2);
  });

  it("distinguishes repeated names from conflicting rules", () => {
    const c = new TokenBuckets(1);
    const l = limit("a", 2);
    expect(validLimits([l, { ...l }])).toBe(true);
    expect(validLimits([l, limit("a", 3)])).toBe(false);
    expect(() => c.take([l, limit("a", 3)], base)).toThrow();
    expect(c.take([l, { ...l }], base)).toEqual({ ok: true });
    expect(c.take([l, l], base)).toEqual({ ok: true });
    expect(c.take([l], base)).toEqual(wait("a", 30));
  });

  it("rejects a request that can never fit and invalid options before spending", async () => {
    const c = new TokenBuckets(1);
    for (const bad of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
      expect(() => new TokenBuckets(bad)).toThrow();
    for (const at of [Infinity, NaN, Number.MAX_SAFE_INTEGER]) expect(() => c.take([limit("a")], at)).toThrow();
    expect(() => c.take([limit("a"), limit("b")], base)).toThrow();
    expect(c.size).toBe(0);
    expect(() => c.take([], base)).toThrow();
    const local = memoryLimiter({ now: () => base, maxKeys: 1 });
    await expect(local.take("a", [limit("a"), limit("b")])).rejects.toThrow();
    await expect(local.take("a", [limit("a")])).resolves.toEqual({ ok: true });
    await expect(local.take("a", [limit("b")])).resolves.toEqual(wait("b", 60));
  });

  it("finds all eight unrelated places at a saturated batch boundary", () => {
    const c = new TokenBuckets(8);
    const old = Array.from({ length: 8 }, (_, i) => limit("prior" + i, 1, ((i * 5) % 8) + 1));
    const job = Array.from({ length: 8 }, (_, i) => limit("new" + i));
    c.take(old, base);
    expect(c.take(job, base)).toEqual(wait("new0", 8));
    expect(c.take(job, base + 7_999)).toEqual(wait("new0", 1));
    expect(c.take(job, base + 8_000)).toEqual({ ok: true });
    expect(c.size).toBe(8);
    expect(c.take(old, base + 8_000)).toEqual(wait("prior0", 60));
  });
});

describe("integer millisecond decisions", () => {
  it("admits the exact initial burst and the first refill independent of epoch", () => {
    for (const origin of [0, base, base + 8123]) {
      for (const max of [1, 3, 7, 17, 117, 600, 997, 10_001, 50_000]) {
        const b = new TokenBuckets();
        const l = [limit("a", max)];
        let count = 0;
        while (count <= max && b.take(l, origin).ok) count++;
        expect(count).toBe(max);
        const start = Math.ceil(60_000 / max);
        expect(b.take(l, origin + start - 1)).toEqual(wait("a", 1));
        expect(b.take(l, origin + start).ok).toBe(true);
        b.sweep(origin + 60_000 + start);
        expect(b.size).toBe(0);
      }
    }
  });
  it("compares fractional waits before rounding to a common Retry-After", () => {
    const b = new TokenBuckets();
    const a = limit("a", 17),
      z = limit("z", 16);
    for (const l of [a, z]) for (let n = 0; n < l.max; n++) b.take([l], base);
    expect(b.take([a, z], base)).toEqual(wait("z", 4));
    expect(b.take([z, a], base)).toEqual(wait("z", 4));
  });
  it("retains time already owed when the next rule uses a different maximum", () => {
    const b = new TokenBuckets();
    b.take([limit("a", 3, 1)], base);
    expect(b.take([limit("a", 1, 1)], base + 333)).toEqual(wait("a", 1));
    expect(b.take([limit("a", 1, 1)], base + 334)).toEqual({ ok: true });
    expect(b.take([limit("a", 1, 1)], base + 333)).toEqual(wait("a", 2));
  });
});
