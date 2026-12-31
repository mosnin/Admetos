/**
 * Optional synchronous maintenance tool. Use a worker with Node's crypto
 * module and random access to a sealed, ordered snapshot. Never use on
 * the request path. No file, permission or network lookup is implicit.
 */
import { createHash } from "node:crypto";
import { positive, sampleCopy, type RangeSample } from "./range-map.js";
import { capacityIndex } from "./range-peak.js";
import { reuse, type RangeLoadIndex } from "./range-reuse.js";

export interface RangePageSource {
  /** Power of two through 65,536. Default 4,096. At most 2^20 pages. */
  readonly pageSize?: number;
  /** Number of previously verified pages to retain. Zero disables caching.
   * Defaults to at most 1,024 pages and 8 MiB of numeric payload. The maximum is 8,192 pages and 32 MiB. */
  readonly cachePages?: number;
  /** Positive safe integer weights at [start, start + count) in address
   * order. Return exactly count entries. A buffer can be reused after return. */
  read(start: number, count: number): ArrayLike<number>;
}

export interface RangePageStats {
  readonly pageSize: number;
  readonly pages: number;
  /** Cumulative totals and local SHA-256 checksums, excluding object overhead. */
  readonly directoryBytes: number;
  readonly cacheLimitBytes: number;
  readonly cachedBytes: number;
  readonly cachedPages: number;
  readonly hits: number;
  /** Successful verified reads after the initial scan. */
  readonly rereads: number;
  readonly failed: boolean;
}

export interface PagedRangeIndex extends RangeLoadIndex {
  stats(): RangePageStats;
}

function lastWithin(sums: Float64Array, target: number) {
  let a = 0, b = sums.length;
  while (a < b) {
    const i = (a+b) >>> 1;
    if (sums[i]! <= target) a = i+1;
    else b = i;
  }
  return a-1;
}

/**
 * Index dense, non-repeating weights. One sequential validation pass builds
 * page prices and checksums. Queries fetch only selected pages. A failed
 * read or mismatch invalidates the index. A cache hit uses the original page.
 * This checks consistency with the first pass. It cannot prove the snapshot's
 * provenance, completeness, freshness or key order.
 */
export function indexRangePages(control: RangeSample, source: RangePageSource): PagedRangeIndex {
  const sample = sampleCopy(control);
  const { records, units } = sample;
  const { pageSize = 4096 } = source;
  if (!positive(pageSize) || pageSize > 65_536 || (pageSize & (pageSize-1)) || records > pageSize * 2**20) {
    throw new RangeError("Invalid page size or excessive page count");
  }
  const pages = Math.ceil(records/pageSize);
  const { cachePages = Math.min(1024, (2**20)/pageSize) } = source;
  if (!Number.isSafeInteger(cachePages) || cachePages < 0 || cachePages > Math.min(8192, (2**22)/pageSize)) {
    throw new RangeError("Invalid page cache limit");
  }
  const read = source.read.bind(source);
  const sums = new Float64Array(pages+1);
  const tags = new Uint8Array(32*pages);
  const cache = new Map<number, Float64Array>();
  let largest = 0, runs = 0, last = 0, hits = 0, rereads = 0, cachedBytes = 0;
  let failed = false, active = false;

  function scan(i: number, first: boolean) {
    const start = i * pageSize, count = Math.min(records-start, pageSize);
    const data = read(start, count);
    if (!data || data.length !== count) throw new RangeError("Incomplete weight page");
    const block = new Float64Array(count);
    let total = sums[i]!;
    for (let j=0; j<count; j++) {
      const weight = data[j]!;
      if (!positive(weight) || weight > units-total) throw new RangeError("Invalid weight page");
      if (first) {
        if (weight !== last) runs++;
        last = weight;
        if (weight > largest) largest = weight;
      }
      block[j] = total += weight;
    }
    // Private numeric bytes never cross a runtime boundary. Including the
    // original starting total binds the order as well as each weight.
    const digest = createHash("sha256").update(block).digest();
    const at = i * 32;
    if (first) {
      sums[i+1] = total;
      tags.set(digest, at);
    } else {
      if (!digest.equals(tags.subarray(at,at+32))) throw new RangeError("Weight page changed");
      rereads++;
    }
    return block;
  }
  for (let i=0; i<pages; i++) scan(i, true);
  if (sums[pages] !== units) throw new RangeError("Incomplete page totals");

  function page(i: number) {
    const known = cache.get(i);
    if (known) {
      hits++;
      cache.delete(i);
      cache.set(i, known);
      return known;
    }
    let block: Float64Array;
    try {
      block = scan(i, false);
    } catch (error) {
      failed = true;
      cache.clear();
      cachedBytes = 0;
      throw error;
    }
    if (!cachePages) return block;
    if (cache.size === cachePages) {
      const oldest = cache.keys().next().value!;
      cachedBytes -= cache.get(oldest)!.byteLength;
      cache.delete(oldest);
    }
    cache.set(i, block);
    cachedBytes += block.byteLength;
    return block;
  }

  function weightAt(rank: number) {
    const i = Math.floor(rank/pageSize), offset = rank%pageSize;
    const row = page(i);
    return row[offset]! - (offset ? row[offset-1]! : sums[i]!);
  }
  function unitsBefore(rank: number) {
    const i = Math.floor(rank/pageSize), offset = rank%pageSize;
    if (rank === records) return units;
    return offset ? page(i)[offset-1]! : sums[i]!;
  }
  function through(limit: number) {
    if (limit === units) return { records, units };
    const i = lastWithin(sums, limit);
    if (limit === sums[i]) return { records: i*pageSize, units: limit };
    const row = page(i);
    const j = lastWithin(row, limit);
    return { records: i*pageSize + j+1, units: j < 0 ? sums[i]! : row[j]! };
  }
  function query<T>(evaluate: () => T): T {
    if (failed || active) throw new Error("Range page index unavailable");
    active = true;
    try { return evaluate(); }
    finally { active = false; }
  }
  const index = reuse(sample, capacityIndex(sample, runs, largest, weightAt, unitsBefore, through));
  return Object.freeze<PagedRangeIndex>({
    ...index,
    minimizePeak(k) { return query(() => index.minimizePeak(k)); },
    planGrowth(input) { return query(() => index.planGrowth(input)); },
    stats() {
      return Object.freeze({ pageSize, pages, directoryBytes: sums.byteLength + tags.byteLength,
        cacheLimitBytes: cachePages * pageSize * 8, cachedBytes, cachedPages: cache.size, hits, rereads, failed });
    },
  });
}
