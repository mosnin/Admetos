import { describe, expect, it } from "vitest";
import { BODY_CAPS, RATE_LIMITED, RATE_LIMITED_RPC_CODE, RateLimitCounter, TokenBuckets, TripTracker, rateLimitedResponse, retryAfterFromMs, addressBucket, durableObjectLimiter, memoryLimiter, parseOrgOverrides, tierFor, type CounterNamespace, type LimitPolicy } from "../src/ratelimit.js";

const T0 = 1_800_000_000_000;

describe("token buckets", () => {
  it("allows max at once, then one per interval, with the wait rounded up to whole seconds", () => {
    const b = new TokenBuckets();
    const l = [{ key: "k", max: 3, windowSeconds: 60 }];
    for (let i = 0; i < 3; i++) expect(b.take(l, T0)).toEqual({ ok: true });
    expect(b.take(l, T0)).toEqual({ ok: false, key: "k", retryAfterSeconds: 20 });
    expect(b.take(l, T0 + 19_001)).toEqual({ ok: false, key: "k", retryAfterSeconds: 1 });
    expect(b.take(l, T0 + 20_000)).toEqual({ ok: true });
    // A full minute idle refills the bucket.
    for (let i = 0; i < 3; i++) expect(b.take(l, T0 + 80_000).ok).toBe(true);
  });

  it("counts every limit or none, and answers with the longest wait", () => {
    const b = new TokenBuckets();
    const wide = { key: "wide", max: 10, windowSeconds: 60 };
    const narrow = { key: "narrow", max: 1, windowSeconds: 60 };
    expect(b.take([wide, narrow], T0).ok).toBe(true);
    expect(b.take([wide, narrow], T0)).toEqual({ ok: false, key: "narrow", retryAfterSeconds: 60 });
    // The refusal spent nothing of `wide`: nine are left.
    for (let i = 0; i < 9; i++) expect(b.take([wide], T0).ok).toBe(true);
    expect(b.take([wide], T0).ok).toBe(false);
  });

  it("forgets idle keys and stays bounded", () => {
    const b = new TokenBuckets(3);
    for (const k of ["a", "b", "c"]) b.take([{ key: k, max: 1, windowSeconds: 1 }], T0);
    b.take([{ key: "d", max: 1, windowSeconds: 1 }], T0 + 2000);
    expect(b.size).toBe(1);
    for (const k of ["e", "f", "g", "h"]) b.take([{ key: k, max: 1, windowSeconds: 60 }], T0 + 2000);
    expect(b.size).toBeLessThanOrEqual(3);
  });
});

describe("memoryLimiter", () => {
  it("uses its clock and refuses invalid limits", async () => {
    let now = T0;
    const limiter = memoryLimiter({ now: () => now });
    const l = [{ key: "k", max: 1, windowSeconds: 10 }];
    expect(await limiter.take("s", l)).toEqual({ ok: true });
    expect(await limiter.take("s", l)).toEqual({ ok: false, key: "k", retryAfterSeconds: 10 });
    now += 10_000;
    expect(await limiter.take("s", l)).toEqual({ ok: true });
    await expect(limiter.take("s", [])).rejects.toThrow("invalid limits");
    await expect(limiter.take("s", [{ key: "k", max: 0, windowSeconds: 10 }])).rejects.toThrow("invalid limits");
  });
});

describe("Durable Object adapter", () => {
  /** A namespace holding one real RateLimitCounter per name, as Cloudflare would. */
  function namespace(override?: (name: string) => ((input: string, init?: RequestInit) => Promise<Response>) | undefined) {
    const objects = new Map<string, RateLimitCounter>();
    const ns: CounterNamespace = {
      idFromName: (name) => name,
      get: (id: never) => {
        const name = id as unknown as string;
        const custom = override?.(name);
        if (custom) return { fetch: custom };
        if (!objects.has(name)) objects.set(name, new RateLimitCounter());
        const o = objects.get(name)!;
        return { fetch: (input, init) => o.fetch(new Request(input, init)) };
      },
    };
    return { ns, objects };
  }

  it("keeps a scope's counters in one object", async () => {
    const { ns, objects } = namespace();
    const limiter = durableObjectLimiter(ns);
    const l = [{ key: "k", max: 1, windowSeconds: 60 }];
    expect(await limiter.take("org:a", l)).toEqual({ ok: true });
    const refused = await limiter.take("org:a", l);
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.retryAfterSeconds).toBeGreaterThanOrEqual(59);
    expect(await limiter.take("org:b", l)).toEqual({ ok: true });
    expect([...objects.keys()]).toEqual(["org:a", "org:b"]);
  });

  it("rejects on a deadline, an error status or an answer it does not understand", async () => {
    const l = [{ key: "k", max: 1, windowSeconds: 60 }];
    const slow = durableObjectLimiter(namespace(() => () => new Promise<Response>(() => {})).ns, { timeoutMs: 10 });
    await expect(slow.take("s", l)).rejects.toThrow("timed out");
    const failing = durableObjectLimiter(namespace(() => async () => new Response("no", { status: 500 })).ns);
    await expect(failing.take("s", l)).rejects.toThrow("500");
    const odd = durableObjectLimiter(namespace(() => async () => Response.json({ ok: false })).ns);
    await expect(odd.take("s", l)).rejects.toThrow();
  });

  it("the object refuses what is not a limit request", async () => {
    const o = new RateLimitCounter();
    expect((await o.fetch(new Request("https://x/take"))).status).toBe(405);
    expect((await o.fetch(new Request("https://x/take", { method: "POST", body: "{" }))).status).toBe(400);
    expect((await o.fetch(new Request("https://x/take", { method: "POST", body: JSON.stringify({ limits: [{ key: "", max: 1, windowSeconds: 1 }] }) }))).status).toBe(400);
  });
});

