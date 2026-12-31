import { acceptableOrigin, mcpMount } from "@admetos/contracts";
import { VIEW_MODES } from "./search-view.js";
import { metadataSetting } from "./metadata-policy.js";
import { gatewayLimits } from "./limits.js";
import { serviceFetch } from "./routes.js";

// This is the closed set of fixed inputs to gateway composition.
// Tracing is configured for each request. Dynamic product services
// contribute their own identity check from the reviewed routing table.
const required = ["ISSUER", "MCP_CLIENT_ID", "MCP_CLIENT_SECRET"] as const;
const settings = [
  "MCP_PROFILE", "MCP_BATCH_DISCOVERY", "MCP_GROUP_GRANTS", "MCP_TICKET_TOOLS", "MCP_DIRECTORY_ENCODING", "MCP_METADATA_CACHE", "MCP_SEARCH_VIEW", "MCP_ROUTES", "MCP_BROWSER_ORIGINS",
  "PUBLIC_ORIGIN", "POLICY_URL", "MCP_POLICY_TRANSPORT", "EVENTS_URL", "POLICY_SECRET", "RATE_LIMITS",
] as const;
const bindings = ["MCP_ACCOUNTS", "MCP_EVENTS", "MCP_PROOFS", "RATE_LIMITER", "HELD_CALLS", "JOURNAL", "TAINT", "OPERATIONS", "METERS"] as const;
const inputs = [...required, ...settings, ...bindings, "MCP_POLICY"] as const;
export type Deployment = Record<typeof required[number], string> &
  Partial<Record<typeof settings[number], string>> & Partial<Record<typeof bindings[number] | "MCP_POLICY", unknown>>;

/** Keep a single successfully composed runtime per isolate. Never build a
 * string, hash or log entry containing credentials. Compare scalar values
 * and the identity of each bound service and store, including optional
 * bindings that appear or disappear. A new environment always starts cold.
 * Reject an invalid replacement before returning any previous runtime. */
export function deploymentCache<T extends Deployment, R extends { bindingsCurrent?: (env: object) => boolean }>(
  compose: (env: T) => R,
): (env: T) => R {
  let cached: { env: T; values: unknown[]; runtime: R } | undefined;
  function matches(env: T, values: unknown[]) {
    for (let i = 0; i < inputs.length; i++) {
      if (env[inputs[i]!] !== values[i]) return false;
    }
    return true;
  }
  return env => {
    if (cached?.env === env && matches(env, cached.values) && (cached.runtime.bindingsCurrent?.(env) ?? true)) {
      return cached.runtime;
    }
    cached = undefined;
    const values = inputs.map(name => env[name]);
    const runtime = compose(env);
    cached = { env, values, runtime };
    return runtime;
  };
}

/** A closed set of exact origins. Ambient web origins need a separate
 * decision from OAuth redirect registration or an installed product. */
export function browserOrigins(raw: string | undefined): ReadonlySet<string> {
  const invalid = () => new Error("Invalid MCP_BROWSER_ORIGINS");
  if (raw === undefined) return new Set();
  if (typeof raw !== "string" || raw.length > 16 * 1024) throw invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw invalid(); }
  if (!Array.isArray(parsed) || parsed.length > 128) throw invalid();
  const result = new Set<string>();
  for (const value of parsed) {
    if (typeof value !== "string" || !value.startsWith("https://") || !acceptableOrigin(value) || result.has(value)) throw invalid();
    result.add(value);
  }
  return result;
}

