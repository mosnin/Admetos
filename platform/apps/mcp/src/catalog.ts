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
