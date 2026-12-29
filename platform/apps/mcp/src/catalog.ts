import type { CheckDefinition } from "./definitions.js";
import { IDEMPOTENCY_KEY, NATIVE_OPERATION_KEY } from "./operations.js";
import { MCP_TOOL_SCOPES_META, MCP_ACCESS_KEY_CLIENT, MCP_AUDIENCE, mcpChangeTools, mcpDefinitionDigest, mcpDigest, RETURNS_CREDENTIAL_META, ToolName, knownSecrets, scrubJson, type ToolPolicyDeclaration } from "@admetos/contracts";
import { DownstreamError, walkProductListing, type DownstreamSession } from "./downstream.js";
import type { CatalogApp } from "./gateway.js";
import { MAX_PRODUCT_LIST_BYTES as MAX_LIST_BYTES, MAX_PRODUCT_TOOL_BYTES as MAX_TOOL_BYTES, portableSchema, record } from "@admetos/sdk/mcp-wire";

export type MetadataCache = "credential" | "token" | "off";
/** Internal gateway selection. A field in a directory response cannot
 * introduce this constraint, partition or request shape. */
export const ONLY_READS = Symbol("onlyReads");

/** Input must be the exact signature-verified claims from a successful
 * key redemption. Keep every field except issuance times and nonce.
 * New claims automatically partition metadata. Never use this key to
 * share a session, a token, a policy decision or a result. */
export function credentialMetadata(claims: Record<string, unknown>) {
  if (claims.client_id !== MCP_ACCESS_KEY_CLIENT || claims.aud !== MCP_AUDIENCE || !claims.sub || !claims.iss ||
      !record(claims.org) || !claims.org.id || !claims.scope || !claims.key || typeof claims.key !== "string" ||
      claims.act || claims.agent || typeof claims.jti !== "string" || !Number.isSafeInteger(claims.iat) ||
      !Number.isSafeInteger(claims.exp)) return;
  const { iat: _issued, exp: _until, jti: _nonce, ...identity } = claims;
  return mcpDigest(["admetos.key-metadata/v1", identity]);
}

/** The same subject can still have different reviewed
 * grants. Include the complete current directory projection. */
export function credentialListingKey(identity: string, app: CatalogApp) {
  return mcpDigest(["admetos.list-metadata/v1", identity, app.id, app.mcp, app.protocolVersion, app.scopes, app.tools,
    !!app.requireChangeReview, app.changeApproval ?? null, ...(app.inputLimits ? [app.inputLimits] : [])]);
}

export type Tool = Record<string, unknown> & { name: string };
const MAX_CONCURRENT_LOADS = 64;
const MAX_CACHE_BYTES = 12 * 1024 * 1024;
// Independent of the LRU. Count compressed responses after decompression,
// before decoding. Keep charges through all pages, including discarded
// metadata. One full six-product wave can carry 2 MiB per app plus framing.
const ACTIVE_LIST_BYTES = 16 * 1024 * 1024;
export const DISCOVERY_BUDGET = 12 * 1024 * 1024;
export const LIST_PAGE_BUDGET = 2 * 1024 * 1024;
const sizes = new WeakMap<Tool, number>();

// Charge the wire size with a floor per tool. Small entries still allocate
// JS objects and search terms. This is an admission weight, not a heap measurement.
export const weight = (tool: Tool) => Math.max(1024, sizes.get(tool) ?? MAX_TOOL_BYTES);
type Listing = { tools: Tool[]; bytes: number };

// One object per federated request, never shared between callers. Count
// admission attempts separately from completed, visible product listings.
export interface ListingCounts {
  hits: number; joined: number; loads: number; busy: number;
  received?: number; pressure?: number;
}

// A scheduling hint covers the gap before an exact static listing can
// appear in the metadata cache. Keep no pending request, response, token,
// ticket decision or waiter. A miss here still needs fresh authority.
// The real listing cache below is the only component that can supply data.
export function earlyListingHints(now = Date.now, limit = MAX_CONCURRENT_LOADS) {
  const active = new Map<string, { end: number }>();
  return function start(partition: string, names: readonly string[], end: number) {
    const time = now();
    if (time >= end) return;
    const key = JSON.stringify([partition, ...[...names].sort()]);
    const previous = active.get(key);
    if (previous && previous.end > time) return;
    if (active.size >= limit) {
      for (const [k, entry] of active) if (entry.end <= time) active.delete(k);
      if (active.size >= limit) return;
    }
    const entry = { end };
    active.set(key, entry);
    return () => {
      // A late finally must never release a newer inspection.
      if (active.get(key) === entry) active.delete(key);
    };
  };
}

