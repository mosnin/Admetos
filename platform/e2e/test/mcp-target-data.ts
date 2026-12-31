/** Offline target compiler. Only the trusted workspace supplies source
 * manifests, declarations, executable adapters and definition pins. */
import {
  AppManifest, McpDefinitionPolicy, canonicalJson, hasCredentialPrefix, manifestProblems, mcpMount,
} from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import { composeMcpServiceDeployment, recordMcpRelease } from "@admetos/conformance";
import { enterprise, type Deployment } from "../../apps/mcp/src/deployment.js";
import { productRoutes } from "../../apps/mcp/src/routes.js";
import { connectionsManifest } from "../../apps/connections/src/manifest.js";
import { messagingManifest } from "../../apps/messaging/src/manifest.js";
import original from "../../apps/mcp/definitions.json";
import gateway from "../../apps/mcp/admetos.app.json";
import web from "../../apps/web/admetos-app.json";
import pins from "../../integrations/mcp/discovery.lock.json";
import { reviewedProducts } from "./mcp-practice-data.js";

type Service = { app: string; manifest: unknown; listing: { tools: Record<string, unknown>[] } };
interface Inputs {
  origins: Record<string, string>;
  clientIds: { mcp: string; web: string };
  gateway: Record<string, string>;
  bindings: string[];
  suspended: string[];
  registry: unknown;
  records?: Service[];
  owners?: { review: { pins: unknown; proposalId: string }; members: Service[] };
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unverified target registration or runtime input");
}

// Preserve unknown fields verbatim. Move only reviewed endpoint fields,
// including callback URLs, logout URIs and link templates. Other fields
// cannot select a destination or change scopes.
function move(source: unknown, id: string, oldBase: string, next: string, issuer: string) {
  const value = structuredClone(source);
  check(record(value) && value.id === id && record(value.auth));
  const url = (entry: unknown) => {
    check(typeof entry === "string");
    if (entry === oldBase || entry.startsWith(oldBase + "/")) return next + entry.slice(oldBase.length);
    const accounts = "https://accounts.admetos.org";
    if (entry.startsWith(accounts + "/")) return issuer + entry.slice(accounts.length);
    throw Error("An endpoint needs explicit owner review");
  };
  value.homepage = url(value.homepage);
  for (const key of ["redirectUris", "postLogoutRedirectUris"]) {
    const urls = value.auth[key];
    if (urls !== undefined) {
      check(Array.isArray(urls));
      value.auth[key] = urls.map(url);
    }
  }
  if (value.auth.backchannelLogoutUri !== undefined) value.auth.backchannelLogoutUri = url(value.auth.backchannelLogoutUri);
  if (record(value.mcp)) value.mcp.url = url(value.mcp.url);
  if (record(value.events) && Array.isArray(value.events.subscribes)) {
    for (const item of value.events.subscribes) {
      check(record(item));
      if (item.endpoint !== undefined) item.endpoint = url(item.endpoint);
    }
  }
  if (Array.isArray(value.objects)) {
    for (const item of value.objects) {
      check(record(item));
      if (item.url !== undefined) item.url = url(item.url);
    }
  }
  // A new endpoint in an extension must receive an explicit mapping.
  // Preserve the publisher and the public schema location unchanged.
  const allowed = new Set([new URL(next).origin, issuer]);
  const visit = (entry: unknown): void => {
    if (Array.isArray(entry)) entry.forEach(visit);
    else if (record(entry)) Object.values(entry).forEach(visit);
    else if (typeof entry === "string" && /^https?:\/\//i.test(entry)) {
      const linked = new URL(entry);
      check(!linked.username && !linked.password && allowed.has(linked.origin));
    }
  };
  for (const [key, item] of Object.entries(value)) if (key !== "publisher" && key !== "$schema") visit(item);
  const manifest = AppManifest.parse(value);
  check(manifest.publisher.firstParty && !manifestProblems(manifest).length);
  return value;
}

