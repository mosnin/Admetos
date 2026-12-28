import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { durableObjectLimiter, RateLimitCounter as Legacy, type Limit } from "@admetos/sdk/ratelimit";
import { planCharge, RateLimitCounter, type Arrival } from "../src/rate-counter.js";

const start = Date.UTC(2026, 11, 25, 12);
const limit = (key: string, max: number, windowSeconds = 60) => ({ key, max, windowSeconds });
const principal = limit("mcp:call:org:acme:principal:private-subject", 7);
const org = limit("mcp:call:org:acme", 11);
const path = "https://ratelimit.invalid/take-units";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const db of dbs.splice(0)) db.close();
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  dbs.push(db);
  let now = start, alarm: number | null = null;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const storage = {
    sql: { exec(query: string, ...values: (string | number)[]) {
      const rows = db.prepare(query).all(...values);
      return { toArray: () => rows };
    } },
    transactionSync<T>(f: () => T): T {
      db.exec("begin immediate");
      try { const value = f(); db.exec("commit"); return value; }
      catch (e) { db.exec("rollback"); throw e; }
    },
    async getAlarm() { return alarm; },
    async setAlarm(at: number) { alarm = at; },
  };
  let object = new RateLimitCounter({ storage });
  const ns = { idFromName: (scope: string) => scope, get: () => ({
    fetch: (url: string, init?: RequestInit) => object.fetch(new Request(url, init)),
  }) };
  const legacy = durableObjectLimiter(ns);
  const limiter = durableObjectLimiter(ns, { weighted: true });
  return {
    db, storage, legacy, limiter,
    take: (units = 1, limits = [principal, org]) => limiter.takeUnits!("org", limits, units),
    fetch: (value: unknown, address = path) => object.fetch(new Request(address, { method: "POST", body: JSON.stringify(value) })),
    rows: () => db.prepare("select * from quota order by digest").all(),
    scheduled: () => alarm, run: () => { alarm = null; return object.alarm(); },
    restart: () => { object = new RateLimitCounter({ storage }); },
    advance: (ms: number) => { now += ms; },
  };
}

