import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { MCP_ACCESS_KEY_CLIENT, MCP_AUDIENCE, MCP_STATELESS_VERSION, MCP_TOOL_SCOPES_META, knownSecrets, scrubToolOutput } from "@admetos/contracts";
import { type ListingCounts, credentialListingKey, credentialMetadata, earlyListingHints, listingCache, loadListing, parallelMap, present, withDeadline } from "../src/catalog.js";
import { openSession, type DownstreamSession } from "../src/downstream.js";

const app = { id: "notes", name: "Notes", mcp: "https://notes.example.org/mcp", scopes: ["context:read"] };
const auth = { scope: "context:read context:write", secret: "downstream-secret-only-in-test" };
const tool = { name: "read", inputSchema: { type: "object" } };
const listing = (request: DownstreamSession["request"]) =>
  loadListing({ request }, app, auth, "upstream-secret-only-in-test", AbortSignal.timeout(1000));

describe("bounded product discovery", () => {
  it("joins only overlapping checks for a provider and retains no completed entries", async () => {
    const cache = listingCache(() => 1000, 5000);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let count = 0;
    const tick = () => cache.load("live", async charge => {
      count++;
      charge(5);
      await gate;
      return { tools: [tool], bytes: 1024 };
    }, undefined, false);
    const first = tick(), second = tick();
    release();
    expect(await first).toEqual([tool]);
    expect(await second).toEqual([tool]);
    expect(cache.lookup("live")).toBeUndefined();
    expect(count).toBe(1);
    await tick();
    expect(count).toBe(2);
    expect(cache.fresh("live")).toBe(false);
  });

  it("ignores only redemption time and nonce on key-based stateless discovery", async () => {
    const issued = {
      iss: "https://accounts.example.org", aud: MCP_AUDIENCE, sub: "user", client_id: MCP_ACCESS_KEY_CLIENT,
      key: "key-1", scope: "context:read", org: { id: "org", slug: "team", teams: ["team1"], role: "member", membershipVersion: 3 },
      jti: "first", iat: 100, exp: 160,
    };
    const id = await credentialMetadata(issued);
    expect(id).toMatch(/^sha256:/);
    expect(await credentialMetadata({ ...issued, jti: "second", iat: 101, exp: 161 })).toBe(id);
    for (const field of ["iss", "aud", "sub", "client_id", "key", "scope", "org", "jti", "iat", "exp"]) {
      expect(credentialMetadata({ ...issued, [field]: undefined })).toBeUndefined();
    }
    for (const change of [
      { iss: "https://other.example.org" }, { key: "another" }, { sub: "user2" }, { client_id: "oauth" },
      { scope: "context:write" }, { aud: "different" }, { act: {} }, { agent: {} }, { futureClaim: true },
      ...[{ id: "another" }, { role: "admin" }, { teams: [] }, { membershipVersion: 4 }, { slug: "other" }]
        .map(diff => ({ org: { ...issued.org, ...diff } })),
    ]) expect(await credentialMetadata({ ...issued, ...change })).not.toBe(id);
    const declared = { ...app, protocolVersion: MCP_STATELESS_VERSION as typeof MCP_STATELESS_VERSION,
      tools: [{ name: "read", effect: "read" as const }] };
    const key = await credentialListingKey(id!, declared);
    expect(key).toMatch(/^sha256:/);
    for (const grant of [
      { ...declared, id: "other" }, { ...declared, mcp: app.mcp + "/new" },
      { ...declared, protocolVersion: undefined }, { ...declared, tools: [] }, { ...declared, scopes: ["context:write"] },
      { ...declared, tools: [{ name: "read", effect: "write" as const }] },
    ]) expect(await credentialListingKey(id!, grant)).not.toBe(key);
  });

  it("publishes only applicable scopes and safe schema fields, using installed annotations", async () => {
    const rows = await listing(async () => ({ tools: [
      { ...tool, _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"], "app/private": true }, annotations: { readOnlyHint: true } },
      { ...tool, name: "unknown", _meta: { [MCP_TOOL_SCOPES_META]: "context:read" } },
      { ...tool, name: "outside", _meta: { [MCP_TOOL_SCOPES_META]: ["context:write"] } },
      { ...tool, name: "shadow", inputSchema: { type: "object", properties: { name: { "x-mcp-header": "header" } } } },
      { ...tool, name: "leak", description: btoa(auth.secret) },
      { ...tool, name: "too_long", inputSchema: { type: "object", description: "x".repeat(70_000) } },
      { ...tool, name: "invalid", inputSchema: { type: "string" } },
    ] }));
    expect(rows.tools).toEqual([{ ...tool, _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"] } }]);
    expect(present(rows.tools[0]!).annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(present(rows.tools[0]!, { name: "read", effect: "read" }).annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("never caches a prefix from partial, duplicate, cyclic or oversized pages", async () => {
    await expect(listing(async () => ({}))).rejects.toThrow("invalid tool listing");
    await expect(listing(async () => ({ tools: [tool], nextCursor: "next" }))).rejects.toThrow("duplicate tool");
    await expect(listing(async () => ({ tools: [], nextCursor: "next" }))).rejects.toThrow("invalid tool cursor");
    let calls = 0;
    await expect(listing(async () => ({ tools: [], nextCursor: String(++calls) }))).rejects.toThrow("too many listing pages");
    expect(calls).toBe(10);
    await expect(listing(async () => ({ tools: Array.from({ length: 2001 }, () => tool) }))).rejects.toThrow("too many tools");
  });

  it("enforces the charged byte cap, LRU recency, expiry, invalidation and retry after failure", async () => {
    let time = 0;
    const c = listingCache(() => time, 12, 20);
    const start = vi.fn(async () => ({ tools: [tool], bytes: 10 }));
    for (const key of ["a", "b", "a", "c", "a", "b"]) await c.load(key, start);
    expect(start).toHaveBeenCalledTimes(4);
    expect(c.fresh("a")).toBe(true);
    expect(c.fresh("c")).toBe(false);
    c.forget("a");
    expect(c.fresh("a")).toBe(false);
    await c.load("a", start);
    time = 12;
    expect(c.fresh("a")).toBe(false);
    await c.load("a", start);
    expect(start).toHaveBeenCalledTimes(6);
    await expect(c.load("x", async () => { throw Error("discard"); })).rejects.toThrow("discard");
    await c.load("x", start);
    expect(start).toHaveBeenCalledTimes(7);
  });

  it("waiters can leave a shared flight and a transport ignoring AbortSignal cannot hold them", async () => {
    const c = listingCache(() => 0, 10);
    const abort = new AbortController();
    let finish!: () => void;
    const barrier = new Promise<void>((resolve) => { finish = resolve; });
    const start = vi.fn(async () => { await barrier; return { tools: [tool], bytes: 1024 }; });
    const first = c.load("same", start);
    const leave = withDeadline(c.load("same", start), abort.signal);
    abort.abort();
    await expect(leave).rejects.toThrow("timed out");
    finish();
    expect(await first).toEqual([tool]);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("bounds active metadata loads without blocking a join or a hit, and recovers after pressure", async () => {
    const cache = listingCache(() => 0, 1000);
    const counts = { hits: 0, joined: 0, loads: 0, busy: 0 };
    let release!: () => void;
    const releaseAll = new Promise<void>(r => { release = r; });
    const load = vi.fn(async () => { await releaseAll; return { tools: [tool], bytes: 1024 }; });
    const pending = Array.from({ length: 64 }, (_, i) => cache.load(String(i), load, counts));
    const shared = cache.load("12", load, counts);
    await expect(cache.load("later", load, counts)).rejects.toThrow("catalog busy");
    expect(load).toHaveBeenCalledTimes(64);
    release();
    await Promise.all([...pending, shared]);
    await cache.load("12", load, counts);
    await cache.load("later", load, counts);
    expect(load).toHaveBeenCalledTimes(65);
    expect(counts).toEqual({ hits: 1, joined: 1, loads: 65, busy: 1 });
  });

it("accounts actual JSON and SSE bytes once for shared reads and cancels an over-budget stream", async () => {
    for (const stream of [false, true]) {
      const json = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { resultType: "complete", tools: [{ ...tool, description: "Étude" }] } });
      const body = new TextEncoder().encode(stream ? "data: " + json + "\r\n\r\n" : json);
      const cache = listingCache(() => 0, 100, 4096, body.byteLength + 3);
      const counts: ListingCounts = { hits: 0, joined: 0, loads: 0, busy: 0 };
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      const holding = cache.load("holding", async charge => {
        charge(4);
        await gate;
        return { tools: [], bytes: 0 };
      }, counts);
      let cancelled = 0;
      const start = async (charge: (n: number) => void) => {
        const signal = AbortSignal.timeout(1000);
        const response = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(body.slice(0, 3));
            controller.enqueue(body.slice(3));
            if (!stream && !cancelled) return;
            if (!stream) controller.close();
          },
          cancel() { cancelled++; },
        });
        const session = await openSession(async () => new Response(response, {
          headers: { "content-type": stream ? "text/event-stream" : "application/json" },
        }), app.mcp, auth.secret, signal, MCP_STATELESS_VERSION);
        return loadListing(session, app, auth, "local", signal, charge);
      };
      const rejected = cache.load("large", start, counts);
      const joined = cache.load("large", start, counts);
      const outcomes = await Promise.allSettled([rejected, joined]);
      expect(outcomes.map(r => r.status)).toEqual(["rejected", "rejected"]);
      expect(cancelled).toBe(1);
      expect(counts).toMatchObject({ pressure: 1, received: 7, loads: 2, joined: 1 });
      release();
      await holding;
      const full = await cache.load("large", start, counts);
      expect(full).toMatchObject([{ ...tool, description: "Étude" }]);
      expect(await cache.load("large", start, counts)).toBe(full);
      expect(counts).toMatchObject({ pressure: 1, received: body.byteLength + 7, loads: 3, hits: 1 });
    }
  });

  it("releases charges on every exit and refuses callbacks retained past the deadline", async () => {
    const cache = listingCache(() => 0, 0, 1000, 10);
    let later!: (n: number) => void;
    await expect(cache.load("sync", charge => { charge(10); throw Error("sync"); })).rejects.toThrow("sync");
    const abort = new AbortController();
    const open = cache.load("open", charge => {
      later = charge;
      charge(10);
      return withDeadline(new Promise(() => {}), abort.signal);
    });
    abort.abort();
    await expect(open).rejects.toThrow("timed out");
    expect(() => later(1)).toThrow("inactive");
    await expect(cache.load("next", async charge => {
      charge(10);
      return { tools: [], bytes: 0 };
    })).resolves.toEqual([]);
  });

  it("counts the product byte cap across all pages even when no tool survives filtering", async () => {
    let pages = 0;
    await expect(listing(async (_method, _params, _headers, _signal, charge) => {
      charge!(2 * 1024 * 1024);
      return { tools: [], nextCursor: String(++pages) };
    })).rejects.toThrow("listing response budget");
    expect(pages).toBe(2);
  });

it("matches a live-reservation sum over interleaved starts, chunks, joins and exits", async () => {
    const steps = fc.array(fc.tuple(fc.integer({ min: 0, max: 7 }), fc.integer({ min: -2, max: 20 })), { minLength: 32, maxLength: 112 });
    await fc.assert(fc.asyncProperty(steps, async events => {
      const capacity = 64;
      const cache = listingCache(() => 0, 0, 4096, capacity);
      const active = new Map<number, {
        bytes: number; charge(n: number): void; finish(success: boolean): Promise<void>; waits: Promise<boolean>[];
      }>();
      const attach = (p: Promise<unknown>) => p.then(() => true, () => false);
      for (const [id, n] of events) {
        let item = active.get(id);
        if (!item) {
          let charge!: (n: number) => void, resolve!: () => void, reject!: (err: Error) => void;
          const waiting = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
          const waits = [attach(cache.load(String(id), async take => { charge = take; await waiting; return { tools: [], bytes: 0 }; }))];
          const finish = async (success: boolean) => {
            if (success) resolve();
            else reject(Error("ended"));
            if (!(await Promise.all(waits)).every(ok => ok === success)) throw Error("joined result differs");
            active.delete(id);
          };
          item = { charge, finish, waits, bytes: 0 };
          active.set(id, item);
        }
        if (n < 0) { await item.finish(n === -1); continue; }
        if (!n) {
          let started = false;
          item.waits.push(attach(cache.load(String(id), async () => { started = true; return { tools: [], bytes: 0 }; })));
          if (started) throw Error("join was charged as a new load");
          continue;
        }
        const used = [...active.values()].reduce((sum, state) => sum + state.bytes, 0);
        let accepted = true;
        try { item.charge(n); } catch { accepted = false; }
        if (accepted !== (used + n <= capacity)) throw Error("reservation drift");
        if (accepted) item.bytes += n;
        else await item.finish(false);
      }
      await Promise.all([...active.values()].map(state => state.finish(true)));
      await cache.load("all", async charge => { charge(capacity); return { tools: [], bytes: 0 }; });
    }), { seed: 20261227, numRuns: 128 });
  });

  it("bounds concurrent operations and preserves catalog order", async () => {
    const input = Array.from({ length: 96 }, (_, i) => i);
    let active = 0;
    let peak = 0;
    const result = await parallelMap(input, 6, async (item) => {
      peak = Math.max(peak, ++active);
      for (let n = 0; n < (item % 7) + 1; n++) await Promise.resolve();
      active--;
      return item;
    });
    expect(peak).toBe(6);
    expect(result).toEqual(input);
  });

  it("scrubs credentials in object keys without changing ordinary fields", () => {
    const held = knownSecrets([auth.secret]);
    const safe = scrubToolOutput({ [auth.secret]: 1, ok: { [btoa(auth.secret)]: 2, name: "keep" } }, held, true);
    expect(safe).toEqual({ count: 2, value: { ok: { name: "keep" } } });
  });
});

it("keeps scheduling hints only for active or retained listings within one partition", async () => {
  let now = 2000;
  const cache = listingCache(() => now, 100, 30);
  const a = "one/drive", b = "other/drive", c = "one/candor";
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const read = (key: string, root: string, size = 10, reuse = true) => cache.load(key, async charge => {
    charge(size);
    if (key === "first") await pending;
    if (key === "failed") throw Error("unavailable");
    return { tools: [tool], bytes: size };
  }, undefined, reuse, root);
  const first = read("first", a);
  const same = read("first", a);
  expect(cache.mayReuse(a)).toBe(true);
  expect(cache.mayReuse(b)).toBe(false);
  expect(cache.mayReuse(c)).toBe(false);
  release();
  await Promise.all([first, same]);
  await read("subset", a);
  cache.forget("first");
  expect(cache.mayReuse(a)).toBe(true);
  await read("only", b, 25);
  expect(cache.mayReuse(a)).toBe(false);
  expect(cache.mayReuse(b)).toBe(true);
  await read("provider", c, 10, false);
  await read("oversized", a, 31);
  await expect(read("failed", c)).rejects.toThrow("unavailable");
  expect(cache.mayReuse(c) || cache.mayReuse(a)).toBe(false);
  now += 100;
  expect(cache.mayReuse(b)).toBe(false);
  expect(cache.lookup("only")).toBeUndefined();
  await read("renew", b);
  expect(cache.mayReuse(b)).toBe(true);
  cache.forget("renew");
  expect(cache.mayReuse(b)).toBe(false);
  const off = listingCache(() => now, 0);
  await off.load("cold", async () => ({ tools: [], bytes: 0 }), undefined, true, b);
  expect(off.mayReuse(b)).toBe(false);
});

it("removes the oldest scheduling hint at the entry bound, independent of byte pressure", async () => {
  const cache = listingCache(() => 0, 1000);
  for (let i = 0; i < 1001; i++) {
    await cache.load("listed-" + i, async () => ({ tools: [], bytes: 0 }), undefined, true, "credential-" + i);
  }
  expect(cache.mayReuse("credential-0")).toBe(false);
  expect(cache.mayReuse("credential-1")).toBe(true);
  for (let i = 0; i < 1001; i++) cache.forget("listed-" + i);
  expect(Array.from({ length: 1001 }, (_, i) => cache.mayReuse("credential-" + i)).some(Boolean)).toBe(false);
});

it("bounds speculative listing hints, normalizes order and ignores a stale release", () => {
  let clock = 100;
  const begin = earlyListingHints(() => clock, 2);
  const reads = ["notes_z", "notes_a"];
  const first = begin("one", reads, 200)!;
  expect(first).toBeTypeOf("function");
  expect(reads).toEqual(["notes_z", "notes_a"]);
  expect(begin("one", reads.slice().reverse(), 199)).toBeUndefined();
  const second = begin("two", reads, 201)!;
  expect(second).toBeTypeOf("function");
  expect(begin("three", reads, 500)).toBeUndefined();
  first();
  first();
  const another = begin("two", ["notes_z"], 210)!;
  expect(another).toBeTypeOf("function");
  expect(begin("two", reads, 201)).toBeUndefined();
  clock = 201;
  const replacement = begin("two", reads, 270)!;
  expect(replacement).toBeTypeOf("function");
  second();
  expect(begin("two", reads, 230)).toBeUndefined();
  expect(begin("three", reads, 500)).toBeUndefined();
  clock = 210;
  const later = begin("three", reads, 500)!;
  expect(later).toBeTypeOf("function");
  another();
  replacement();
  later();
  expect(begin("two", reads, 210)).toBeUndefined();
  expect(begin("two", reads, 300)).toBeTypeOf("function");
});