export async function targetData(input: Inputs) {
  const { origins, bindings, suspended, gateway: vars, clientIds } = input;
  const issuer = origins.accounts!, base = origins.mcp!;
  check(Object.values(clientIds).every(id => !hasCredentialPrefix(id)) && vars.MCP_CLIENT_ID === clientIds.mcp);
  check(mcpMount(base).base === base && vars.PUBLIC_ORIGIN === base && vars.ISSUER === issuer && vars.MCP_PROFILE === "enterprise");
  // Exercise the real startup and routing validators. No credential,
  // persistent store or outbound capability is required for this check.
  const ports = Object.fromEntries(bindings.map(key => [key, { async fetch(): Promise<Response> {
    throw Error("No network in target compiler");
  } }]));
  check(enterprise({ ...ports, ...vars, MCP_CLIENT_SECRET: "no-real-credential" } as Deployment));
  let registry = McpDefinitionPolicy.parse(input.registry);
  const owned = input.owners?.members ?? [];
  if (input.owners) {
    const { review } = input.owners;
    const reviews = owned.map(({ manifest, listing }) => ({ manifest, listing }));
    const result = await composeMcpServiceDeployment(review.pins, { registry, reviews });
    check(result.ok && result.report.proposalId === review.proposalId);
    registry = result.candidate;
  }
  const routes = productRoutes(vars.MCP_ROUTES!, ports, registry);
  const { products } = await reviewedProducts(original, pins);
  const records = input.records ?? [];
  check(products.length + records.length + owned.length === registry.products.length && routes.bindingsCurrent(ports));
  const manifests: Record<string, unknown> = {
    mcp: move(gateway, "mcp", gateway.homepage, base, issuer),
    web: move(web, "admetos", web.homepage, origins.web!, issuer),
  };
  const releases = [];
  for (const { manifest, product, listing, release } of products) {
    const id = product.id;
    const endpoint = origins[id]!;
    const target = move(manifest, id, new URL(product.mcp).origin, endpoint, issuer);
    // Dynamic owners actually render these manifests from PUBLIC_URL.
    if (id === "connections") check(canonicalJson(target) === canonicalJson(connectionsManifest(endpoint)));
    if (id === "messaging") check(canonicalJson(target) === canonicalJson(messagingManifest(endpoint)));
    if (id === "billing") check(target.homepage === endpoint);
    const row = registry.products.find(r => r.app === id);
    check(row && row.transport === "service" && row.url === endpoint + "/mcp");
    const enabled = !suspended.includes(id);
    check(routes.accepts(id, row.url) === enabled);
    const verified = await recordMcpRelease(target, { registry, listing });
    check(verified.ok);
    if (enabled) {
      const validate = routes.checkDefinition!(id, row.url);
      for (const tool of listing) await validate(tool);
    }
    manifests[id] = target;
    releases.push({ ...verified.report, enabled, sourceRelease: release, tools: row.tools.length });
  }
  for (const { app, manifest, listing } of records) {
    const parsed = AppManifest.parse(manifest);
    check(!Object.hasOwn(manifests, app) && parsed.id === app && !parsed.publisher.firstParty);
    const row = registry.products.find(r => r.app === app);
    check(row && row.transport === "service" && row.url === parsed.homepage + "/mcp");
    check(row.tools.length === 1 && row.tools[0]!.name === "get_record" &&
      row.tools[0]!.readTicket === "fixed-single-use" && !row.tools[0]!.providerInput);
    const verified = await recordMcpRelease(manifest, { registry, listing });
    check(verified.ok);
    const enabled = !suspended.includes(app);
    check(routes.accepts(app, row.url) === enabled);
    if (enabled) await routes.checkDefinition!(app, row.url)(listing.tools[0]!);
    manifests[app] = manifest;
    releases.push({ ...verified.report, enabled, sourceRelease: verified.report.releaseId, tools: row.tools.length });
  }
  for (const { app, manifest, listing } of owned) {
    const parsed = AppManifest.parse(manifest);
    check(!Object.hasOwn(manifests, app) && parsed.id === app);
    const row = registry.products.find(r => r.app === app);
    check(row && row.transport === "service" && row.url === parsed.mcp?.url &&
      row.tools.every(t => t.readTicket === "fixed-single-use" && !t.providerInput));
    const verified = await recordMcpRelease(manifest, { registry, listing });
    check(verified.ok);
    const enabled = !suspended.includes(app);
    check(routes.accepts(app, row.url) === enabled);
    if (enabled) for (const tool of listing.tools) await routes.checkDefinition!(app, row.url)(tool);
    manifests[app] = manifest;
    releases.push({ ...verified.report, enabled, sourceRelease: verified.report.releaseId, tools: row.tools.length });
  }
  return { manifests, releases, registry };
}
