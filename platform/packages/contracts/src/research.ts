import * as z from "zod";
import type { Scope } from "./scopes.js";
import { AgentId } from "./ids.js";

/**
 * Research and the tool catalog (ADR 0033, specs/research.md).
 *
 * One platform service answers web research (search, extract, entities,
 * asynchronous tasks) and calls read-only tools from an external catalog. It
 * speaks only these shapes; vendor JSON stays inside its adapters. Amounts are
 * integer micro-dollars, as in billing.
 */

/** The research service's manifest id, event namespace and first-party client. */
export const RESEARCH_APP = "research";

/** The audience a product's backend asks for to call research with its own machine token. */
export const RESEARCH_AUDIENCE = "urn:admetos:research";

export const RESEARCH_SCOPES = ["research:read", "research:run", "catalog:call"] as const satisfies readonly Scope[];
export type ResearchScope = (typeof RESEARCH_SCOPES)[number];

/** Whether scopes an app requests need the research audience. */
export function needsResearchAudience(scopes: readonly string[]): boolean {
  return scopes.some((s) => (RESEARCH_SCOPES as readonly string[]).includes(s));
}

// ---- results ---------------------------------------------------------------

export const ResearchUrl = z.string().url().max(2048);

/** One source: where it is and the passages that bear on the question. */
export const Citation = z.object({
  url: ResearchUrl,
  title: z.string().max(500).optional(),
  excerpts: z.array(z.string().max(4000)).max(10).default([]),
});
export type Citation = z.infer<typeof Citation>;

export const SearchHit = z.object({
  url: ResearchUrl,
  title: z.string().max(500).optional(),
  publishedAt: z.string().max(40).optional(),
  excerpts: z.array(z.string().max(4000)).max(20),
});
export type SearchHit = z.infer<typeof SearchHit>;

export const ExtractedPage = z.object({
  url: ResearchUrl,
  title: z.string().max(500).optional(),
  publishedAt: z.string().max(40).optional(),
  excerpts: z.array(z.string().max(8000)).max(20),
  content: z.string().max(200_000).optional(),
});
export type ExtractedPage = z.infer<typeof ExtractedPage>;

export const FoundEntity = z.object({
  name: z.string().max(300),
  url: ResearchUrl.optional(),
  description: z.string().max(2000).optional(),
});
export type FoundEntity = z.infer<typeof FoundEntity>;

export const Confidence = z.enum(["high", "medium", "low"]);

/** Why one field of a task's output says what it says. */
export const Basis = z.object({
  field: z.string().max(200),
  citations: z.array(Citation).max(20),
  reasoning: z.string().max(4000).optional(),
  confidence: Confidence.optional(),
});
export type Basis = z.infer<typeof Basis>;

export const RECEIPT_KINDS = ["search", "extract", "entities", "task", "catalog.call"] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

/** What was asked, of whom, what it cost and a hash of what came back. Never the content. */
export const ResearchReceipt = z.object({
  id: z.string().regex(/^rsr_[a-z0-9]{16,32}$/),
  at: z.string(),
  kind: z.enum(RECEIPT_KINDS),
  provider: z.string().max(40),
  providerRef: z.string().max(200).nullable(),
  costMicros: z.number().int().nonnegative(),
  resultHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  traceId: z.string().nullable(),
});
export type ResearchReceipt = z.infer<typeof ResearchReceipt>;

// ---- requests --------------------------------------------------------------

const AgentRef = AgentId;
const MaxCost = z.number().int().positive().max(100_000_000);

export const SEARCH_MODES = ["fast", "advanced"] as const;

export const SearchRequest = z.object({
  objective: z.string().min(1).max(5000),
  queries: z.array(z.string().min(1).max(200)).min(1).max(5),
  mode: z.enum(SEARCH_MODES).default("advanced"),
  maxResults: z.number().int().min(1).max(20).default(10),
  agentId: AgentRef.optional(),
  maxCostMicros: MaxCost.optional(),
});
export type SearchRequest = z.input<typeof SearchRequest>;

export const ExtractRequest = z.object({
  urls: z.array(ResearchUrl).min(1).max(10),
  objective: z.string().max(5000).optional(),
  fullContent: z.boolean().default(false),
  agentId: AgentRef.optional(),
  maxCostMicros: MaxCost.optional(),
});
export type ExtractRequest = z.input<typeof ExtractRequest>;

export const EntitiesRequest = z.object({
  entityType: z.enum(["companies", "people"]),
  objective: z.string().min(1).max(5000),
  limit: z.number().int().min(5).max(100).default(10),
  agentId: AgentRef.optional(),
  maxCostMicros: MaxCost.optional(),
});
export type EntitiesRequest = z.input<typeof EntitiesRequest>;

export const PROCESSORS = ["lite", "base", "core", "core2x", "pro", "ultra", "ultra2x", "ultra4x", "ultra8x"] as const;
export type Processor = (typeof PROCESSORS)[number];

/** A JSON Schema for the output, kept small: an object with at most 30 properties. */
export const OutputSchema = z
  .object({ type: z.literal("object"), properties: z.record(z.string(), z.unknown()) })
  .passthrough()
  .refine((s) => Object.keys(s.properties).length <= 30, "at most 30 output properties")
  .refine((s) => JSON.stringify(s).length <= 10_000, "output schema over 10 KB");