/** A bounded LRU of immutable discovery data. Only metadata reads for the
 * same authorization context share a flight. No tool execution or decision
 * is deduplicated here. Rejections are removed even when a consumer leaves. */
export function listingCache(now: () => number, ttl: number, maxBytes = MAX_CACHE_BYTES, maxActive = ACTIVE_LIST_BYTES) {
  const recent = new Map<string, Listing & { expires: number; partition?: string }>();
  // Conservative scheduling index. Each reference belongs to one live
  // listing or one in-flight load. Store no second copy of tool metadata.
  // An eviction can keep a hint warm until the newest expiry. At worst
  // that chooses separate discovery. A hint never supplies cached data.
  const partitions = new Map<string, { references: number; loading: number; latest: number }>();
  const pending = new Map<string, Promise<Listing>>();
  let bytes = 0;
  let activeBytes = 0;
  function release(partition: string) {
    if (--partitions.get(partition)!.references === 0) partitions.delete(partition);
  }
  function forget(key: string) {
    const old = recent.get(key);
    if (old) bytes -= old.bytes;
    if (old?.partition) release(old.partition);
    recent.delete(key);
  }
  function lookup(key: string, counts?: ListingCounts) {
    const hit = recent.get(key);
    if (!hit) return;
    if (!(hit.expires > now())) {
      forget(key);
      return;
    }
    recent.delete(key);
    recent.set(key, hit);
    if (counts) counts.hits++;
    return hit.tools;
  }
  return {
    forget,
    lookup,
    mayReuse(partition: string) {
      const hint = partitions.get(partition);
      return !!hint && (hint.loading > 0 || hint.latest > now());
    },
    /** A scheduling hint only. Do not extend lifetime or return any data.
     * load still checks the deadline and current visibility independently. */
    fresh(key: string) {
      const listing = recent.get(key);
      return !!listing && listing.expires > now();
    },
    async load(key: string, start: (charge: (bytes: number) => void) => Promise<Listing>, counts?: ListingCounts, retain = true,
      partition?: string) {
      const hit = retain && lookup(key, counts);
      if (hit) return hit;
      const inflight = pending.get(key);
      if (inflight) {
        if (counts) counts.joined++;
        return (await inflight).tools;
      }
      if (pending.size >= MAX_CONCURRENT_LOADS) {
        if (counts) counts.busy++;
        throw new DownstreamError("catalog busy");
      }
      if (counts) counts.loads++;
      let held = 0;
      let closed = false;
      const charge = (n: number) => {
        if (closed || !Number.isSafeInteger(n) || n < 0) throw new DownstreamError("inactive listing");
        if (n > maxActive - activeBytes) {
          if (counts) counts.pressure = (counts.pressure ?? 0) + 1;
          throw new DownstreamError("catalog byte limit");
        }
        held += n;
        activeBytes += n;
        if (counts) counts.received = (counts.received ?? 0) + n;
      };
      const hint = partition && retain && ttl > 0
        ? partitions.get(partition) ?? { references: 0, loading: 0, latest: 0 } : undefined;
      if (hint && partition) {
        hint.references++;
        hint.loading++;
        partitions.set(partition, hint);
      }
      try {
        const flight = start(charge);
        pending.set(key, flight);
        const listing = await flight;
        if (retain && ttl > 0 && listing.bytes <= maxBytes) {
          while (recent.size >= 1000 || (recent.size && bytes + listing.bytes > maxBytes)) {
            forget(recent.keys().next().value!);
          }
          const expires = now() + ttl;
          if (hint) {
            hint.references++;
            hint.latest = Math.max(hint.latest, expires);
          }
          recent.set(key, { ...listing, expires, partition: hint ? partition : undefined });
          bytes += listing.bytes;
        }
        return listing.tools;
      } finally {
        if (hint && partition) {
          hint.loading--;
          release(partition);
        }
        closed = true;
        activeBytes -= held;
        pending.delete(key);
      }
    },
  };
}

/** Do not expose arbitrary product-specific client directives or cause
 * third-party schema extensions to mirror private arguments into headers.
 * Invalidate a tool if scrubbing would silently rewrite its schema. */