describe("persistent quota", () => {
  it("retains debt through eviction and rolling clients, refusing without spending either balance", async () => {
    const f = fixture();
    expect(await f.take(3)).toEqual({ ok: true });
    expect(await f.legacy.take("org", [principal, org])).toEqual({ ok: true });
    f.restart();
    expect(await f.take(3)).toEqual({ ok: true });
    const before = f.rows();
    expect(before).toHaveLength(2);
    expect(JSON.stringify(before)).not.toContain("private-subject");
    expect(await f.take(2)).toEqual({ ok: false, key: principal.key, retryAfterSeconds: 18 });
    expect(f.rows()).toEqual(before);
    const peer = limit("peer", 7);
    expect((await f.take(4, [peer, org])).ok).toBe(true);
    expect(await f.take(1, [peer, org])).toEqual({ ok: false, key: org.key, retryAfterSeconds: 6 });
    f.restart();
    f.advance(8571);
    expect(await f.take()).toEqual({ ok: false, key: principal.key, retryAfterSeconds: 1 });
    f.advance(1);
    expect((await f.take()).ok).toBe(true);
  });

  it("admits exactly floor(max / units) concurrent claims and preserves the remainder", async () => {
    const f = fixture();
    const claims = await Promise.all(Array.from({ length: 80 }, () => f.take(3)));
    expect(claims.filter(d => d.ok)).toHaveLength(2);
    expect((await f.take()).ok).toBe(true);
    expect((await f.take()).ok).toBe(false);
    expect(f.rows()).toHaveLength(2);
  });

  it("rolls back both changes when storage fails or the stored fraction is invalid", async () => {
    const f = fixture();
    await f.take(1);
    const before = f.rows();
    f.db.exec("create trigger refuse before update on quota when old.rate=11 begin select raise(fail, 'failed store'); end");
    await expect(f.take(2)).rejects.toThrow("failed store");
    expect(f.rows()).toEqual(before);
    f.db.exec("drop trigger refuse; update quota set credit=-1 where rate=11");
    await expect(f.take(1)).rejects.toThrow("Invalid arrival");
    expect(f.rows().find(r => r.rate === 7)).toEqual(before.find(r => r.rate === 7));
  });
it("keeps old counters from silently accepting a weighted request", async () => {
    const old = new Legacy();
    for (const send of [
      (url: string, init?: RequestInit) => old.fetch(new Request(url, init)),
      async () => Response.json({ ok: true }),
      async () => Response.json({ ok: true, units: 1 }),
      async () => Response.json({ ok: true, units: 2, key: "unknown" }),
      async () => Response.json({ ok: false, units: 2, key: "unknown", retryAfterSeconds: 1 }),
    ]) {
      const limiter = durableObjectLimiter({ idFromName: s => s, get: () => ({ fetch: send }) }, { weighted: true });
      await expect(limiter.takeUnits!("org", [org], 2)).rejects.toThrow();
    }
  });

  it("rejects malformed envelopes and unknown endpoints before admission", async () => {
    const f = fixture();
    const good = { version: 1, units: 2, buckets: [org] };
    for (const bad of [null, { limits: [org] }, { ...good, extra: 1 }, { ...good, version: 0 },
      ...[0, 1.1, 9, "2"].map(units => ({ ...good, units })), ...[[], [org, org], [{ ...org, max: 0 }]].map(buckets => ({ ...good, buckets }))]) {
      expect((await f.fetch(bad)).status).toBe(400);
    }
    expect((await f.fetch(good, path + "?v=1")).status).toBe(404);
    expect((await f.fetch(good, "https://ratelimit.invalid/take")).status).toBe(400);
    expect(f.rows()).toHaveLength(0);
    expect(f.scheduled()).toBeNull();
  });

  it("sweeps only fully replenished buckets, in bounded passes independent of admission", async () => {
    const f = fixture();
    await f.take(1, [limit("mcp:unauthenticated:ip:192.0.2.5", 1, 300)]);
    expect(JSON.stringify(f.rows())).not.toContain("192.0.2.5");
    expect(f.scheduled()).toBe(start + 60_000);
    const insert = f.db.prepare("insert into quota values (?,?,0,1)");
    for (let i = 0; i < 525; i++) insert.run("inactive" + i, start);
    f.advance(60_000);
    await f.run();
    expect(f.rows()).toHaveLength(14);
    expect(f.scheduled()).toBe(start + 61_000);
    f.advance(1000);
    await f.run();
    expect(f.rows()).toHaveLength(1);
    f.advance(239_000);
    await f.run();
    expect(f.rows()).toHaveLength(0);
    expect(f.scheduled()).toBeNull();
  });
});
// A separate representation. Use arbitrary precision, absolute epoch
// ticks, and integer ceiling division throughout. No expiry rounding.
type Reference = { ticks: bigint; perMs: bigint };
const ceil = (x: bigint, y: bigint) => (x + y - 1n) / y;
function reference(limits: Limit[], units: number, now: number, prior: (Reference | undefined)[]) {
  const next: Reference[] = [];
  let wait = 0n, key = "";
  for (const [index, l] of limits.entries()) {
    const old = prior[index], perMs = BigInt(l.max);
    const w = BigInt(l.windowSeconds) * 1000n;
    const converted = old ? ceil(old.ticks * perMs, old.perMs) : 0n;
    const at = BigInt(now) * perMs;
    const ticks = (at > converted ? at : converted) + BigInt(units) * w;
    next.push({ ticks, perMs });
    const earliest = ceil(ticks, perMs) - w;
    if (earliest - BigInt(now) > wait) {
      wait = earliest - BigInt(now);
      key = l.key;
    }
  }
  return wait ? { ok: false as const, retryAfterSeconds: Number(ceil(wait, 1000n)), key }
    : { ok: true as const, next };
}