export const TaskRequest = z.object({
  input: z.union([z.string().min(1).max(15_000), z.record(z.string(), z.unknown())]),
  processor: z.enum(PROCESSORS).default("base"),
  outputSchema: OutputSchema.optional(),
  agentId: AgentRef.optional(),
  maxCostMicros: MaxCost.optional(),
});
export type TaskRequest = z.input<typeof TaskRequest>;

export const TASK_STATES = ["running", "completed", "failed"] as const;
export type TaskState = (typeof TASK_STATES)[number];

export const ResearchTask = z.object({
  id: z.string().regex(/^rtk_[a-z0-9]{16,32}$/),
  state: z.enum(TASK_STATES),
  processor: z.enum(PROCESSORS),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  output: z.unknown().optional(),
  basis: z.array(Basis).optional(),
  error: z.string().max(500).optional(),
  receipt: ResearchReceipt,
});
export type ResearchTask = z.infer<typeof ResearchTask>;

// ---- prices ----------------------------------------------------------------

/**
 * What one operation costs the wallet, at cost, in micro-dollars. A catalog
 * call costs what the catalog reports, never more than the call's ceiling.
 */
export const RESEARCH_PRICES = {
  "search.fast": 1_000,
  "search.advanced": 5_000,
  "extract.url": 1_000,
  entities: 5_000,
  "task.lite": 5_000,
  "task.base": 10_000,
  "task.core": 25_000,
  "task.core2x": 50_000,
  "task.pro": 100_000,
  "task.ultra": 300_000,
  "task.ultra2x": 600_000,
  "task.ultra4x": 1_200_000,
  "task.ultra8x": 2_400_000,
  /** The default ceiling of one catalog call when the caller names none. */
  "catalog.ceiling": 50_000,
} as const;
export type PriceKey = keyof typeof RESEARCH_PRICES;
export type ResearchPrices = Record<PriceKey, number>;

/** Prices with a deployment's overrides applied. Unknown keys and non-integers are ignored. */
export function researchPrices(overrides?: string | null): ResearchPrices {
  const prices: ResearchPrices = { ...RESEARCH_PRICES };
  if (!overrides) return prices;
  let parsed: unknown;
  try {
    parsed = JSON.parse(overrides);
  } catch {
    return prices;
  }
  if (!parsed || typeof parsed !== "object") return prices;
  for (const [k, v] of Object.entries(parsed)) {
    if (k in prices && Number.isSafeInteger(v) && (v as number) >= 0) prices[k as PriceKey] = v as number;
  }
  return prices;
}

/** The meter a billing line carries for each operation. */
export function researchMeter(kind: ReceiptKind, detail?: string): string {
  return detail ? `research.${kind}.${detail}` : `research.${kind}`;
}

// ---- the tool catalog ------------------------------------------------------

/** A catalog tool id: lowercase slug segments joined by `.` or `-`, never a path or a URL. */
export const CatalogToolId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}(\.[a-z0-9][a-z0-9_-]{0,63}){0,7}$/);

export const CATALOG_KINDS = ["routed", "data", "utility", "account", "action"] as const;
export const CatalogEntry = z.object({
  id: CatalogToolId,
  title: z.string().max(300),
  description: z.string().max(4000).optional(),
  provider: z.string().max(100).optional(),
  kind: z.enum(CATALOG_KINDS),
  ownAccount: z.boolean(),
  method: z.string().max(10),
  costMicros: z.number().int().nonnegative().nullable(),
  async: z.boolean(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
});
export type CatalogEntry = z.infer<typeof CatalogEntry>;

/** The catalog kinds that only read (ADR 0033, decision 5). */
export const READ_CATALOG_KINDS = ["routed", "data", "utility"] as const;

/** Why a catalog tool may not be called, or null when it may. */
export function catalogRefusal(entry: CatalogEntry): string | null {
  if (!(READ_CATALOG_KINDS as readonly string[]).includes(entry.kind)) return `${entry.kind} tools act on an account`;
  if (entry.ownAccount) return "the tool acts on a connected account";
  if (entry.method !== "GET" && entry.method !== "POST") return `${entry.method} is not a read`;
  return null;
}

export const CatalogSearchRequest = z.object({
  query: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(25).default(10),
});

export const CatalogCallRequest = z.object({
  tool: CatalogToolId,
  arguments: z.record(z.string(), z.unknown()).default({}),
  agentId: AgentRef.optional(),
  maxCostMicros: MaxCost.optional(),
});
export type CatalogCallRequest = z.input<typeof CatalogCallRequest>;

// ---- events ----------------------------------------------------------------

export const RESEARCH_EVENT_TYPES = ["com.admetos.research.task.completed", "com.admetos.research.task.failed"] as const;

/** A finished task as the bus carries it: ids and numbers, never the output. */
export const ResearchTaskEventData = z.object({
  taskId: z.string(),
  app: z.string(),
  agentId: AgentRef.nullable(),
  processor: z.enum(PROCESSORS),
  state: z.enum(["completed", "failed"]),
  receiptId: z.string(),
  costMicros: z.number().int().nonnegative(),
});
export type ResearchTaskEventData = z.infer<typeof ResearchTaskEventData>;

// ---- errors ----------------------------------------------------------------

export const RESEARCH_ERRORS = [
  "invalid_request",
  "unauthorized",
  "forbidden",
  "rate_limited",
  "provider_unconfigured",
  "provider_failed",
  "url_not_allowed",
  "catalog_tool_not_allowed",
  "catalog_tool_unknown",
  "over_cost_ceiling",
  "insufficient_funds",
  "budget_exceeded",
  "not_found",
] as const;
export type ResearchErrorCode = (typeof RESEARCH_ERRORS)[number];
