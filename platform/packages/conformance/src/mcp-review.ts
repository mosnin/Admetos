import {
  nativeMcpName, MCP_NATIVE_OPERATION_KEY, MCP_TOOL_SCOPES_META, MCP_SCOPES, MCP_STATELESS_VERSION,
  canonicalJson, declaredArguments, mcpBinding, mcpDigest, mcpDefinitionDigest, mcpServiceRoute, mcpScopesMatch, toolChanges, type AppManifest, type McpToolDefinition,
} from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk/manifest";
import { checkWebhookEndpoint } from "@admetos/sdk/ssrf";
import { argumentNamesMatch, MAX_PRODUCT_LIST_BYTES, MAX_PRODUCT_TOOL_BYTES, parseJson, portableSchema, record } from "@admetos/sdk/mcp-wire";

const bytes = (s: string) => new TextEncoder().encode(s).byteLength;

/** @internal Use only after validating a complete unique listing. One
 * canonical identity spans CI, signed discovery and the release record. */
export function reviewedListingDigest(tools: readonly Record<string, unknown>[]) {
  return mcpDigest([...tools].sort((a,b) => {
    const x = a.name as string, y = b.name as string;
    return x < y ? -1 : x > y ? 1 : 0;
  }));
}

/** Static release gate. All inputs are local and may be generated in CI.
 * A listing is the union of reachable product tools under test identities,
 * deduplicated by name. Runtime ACLs still belong to the app. Never place
 * credentials, fixture results or unreviewed tool text in the report. */
export async function reviewMcpProduct(input: unknown, options: ReviewOptions = {}) {
  const result = await review(input, options);
  if (!result.ok || options.previousListing === undefined) return result;
  if (options.previous === undefined || options.listing === undefined) {
    return { ok: false as const, problems: ["A listing comparison requires both manifests and both listings."] };
  }
  const previous = await review(options.previous, { listing: options.previousListing });
  if (!previous.ok) return { ok: false as const, problems: ["The previous product release did not pass its listing review."] };
  return { ...result, definitionChanges: compareListings(options.previousListing, options.listing) };
}

interface ReviewOptions {
  listing?: unknown;
  previous?: unknown;
  previousListing?: unknown;
  providerInputs?: readonly string[];
}

// Operate only on complete, validated release inputs. Return the reviewed
// name and fixed categories, never echo schema data or provider extensions.
function compareListings(previous: unknown, current: unknown) {
  const collect = (input: unknown) => {
    const values = (record(input) ? input.tools : input) as (Record<string, unknown> & { name: string })[];
    return new Map(values.map(item => [item.name, item]));
  };
  const a = collect(previous);
  const b = collect(current);
  const keys = ["title", "description", "inputSchema", "outputSchema", "annotations", "_meta"];
  const extensions = (t: Record<string, unknown>) => Object.fromEntries(Object.entries(t).filter(([k]) => k !== "name" && !keys.includes(k)));
  const changes: { tool: string; kind: "added" | "removed" | "modified"; fields?: string[] }[] = [];
  for (const tool of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const old = a.get(tool), next = b.get(tool);
    if (!old || !next) {
      changes.push({ tool, kind: old ? "removed" : "added" });
      continue;
    }
    const fields = keys.filter(k => Object.hasOwn(old, k) !== Object.hasOwn(next, k) ||
      canonicalJson(old[k]) !== canonicalJson(next[k]));
    if (canonicalJson(extensions(old)) !== canonicalJson(extensions(next))) fields.push("extensions");
    if (fields.length) changes.push({ tool, kind: "modified", fields });
  }
  return changes;
}