describe("quota arithmetic", () => {
  it("allows exactly nine at the same epoch and rounds only the retry advice", () => {
    for (const at of [0, start, Number.MAX_SAFE_INTEGER - 86_400_000]) {
      const limits = [limit("k", 9)];
      let prior: (Arrival | undefined)[] = [undefined];
      for (let n = 0; n < 9; n++) {
        const p = planCharge(limits, 1, at, prior);
        if (!p.ok) throw Error("early denial");
        prior = p.next;
      }
      expect(prior).toEqual([{ until: at + 60_000, credit: 0, rate: 9 }]);
      expect(planCharge(limits, 1, at, prior)).toEqual({ ok: false, key: "k", retryAfterSeconds: 7 });
    }
  });

  it("agrees with an independent absolute-tick oracle for bursts, expiry, cap changes and weighted groups", () => {
    const count = process.env.MCP_QUOTA_AUDIT === "1" ? 1_048_576 : 32_768;
    const rates = [1, 2, 3, 7, 9, 11, 60, 120, 999_983, 999_999, 1_000_000];
    const windows = [1, 23, 60, 3599, 86_399, 86_400];
    let state = 930_127, checked = 0, accepted = 0, refused = 0;
    const rng = (n: number) => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) % n;
    };
    const limitsFor = (k: string) => limit(k, rates[rng(rates.length)]!, windows[rng(windows.length)]!);
    for (let chain = 0; chain < count / 128; chain++) {
      let now = [0, start, 8_900_000_000_000_000][chain % 3]!;
      const limits = [limitsFor("p"), limitsFor("o")];
      let arrivals: (Arrival | undefined)[] = [undefined, undefined];
      let oracle: (Reference | undefined)[] = [undefined, undefined];
      for (let step = 0; step < 128; step++) {
        if (rng(17) === 0) limits[0] = limitsFor("p");
        if (rng(21) === 0) limits[1] = limitsFor("o");
        const qty = 1 + rng(8);
        const p = planCharge(limits, qty, now, arrivals);
        const r = reference(limits, qty, now, oracle);
        if (p.ok && r.ok) {
          accepted++;
          for (const [i, v] of p.next.entries()) {
            const check = r.next[i]!;
            if (BigInt(v.rate) !== check.perMs || BigInt(v.until) * check.perMs - BigInt(v.credit) !== check.ticks) {
              throw Error("debt mismatch at " + checked);
            }
          }
          arrivals = p.next;
          oracle = r.next;
        } else if (!p.ok && !r.ok && p.key === r.key && p.retryAfterSeconds === r.retryAfterSeconds) refused++;
        else throw Error("admission mismatch at " + checked);
        const end = arrivals[0]?.until ?? now;
        now += [0, 0, 0, 1, rng(63_000), Math.max(0, end - now - 1), Math.max(0, end - now), 86_400_001][rng(8)]!;
        checked++;
      }
    }
    expect(checked).toBe(count);
    expect(Math.min(accepted, refused)).toBeGreaterThan(count / 4);
    if (process.env.MCP_QUOTA_AUDIT) console.log("MCP_QUOTA", JSON.stringify({ checked, accepted, refused }));
  }, 45_000);
});
if (process.env.MCP_QUOTA_AUDIT === "1") it("places the admission boundary to a single rate tick at every supported cap", () => {
  const now = Number.MAX_SAFE_INTEGER - 86_400_000;
  for (let rate = 1; rate <= 1_000_000; rate++) {
    const units = Math.min(rate, 1 + (rate % 8));
    const windowSeconds = rate % 3 === 0 ? 86_400 : rate % 3 === 1 ? 1 : 60;
    const limits = [limit("q", rate, windowSeconds)];
    const window = windowSeconds * 1000;
    const boundary = BigInt(rate - units) * BigInt(window);
    function at(ticks: bigint) {
      const time = ceil(ticks, BigInt(rate));
      return planCharge(limits, units, now, [{
        until: now + Number(time), credit: Number(time * BigInt(rate) - ticks), rate,
      }]);
    }
    const on = at(boundary), over = at(boundary + 1n);
    if (!on.ok || on.next[0]?.until !== now + window || on.next[0]?.credit !== 0 ||
        over.ok || over.retryAfterSeconds !== 1) throw Error("wrong boundary for cap " + rate);
  }
  console.log("MCP_QUOTA_EDGES", JSON.stringify({ rates: 1_000_000, charges: 2_000_000 }));
}, 45_000);