// Both switches must agree. Never route a private credential to the
// network when a service binding has disappeared, or silently select an
// unexpected binding in a deployment configured for HTTPS.
function privatePolicy(env: Deployment) {
  const mode = env.MCP_POLICY_TRANSPORT;
  if (mode === undefined || mode === "https") {
    if (env.MCP_POLICY !== undefined) throw new Error("Unexpected MCP_POLICY binding");
    return false;
  }
  if (mode !== "service") throw new Error("Invalid MCP_POLICY_TRANSPORT");
  if (env.MCP_PROFILE === "development" || env.POLICY_SECRET !== undefined) throw new Error("Private policy requires enterprise");
  const port = env.MCP_POLICY as { fetch?: unknown } | undefined;
  if (!port || typeof port.fetch !== "function" || port === env.MCP_ACCOUNTS || port === env.MCP_EVENTS) {
    throw new Error("Invalid MCP_POLICY binding");
  }
  return true;
}

/** Use only after enterprise() has validated the configured HTTPS base.
 * Decisions, approvals and console lookups share this exact transport. */
export function policyFetch(env: Deployment, outbound: typeof fetch): typeof fetch {
  return privatePolicy(env) ? serviceFetch(env.POLICY_URL!, env.MCP_POLICY) : outbound;
}

/** Validate on isolate initialization. Fail before any outbound requests.
 * Never quote a binding's value in a diagnostic. */
export function enterprise(env: Deployment) {
  for (const name of required) {
    if (!env[name]?.trim()) throw new Error("Missing binding " + name);
  }
  if (env.MCP_SEARCH_VIEW !== undefined && !VIEW_MODES.some(mode => mode === env.MCP_SEARCH_VIEW)) throw new Error("Invalid MCP_SEARCH_VIEW");
  if (env.MCP_GROUP_GRANTS !== undefined && !["separate", "private-reads"].includes(env.MCP_GROUP_GRANTS)) {
    throw new Error("Invalid MCP_GROUP_GRANTS");
  }
  if (env.MCP_DIRECTORY_ENCODING !== undefined && !["json", "compact"].includes(env.MCP_DIRECTORY_ENCODING)) {
    throw new Error("Invalid MCP_DIRECTORY_ENCODING");
  }
  if (env.MCP_TICKET_TOOLS !== undefined && !["standard", "guarded"].includes(env.MCP_TICKET_TOOLS)) {
    throw new Error("Invalid MCP_TICKET_TOOLS");
  }
  privatePolicy(env);
  const metadata = metadataSetting(env.MCP_METADATA_CACHE);
  if (env.MCP_PROFILE === "development") {
    if (typeof metadata === "object") throw new Error("Scoped metadata requires enterprise");
    if (env.MCP_DIRECTORY_ENCODING === "compact") throw new Error("Compact directories require enterprise");
    if (env.MCP_TICKET_TOOLS === "guarded") throw new Error("Guarded ticket menus require enterprise");
    if (env.MCP_GROUP_GRANTS === "private-reads") throw new Error("Grouped issuance requires enterprise");
    return false;
  }
  if (env.MCP_PROFILE !== undefined && env.MCP_PROFILE !== "enterprise") throw new Error("Unknown MCP_PROFILE");
  if (env.MCP_BATCH_DISCOVERY !== undefined && !["on", "off", "private-reads"].includes(env.MCP_BATCH_DISCOVERY)) throw new Error("Invalid MCP_BATCH_DISCOVERY");
  browserOrigins(env.MCP_BROWSER_ORIGINS);
  if (env.POLICY_SECRET !== undefined) throw new Error("Development policy credentials are disabled");
  for (const name of [...bindings, "MCP_ROUTES"] as const) {
    if (!env[name]) throw new Error("Missing binding " + name);
  }
  for (const name of ["ISSUER", "PUBLIC_ORIGIN", "EVENTS_URL", "POLICY_URL"] as const) {
    try {
      const value = env[name];
      if (!value || !value.startsWith("https://") || mcpMount(value).base !== value.replace(/\/+$/, "")) throw new Error();
    } catch {
      throw new Error("Invalid HTTPS base for " + name);
    }
  }
  try {
    gatewayLimits(env.RATE_LIMITS);
  } catch {
    throw new Error("Invalid RATE_LIMITS");
  }
  return true;
}
