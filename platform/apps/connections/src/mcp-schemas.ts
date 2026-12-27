import {
  MCP_NATIVE_OPERATION_KEY, knownSecrets, providerToolSlug, scrubJson,
  type CatalogToolkit, type ConnectionsProvider, type ToolSchema,
} from "@admetos/contracts";
import { argumentNamesMatch, portableSchema, record } from "@admetos/sdk/mcp-wire";
import { createLogger } from "@admetos/sdk/trace";
import type { Core } from "./service.js";

const log = createLogger("connections");
const TTL = 120_000;
const MAX_SCHEMA = 48 * 1024;
export const SCHEMA_DEADLINE_MS = 1500;
type Shapes = ReadonlyMap<string, Record<string, unknown>>;
type Entry = { expires: number; value: Promise<Shapes> };
// Provider metadata is shared only by callers of the same configured
// provider. Never cache connections, call arguments, results or grants.
let caches = new WeakMap<ConnectionsProvider, Map<string, Entry>>();

export function forgetSchemas(): void {
  caches = new WeakMap();
}

/** Only known catalog names and explicit argument keys can cross the
 * boundary. Unavailable or ambiguous shapes confer no usable tool. */
function reviewedShapes(toolkit: CatalogToolkit, source: ToolSchema[], values: readonly string[] = []): Shapes {
  const allowed = new Set(toolkit.tools.map(t => providerToolSlug(t.name)));
  const seen = new Set<string>();
  const secrets = knownSecrets(values);
  const accepted = new Map<string, Record<string, unknown>>();
  for (const { slug, inputSchema } of source) {
    if (!allowed.has(slug)) continue;
    if (seen.has(slug)) {
      accepted.delete(slug);
      continue;
    }
    seen.add(slug);
    if (!record(inputSchema) || inputSchema.type !== "object" || !record(inputSchema.properties)) continue;
    const fields = inputSchema.properties;
    if (Object.hasOwn(fields, MCP_NATIVE_OPERATION_KEY) ||
        !argumentNamesMatch(inputSchema, fields) || !portableSchema(inputSchema)) continue;
    const wire = JSON.stringify({ ...inputSchema, additionalProperties: false });
    if (new TextEncoder().encode(wire).length > MAX_SCHEMA || scrubJson(wire, secrets).count) continue;
    accepted.set(slug, JSON.parse(wire));
  }
  return accepted;
}

/** Coalesce cold reads by toolkit, even across simultaneous catalog
 * requests. A rejected lookup is evicted. A slow provider must not hold
 * a direct connector or an unrelated toolkit open indefinitely. */
export async function providerShapes(core: Core, toolkit: CatalogToolkit, timeout = AbortSignal.timeout(SCHEMA_DEADLINE_MS)): Promise<Shapes> {
  const provider = core.provider;
  if (!provider) return new Map();
  let cache = caches.get(provider);
  if (!cache) caches.set(provider, cache = new Map());
  const entry = cache.get(toolkit.slug);
  if (entry && entry.expires > core.now()) return entry.value.catch(() => new Map());
  if (timeout.aborted) return new Map();
  const value = (async () => {
    let stop: () => void = () => {};
    try {
      const aborted = new Promise<never>((_, reject) => {
        stop = () => reject(new Error("Schema lookup expired"));
        timeout.addEventListener("abort", stop, { once: true });
      });
      const rows = await Promise.race([aborted, provider.listTools(toolkit.slug, timeout)]);
      return reviewedShapes(toolkit, rows, core.secrets);
    } finally {
      timeout.removeEventListener("abort", stop);
    }
  })();
  const current = { expires: core.now() + TTL, value };
  cache.set(toolkit.slug, current);
  try {
    const result = await value;
    if (!result.size && cache.get(toolkit.slug) === current) cache.delete(toolkit.slug);
    return result;
  } catch {
    if (cache.get(toolkit.slug) === current) cache.delete(toolkit.slug);
    // An exception from a provider may contain secrets. Keep only the
    // catalog slug, which comes from the platform's static registry.
    log.warn("provider schema unavailable", { toolkit: toolkit.slug });
    return new Map();
  }
}
