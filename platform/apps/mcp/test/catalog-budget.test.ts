import { describe, expect, it } from "vitest";
import { DIRECTORY_LIMITS, boundedCache, listingCache, loadDirectory, type MeasuredListing } from "../src/catalog.js";

const page = (n: number, bytes = 120): MeasuredListing => ({
  bytes, complete: true, tools: [{ name: "read" + n }], ends: [1],
});
const apps = Array.from({ length: 256 }, (_, i) => i);

describe("Workspace discovery budgets", () => {
  it("limits concurrent products and preserves directory order, including isolated failures", async () => {
    let busy = 0, peak = 0, started = 0;
    const rows = await loadDirectory(apps, new AbortController().signal, async (id) => {
      peak = Math.max(peak, ++busy);
      started++;
      for (let turn = 0; turn < 1 + (id % 13); turn++) await Promise.resolve();
      busy--;
      return id % 37 ? page(id) : undefined;
    });
    expect(rows).toEqual(apps.map(id => id % 37 ? page(id) : undefined));
    expect({ peak, busy, started }).toEqual({ peak: 6, busy: 0, started: 256 });
  });

  it("starts no new lanes after cancellation and never hands an incomplete result to the caller", async () => {
    const cancel = new AbortController();
    let count = 0;
    const failed = await loadDirectory(apps, cancel.signal, async id => {
      count++;
      if (id === 1) cancel.abort();
      return page(id);
    });
    expect(failed).toBeUndefined();
    expect(count).toBe(2);
    expect(await loadDirectory(apps, cancel.signal, async id => { count++; return page(id); })).toBeUndefined();
    expect(count).toBe(2);
  });

  it("checks each traversal ceiling and includes the boundary", async () => {
    const { products, workspaceBytes, tools } = DIRECTORY_LIMITS;
    const signal = new AbortController().signal;
    let count = 0;
    const load = async () => { count++; return undefined; };
    expect(await loadDirectory(Array(products + 1), signal, load)).toBeUndefined();
    expect(count).toBe(0);
    expect(await loadDirectory(Array(products), signal, load)).toHaveLength(products);
    expect(await loadDirectory([0, 1], signal, async id => page(id, workspaceBytes / 2))).toHaveLength(2);
    expect(await loadDirectory([0, 1], signal, async id => page(id, workspaceBytes / 2 + id))).toBeUndefined();
    for (const size of [tools, tools + 1]) {
      const result = await loadDirectory([0], signal, async id => ({ ...page(id), tools: Array(size) }));
      expect(Boolean(result)).toBe(size === tools);
    }
  });

  it("evicts expired credentials on unrelated traffic and excludes unbounded values", () => {
    const pool = boundedCache<number>(n => n);
    const max = DIRECTORY_LIMITS.cacheBytes;
    pool.set("old", 10, 15);
    pool.set("hot", 50, 200);
    pool.set("new", 1, 3);
    expect(pool.get("unrelated", 10)).toBeUndefined();
    // Moving a test clock back cannot restore swept generations.
    expect(pool.get("old", 1)).toBeUndefined();
    expect(pool.get("new", 0)).toBeUndefined();
    expect(pool.get("hot", 10)).toBe(200);
    for (const n of [max, -2, NaN, 1.2, Infinity]) {
      pool.set("x", 80, n);
      expect(pool.get("x", 10)).toBeUndefined();
      expect(pool.get("hot", 10)).toBe(200);
    }
    pool.sweep(50);
    expect(pool.get("hot", 10)).toBeUndefined();
  });

  it("accounts replacements, UTF-8 keys, expiry and an entry bound in the listing cache", () => {
    const cache = listingCache(), half = DIRECTORY_LIMITS.cacheBytes / 2 - 1;
    cache.set("a", 10, page(1, half));
    cache.set("b", 10, page(2, half));
    cache.set("b", 10, page(3, half));
    expect(cache.get("a", 9)).toBeDefined();
    expect(cache.get("b", 9)).toEqual(page(3, half));
    cache.set("é", 10, page(4, half));
    expect(cache.get("a", 9)).toBeUndefined();
    expect(cache.get("b", 9)).toBeUndefined();
    expect(cache.get("é", 10)).toBeUndefined();
    cache.set("bad", 10, { ...page(1), complete: false });
    expect(cache.get("bad", 0)).toBeUndefined();
    for (let i = 0; i <= 1000; i++) cache.set(String(i), 10, page(i));
    expect(cache.get("0", 1)).toBeUndefined();
    expect(cache.get("1", 1)).toBeDefined();
  });
});
