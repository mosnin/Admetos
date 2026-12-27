import {
  McpDefinitionPolicy, mcpDigest, type McpDeploymentProduct,
} from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import { reviewedListingDigest, reviewMcpProduct } from "./mcp-review.js";

export const MCP_REGISTRY_BYTES = 16 * 1024 * 1024;
const reject = (message: string) => ({ ok: false as const, problems: [message] });

/** @internal The id covers the entire deterministic report without the id
 * itself. Keep it in a controlled record separate from the submitted files. */
export async function withProposalId<const T extends object>(report: T) {
  return { ...report, proposalId: await mcpDigest(["admetos.mcp-proposal/v1", report]) };
}

/** @internal Only after a full listing and route review. Fingerprint the
 * manifest's extensions, registration, exact sorted wire listing and
 * operator row separately. Sibling products can ship independently. */
export async function releaseRecord(manifest: unknown, listing: unknown, entry: McpDeploymentProduct, registeredBinding: string) {
  const tools = record(listing) ? listing.tools : listing;
  if (!Array.isArray(tools)) throw Error("Missing reviewed tool list");
  const [manifestDigest, listingDigest, entryDigest] = await Promise.all([
    mcpDigest(manifest), reviewedListingDigest(tools),
    mcpDigest(entry),
  ]);
  const fields = {
    format: "admetos.mcp-release/v1" as const, app: entry.app, transport: entry.transport,
    registeredBinding, manifestDigest, listingDigest, entryDigest,
  };
  return {
    ...fields, releaseId: await mcpDigest(fields),
    runtimeChecked: false as const, approved: false as const, applied: false as const,
  };
}

type Release = { listing: unknown; registry: unknown };

/** Reproduce a review record from independently retained artifacts.
 * Reproduction does not establish that the supplied release was deployed. */
export async function recordMcpRelease(manifest: unknown, options: Release) {
  const registry = McpDefinitionPolicy.safeParse(options.registry);
  if (!registry.success) return reject("Supply the complete registry.");
  return matchRelease(manifest, options.listing, registry.data);
}

async function matchRelease(manifest: unknown, listing: unknown, current: McpDefinitionPolicy) {
  if (!record(manifest)) return reject("Supply the current manifest.");
  const entry = current.products.find(p => p.app === manifest.id);
  if (!entry) return reject("The product is absent from this registry.");
  const providerInputs = entry.tools.filter(t => t.providerInput).map(t => t.name);
  const result = await reviewMcpProduct(manifest, { listing, providerInputs });
  if (!result.ok || !result.definitions || !result.listingChecked ||
      await mcpDigest({ ...result.definitions, transport: entry.transport }) !== await mcpDigest(entry)) {
    return reject("The manifest and listing must reproduce the complete current product row.");
  }
  return { ok: true as const, report: await releaseRecord(manifest, listing, entry, result.registeredBinding) };
}

/** Propose a replacement in place. The caller supplies the approved
 * previous release id from a separate change record. Never learn it from
 * the candidate or change transport, URL or provider exceptions here. */
export async function upgradeMcpProduct(manifest: unknown, options: Release & {
  previous: unknown; previousListing: unknown; from: unknown;
}) {
  const registry = McpDefinitionPolicy.safeParse(options.registry);
  if (!registry.success || typeof options.from !== "string" || !/^sha256:[0-9a-f]{64}$/.test(options.from)) {
    return reject("Supply the current registry and the independently recorded previous release id.");
  }
  const prior = await matchRelease(options.previous, options.previousListing, registry.data);
  if (!prior.ok || prior.report.releaseId !== options.from) return reject("The previous release does not match its record.");
  const products = registry.data.products;
  const position = products.findIndex(p => p.app === prior.report.app);
  const old = products[position]!;
  const providerInputs = old.tools.filter(t => t.providerInput).map(t => t.name);
  const review = await reviewMcpProduct(manifest, {
    previous: options.previous, previousListing: options.previousListing, listing: options.listing, providerInputs,
  });
  if (!review.ok || !review.definitions || !review.listingChecked || !("definitionChanges" in review) ||
      review.app !== old.app || review.routeChanged || review.definitions.url !== old.url) {
    return reject("Check both releases, complete listings, unchanged endpoint and provider exceptions.");
  }
  const varying = new Set(providerInputs);
  if ([...review.changes, ...review.definitionChanges].some(t => varying.has(t.tool))) {
    return reject("Changes to a provider-dependent tool require a separate exception review.");
  }
  const entry = { ...review.definitions, transport: old.transport };
  const release = await releaseRecord(manifest, options.listing, entry, review.registeredBinding);
  if (release.releaseId === prior.report.releaseId) return reject("These inputs describe the same release.");
  const next = { ...registry.data, products: products.map((p,i) => i === position ? entry : p) };
  if (!McpDefinitionPolicy.safeParse(next).success ||
      new TextEncoder().encode(JSON.stringify(next, null, 2) + "\n").byteLength > MCP_REGISTRY_BYTES) {
    return reject("The candidate exceeds the registry contract or byte limit.");
  }
  const [baseDigest, candidateDigest] = await Promise.all([mcpDigest(registry.data), mcpDigest(next)]);
  return {
    ok: true as const, candidate: next, report: await withProposalId({
      format: "admetos.mcp-upgrade/v1" as const, app: old.app, transport: old.transport,
      from: prior.report.releaseId, release, baseDigest, candidateDigest,
      registryChanged: candidateDigest !== baseDigest,
      registrationChanged: prior.report.registeredBinding !== release.registeredBinding,
      changes: review.changes, definitionChanges: review.definitionChanges,
      newScopes: review.newScopes, newAgentScopes: review.newAgentScopes,
      runtimeChecked: false as const, approved: false as const, applied: false as const,
    }),
  };
}
