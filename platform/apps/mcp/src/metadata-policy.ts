import { Slug } from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import type { ProductRoutes } from "./routes.js";

type Partition = "token" | "credential";
type Selection = { partition: Partition; products: readonly string[]; v: 1 };
export type MetadataCache = Partition | "off" | Selection;

function invalid(): never { throw Error("Invalid MCP_METADATA_CACHE"); }

function selection(value: unknown): Selection {
  if (!record(value) || Object.keys(value).length !== 3 || value.v !== 1 ||
      (value.partition !== "token" && value.partition !== "credential") ||
      !Array.isArray(value.products) || value.products.length > 128) invalid();
  let last = "";
  const products: string[] = [];
  for (const app of value.products) {
    if (!Slug.safeParse(app).success || app === "admetos" || app <= last) invalid();
    products.push(app);
    last = app;
  }
  const parsed = { partition: value.partition, products, v: 1 } as const;
  // The only admitted variable text is ASCII slugs.
  if (JSON.stringify(parsed).length > 4096) invalid();
  return parsed;
}

/** Use the closed existing setting. An earlier gateway rejects an
 * unfamiliar value instead of silently retaining unapproved listings. */
export function metadataSetting(raw?: string): MetadataCache {
  if (raw === undefined) return "token";
  if (raw === "token" || raw === "credential" || raw === "off") return raw;
  if (typeof raw !== "string" || raw.length > 4096) invalid();
  let value: unknown;
  try { value = JSON.parse(raw); } catch { invalid(); }
  const parsed = selection(value);
  if (JSON.stringify(parsed) !== raw) invalid();
  return parsed;
}

/** Only trust active, definition-reviewed private routes. The approval
 * permits caching a description, never a caller decision or a result.
 * Capture an immutable selection before requests start. */
export function metadataPolicy(value: MetadataCache | undefined, enterprise?: boolean, routes?: ProductRoutes) {
  if (value === undefined || typeof value === "string") {
    if (value !== undefined && value !== "token" && value !== "credential" && value !== "off") invalid();
    return { scoped: false, partition: value ?? "token", requiresFresh: (_app: string) => false };
  }
  if (!enterprise || !routes?.cacheEligible) invalid();
  const { partition, products } = selection(value);
  const approved = new Set(products);
  for (const app of approved) if (!routes.cacheEligible(app)) invalid();
  return { scoped: true, partition: approved.size ? partition : "off", requiresFresh: (app: string) => !approved.has(app) };
}