function safeTool(v: unknown, held: Set<string>, secrets: ReturnType<typeof knownSecrets>) {
  if (!record(v) || !ToolName.safeParse(v.name).success || typeof v.name !== "string") return;
  if (!record(v.inputSchema) || v.inputSchema.type !== "object") return;
  if (record(v.inputSchema.properties) && Object.hasOwn(v.inputSchema.properties, NATIVE_OPERATION_KEY)) return;
  if (v._meta !== undefined && !record(v._meta)) return;
  const scopes = record(v._meta) ? v._meta[MCP_TOOL_SCOPES_META] : undefined;
  if (scopes !== undefined && (!Array.isArray(scopes) || !scopes.every((s) => typeof s === "string" && held.has(s)))) return;
  const tool: Tool = {
    name: v.name,
    ...(typeof v.title === "string" ? { title: v.title.slice(0, 200) } : {}),
    ...(typeof v.description === "string" ? { description: v.description.slice(0, 4096) } : {}),
    inputSchema: v.inputSchema,
    ...(record(v.outputSchema) ? { outputSchema: v.outputSchema } : {}),
    ...(scopes ? { _meta: { [MCP_TOOL_SCOPES_META]: scopes } } : {}),
  };
  const json = JSON.stringify(tool);
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > MAX_TOOL_BYTES || !portableSchema(tool.inputSchema) ||
    (tool.outputSchema && !portableSchema(tool.outputSchema)) || scrubJson(json, secrets).count) return;
  sizes.set(tool, bytes);
  return { tool, bytes };
}

// Only conditional actions require the complete native definition. Keep
// this value out of the agent-facing, sanitized metadata and caches.
const definitions = new WeakMap<Tool, string>();
export function liveDefinition(tool: Tool) { return definitions.get(tool); }

/** Fail an inconsistent listing as a unit. Never retain a prefix of it. */
export async function loadListing(
  session: DownstreamSession, app: CatalogApp, auth: { scope: string; secret: string }, token: string, signal: AbortSignal, charge?: (bytes: number) => void,
  verify?: CheckDefinition, changeName?: string,
): Promise<Listing> {
  const held = new Set(auth.scope.split(/\s+/).filter((s) => app.scopes.includes(s)));
  const known = knownSecrets([token, auth.secret]);
  const tools: Tool[] = [];
  let bytes = 0;
  const exact = changeName && mcpChangeTools(app, changeName);
  if (changeName && !exact) throw new DownstreamError("unavailable change");
  await walkProductListing(session, signal, async item => {
    if (exact && (!record(item) || !exact.some(tool => tool.name === item.name))) throw new DownstreamError("unexpected change listing");
    const verified = await verify?.(item);
    const safe = safeTool(item, held, known);
    if (!safe) return;
    bytes += safe.bytes;
    if (bytes > MAX_LIST_BYTES) throw new DownstreamError("tool listing too large");
    if (changeName === safe.tool.name && record(item)) definitions.set(safe.tool, verified ?? await mcpDefinitionDigest(item));
    tools.push(safe.tool);
  }, charge);
  return { tools, bytes: tools.reduce((n, tool) => n + weight(tool), 0) };
}

export function accessible(app: CatalogApp, name: string) {
  return app.restricted !== true || !!app.tools?.some((t) => t.name === name);
}

/** Hint authority is the approved installation. The live tool can provide
 * text and schemas, never mark an unreviewed mutation read-only. */
export function present(tool: Tool, declaration?: ToolPolicyDeclaration, enterprise = false): Tool {
  const effect = declaration?.effect ?? "destructive";
  const read = effect === "read";
  const external = effect === "external";
  let inputSchema = tool.inputSchema;
  if (enterprise && !read && record(inputSchema)) {
    const properties = record(inputSchema.properties) ? inputSchema.properties : {};
    const required = Array.isArray(inputSchema.required) ? inputSchema.required : [];
    const key = Object.hasOwn(properties, "idempotencyKey") ? "idempotencyKey" : NATIVE_OPERATION_KEY;
    const field = { type: "string", pattern: IDEMPOTENCY_KEY.source, description: "One stable key per intended operation. Do not retry an unresolved write." };
    inputSchema = { ...inputSchema, properties: { ...properties, [key]: properties[key] ?? field }, required: [...new Set([...required, key])] };
  }
  const marker = declaration?.credential
    ? { _meta: { ...(record(tool._meta) ? tool._meta : {}), [RETURNS_CREDENTIAL_META]: true } }
    : {};
  return { ...tool, inputSchema, ...marker, annotations: {
    readOnlyHint: read,
    destructiveHint: !read && (effect === "destructive" || external || !!declaration?.irreversible),
    idempotentHint: false,
    openWorldHint: !declaration || external || declaration.output !== "trusted",
  } };
}

/** Bound products in flight. Preserve input order independently of
 * response timing. A single absolute deadline covers the whole fan-out. */
export async function parallelMap<T, R>(items: readonly T[], concurrency: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      output[index] = await run(items[index]!, index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, concurrency)) }, worker));
  return output;
}

/** All waiters can leave at their own deadlines, even when a test adapter
 * or an unresponsive dependency doesn't honor AbortSignal itself. */
export function withDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DownstreamError("timed out"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    const remove = () => signal.removeEventListener("abort", abort);
    work.then((value) => { remove(); resolve(value); }, (err) => { remove(); reject(err); });
  });
}