describe("per-org policy", () => {
  const policy: LimitPolicy<"call" | "list"> = {
    windowSeconds: 60,
    defaults: { call: { principal: 120, org: 600 }, list: { principal: 60, org: 300 } },
    orgs: parseOrgOverrides(JSON.stringify({ org_big: { call: { org: 5000 }, other: { principal: 1 } } }), ["call", "list"] as const),
  };

  it("overrides only what an org names", () => {
    expect(tierFor(policy, "call", "org_big")).toEqual({ principal: 120, org: 5000 });
    expect(tierFor(policy, "list", "org_big")).toEqual({ principal: 60, org: 300 });
    expect(tierFor(policy, "call", "org_small")).toEqual({ principal: 120, org: 600 });
    expect(tierFor(policy, "call", "__proto__")).toEqual({ principal: 120, org: 600 });
  });

  it("reads nothing from an empty value and throws on a malformed one", () => {
    expect(parseOrgOverrides(undefined, ["call"])).toEqual({});
    expect(parseOrgOverrides("  ", ["call"])).toEqual({});
    expect(() => parseOrgOverrides("{", ["call"])).toThrow();
    expect(() => parseOrgOverrides("[]", ["call"])).toThrow();
    expect(() => parseOrgOverrides(JSON.stringify({ o: { call: { org: 0 } } }), ["call"])).toThrow("positive integer");
    expect(() => parseOrgOverrides(JSON.stringify({ o: { call: { principal: 1.5 } } }), ["call"])).toThrow("positive integer");
  });
});

describe("addressBucket", () => {
  it("counts IPv4 as is and IPv6 by its /64", () => {
    expect(addressBucket(" 192.0.2.7 ")).toBe("192.0.2.7");
    expect(addressBucket("")).toBe("unknown");
    expect(addressBucket("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(addressBucket("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(addressBucket("2001:0DB8:0001:0002:abcd::9")).toBe("2001:db8:1:2::/64");
    expect(addressBucket("2001:db8::")).toBe("2001:db8:0:0::/64");
  });
});

describe("the refusal contract (ADR 0062)", () => {
  it("answers 429 with Retry-After and the same wait in the body", async () => {
    const res = rateLimitedResponse(12.2);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("13");
    expect(await res.json()).toEqual({ error: RATE_LIMITED, retryAfter: 13 });
  });

  it("answers a JSON-RPC request with code -32029 and its id", async () => {
    const res = rateLimitedResponse(0, { rpc: { id: 7 } });
    expect(res.headers.get("retry-after")).toBe("1");
    expect(await res.json()).toEqual({ jsonrpc: "2.0", id: 7, error: { code: RATE_LIMITED_RPC_CODE, message: "Too many requests", data: { error: "rate_limited", retryAfter: 1 } } });
  });

  it("rounds a wait up to whole seconds, at least one", () => {
    expect(retryAfterFromMs(1)).toBe(1);
    expect(retryAfterFromMs(1001)).toBe(2);
    expect(retryAfterFromMs(Number.NaN)).toBe(1);
  });

  it("reports a key once it is refused three times in a window, then at most once a window", () => {
    const t = new TripTracker(3, 60_000);
    expect([t.refused("k", 0), t.refused("k", 1), t.refused("k", 2)]).toEqual([false, false, true]);
    expect(t.refused("k", 3)).toBe(false);
    expect(t.refused("other", 3)).toBe(false);
    // A new window counts again, and reports once the threshold is reached.
    expect([t.refused("k", 70_000), t.refused("k", 70_001), t.refused("k", 70_002)]).toEqual([false, false, true]);
  });

  it("caps request bodies by route class", () => {
    expect(BODY_CAPS.oauth).toBeLessThan(BODY_CAPS.api);
    expect(BODY_CAPS.webhook).toBe(1024 * 1024);
  });
});
