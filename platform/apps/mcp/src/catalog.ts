import { catalogPageDigest, type CatalogSelection, type CatalogObservation } from "@admetos/contracts";

/** Keep page boundaries after scope filtering. An assembled list is not an atomic downstream observation. */
export interface AppListing {
  tools: (Record<string, unknown> & { name: string })[];
  ends: number[];
  complete: boolean;
}

/** Only certify membership of the selected names in one response. This may be a cached response. */
export async function observePage(listing: AppListing, selection: CatalogSelection): Promise<CatalogObservation | undefined> {
  if (!listing.complete) return;
  const needed = new Set(selection.names);
  const selected: AppListing["tools"] = [];
  let firstPage: number | undefined;
  let start = 0;
  for (const end of listing.ends) {
    for (let i = start; i < end; i++) {
      const tool = listing.tools[i]!;
      if (!needed.has(tool.name)) continue;
      firstPage ??= start;
      if (firstPage !== start || selected.some((entry) => entry.name === tool.name)) return;
      selected.push(tool);
    }
    start = end;
  }
  if (selected.length !== needed.size) return;
  try {
    return { ...selection, digest: await catalogPageDigest(selection.appId, selected) };
  } catch {
    return;
  }
}

/**
 * Per workspace traversal in one request. Directory-only reads and explicit
 * product lookups stay independent of the number of other products.
 */
export const DIRECTORY_LIMITS = {
  concurrent: 6, products: 512, tools: 16_384, perProduct: 4_096,
  productBytes: 4 * 1024 * 1024, workspaceBytes: 8 * 1024 * 1024, cacheBytes: 8 * 1024 * 1024,
} as const;
export interface MeasuredListing extends AppListing {
  /** UTF-8 bytes of re-encoded page results, including entries hidden by scope. */
  bytes: number;
}

/** Retain at most one listing per key. Concurrent loads can finish in either order. */
export function listingCache() {
  const entries = new Map<string, { expires: number; listing: MeasuredListing; size: number }>();
  let bytes = 0;
  function remove(key: string) {
    const entry = entries.get(key);
    if (entry) {
      bytes -= entry.size;
      entries.delete(key);
    }
  }
  return {
    get(key: string, now: number) {
      const entry = entries.get(key);
      if (!entry || entry.expires > now) return entry?.listing;
      remove(key);
      return undefined;
    },
    set(key: string, expires: number, listing: MeasuredListing) {
      const size = listing.bytes + new TextEncoder().encode(key).length;
      remove(key);
      if (!listing.complete || size > DIRECTORY_LIMITS.cacheBytes) return;
      while (entries.size >= 1_000 || bytes + size > DIRECTORY_LIMITS.cacheBytes) {
        remove(entries.keys().next().value!);
      }
      entries.set(key, { expires, listing, size });
      bytes += size;
    },
  };
}

/** Preserve input order across lanes. Never present a cut-off traversal as a complete workspace. */
export async function loadDirectory<T>(
  apps: readonly T[], signal: AbortSignal, load: (app: T, signal: AbortSignal) => Promise<MeasuredListing | undefined>,
): Promise<(MeasuredListing | undefined)[] | undefined> {
  const { products, concurrent, workspaceBytes, tools } = DIRECTORY_LIMITS;
  if (apps.length > products || signal.aborted) return;
  const result: (MeasuredListing | undefined)[] = new Array(apps.length);
  let next = 0, total = 0, count = 0;
  const over = () => total > workspaceBytes || count > tools || signal.aborted;
  async function lane() {
    while (next < apps.length && !over()) {
      const i = next++;
      const listing = await load(apps[i]!, signal);
      total += listing?.bytes ?? 0;
      count += listing?.tools.length ?? 0;
      result[i] = listing;
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrent, apps.length) }, lane));
  if (!over()) return result;
}