async function review(input: unknown, options: ReviewOptions) {
  const parsed = checkManifest(input);
  if (!parsed.ok) return { ok: false as const, problems: parsed.problems };
  const { id, mcp, auth } = parsed.manifest;
  if (!mcp || !mcp.tools.length || id === "admetos") {
    return { ok: false as const, problems: ["Provide an MCP product namespace, endpoint and declared tools."] };
  }
  const problems: string[] = [];
  if (!checkWebhookEndpoint(mcp.url).ok || new URL(mcp.url).href !== mcp.url) problems.push("Use a canonical public HTTPS destination.");
  if (mcp.protocolVersion !== MCP_STATELESS_VERSION) problems.push("New products must declare the stateless protocol.");
  const tools = new Map(mcp.tools.map(t => [t.name, t]));
  for (const tool of tools.values()) {
    if (!nativeMcpName(id, tool.name)) problems.push(tool.name + " is not portable with this namespace.");
    if (!tool.access) problems.push(tool.name + " needs explicit scopes and principals.");
    if (tool.credential && tool.effect === "read") problems.push(tool.name + " issues a credential and cannot be read-only.");
  }

  const definitions: McpToolDefinition[] = [];
  const varying = new Set(options.providerInputs);
  if (options.providerInputs && (options.listing === undefined || varying.size !== options.providerInputs.length ||
      [...varying].some(name => !tools.has(name) || tools.get(name)?.credential))) {
    problems.push("Provider inputs require a reviewed listing and unique declared names without credentials.");
  }
  if (options.listing !== undefined) {
    const listed = record(options.listing) ? options.listing.tools : options.listing;
    if (!Array.isArray(listed) || listed.length > 500) problems.push("Supply a complete deduplicated product listing of up to 500 tools.");
    else {
      const seen = new Set<string>();
      let size = 0;
      const candidates: { name: string; wire: Record<string, unknown> }[] = [];
      for (const item of listed) {
        if (!record(item) || typeof item.name !== "string" || !tools.has(item.name) || seen.has(item.name)) {
          problems.push("A tool in the listing is duplicated or undeclared.");
          continue;
        }
        const t = tools.get(item.name)!;
        seen.add(t.name);
        const wire = JSON.stringify(item);
        const cost = bytes(wire);
        size += cost;
        try { parseJson(wire); } catch { problems.push(t.name + " exceeds supported JSON depth."); }
        if (cost > MAX_PRODUCT_TOOL_BYTES || !portableSchema(item.inputSchema) ||
          (item.outputSchema !== undefined && !portableSchema(item.outputSchema))) {
          problems.push(t.name + " exceeds the schema budget, needs external references or uses header forwarding.");
        }
        if (!record(item._meta) || !mcpScopesMatch(t, item._meta[MCP_TOOL_SCOPES_META])) problems.push(t.name + " does not advertise the declared scopes.");
        const schema = item.inputSchema;
        if (!record(schema) || schema.type !== "object" || !record(schema.properties) || schema.additionalProperties !== false) {
          problems.push(t.name + " needs a closed argument schema.");
          continue;
        }
        if (!argumentNamesMatch(schema, schema.properties)) problems.push(t.name + " requires an unknown argument.");
        candidates.push({ name: t.name, wire: item });
        if (Object.hasOwn(schema.properties, MCP_NATIVE_OPERATION_KEY)) problems.push(t.name + " uses the reserved gateway operation field.");
        if (record(item.annotations) && item.annotations.readOnlyHint === true && t.effect !== "read") problems.push(t.name + " claims a mutation is a read.");
        for (const { argument } of declaredArguments(t)) if (!Object.hasOwn(schema.properties, argument)) {
          problems.push(t.name + " names a policy field missing from the input schema.");
        }
      }
      if (size > MAX_PRODUCT_LIST_BYTES) problems.push("The product listing exceeds 2 MiB.");
      for (const name of tools.keys()) if (!seen.has(name)) problems.push("Missing from the combined fixture listing: " + name);
      if (!problems.length) {
        for (const { name, wire } of candidates.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
          const digest = await mcpDefinitionDigest(wire, varying.has(name));
          const { readTicket } = tools.get(name)!;
          definitions.push({ name, digest, ...(readTicket && { readTicket }), ...(varying.has(name) ? { providerInput: true as const } : {}) });
        }
      }
    }
  }
  let previous: AppManifest | undefined;
  if (options.previous !== undefined) {
    const old = checkManifest(options.previous);
    if (!old.ok || old.manifest.id !== id) problems.push("Provide a valid previous manifest with the same id.");
    else previous = old.manifest;
  }
  if (problems.length) return { ok: false as const, problems };
  const scopes = auth.scopes.filter(s => MCP_SCOPES.includes(s)).sort();
  const agentScopes = [...(auth.agents?.scopes ?? [])].sort();
  const prior = previous?.mcp;
  const changes = toolChanges(prior?.tools ?? [], mcp.tools).map(({ tool, kind }) => ({ tool, kind }));
  const binding = await mcpBinding({ id, mcp: mcp.url, protocolVersion: mcp.protocolVersion, scopes, agentScopes, tools: mcp.tools });
  return {
    ok: true as const, version: 1, app: id, protocolVersion: mcp.protocolVersion,
    registeredBinding: binding, listingChecked: options.listing !== undefined, toolCount: tools.size,
    scopes, agentScopes, changes,
    routeChanged: !prior || mcp.url !== prior.url || mcp.protocolVersion !== prior.protocolVersion,
    newScopes: scopes.filter(s => !previous?.auth.scopes.includes(s)),
    newAgentScopes: agentScopes.filter(s => !previous?.auth.agents?.scopes.includes(s)),
    ...(definitions.length ? { definitions: { app: id, url: mcp.url, tools: definitions } } : {}),
    route: mcpServiceRoute(id, mcp.url),
  };
}
