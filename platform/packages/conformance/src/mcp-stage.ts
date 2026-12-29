import {
  McpDefinitionPolicy, McpDeploymentProduct, mcpDigest, mcpServiceRoute,
} from "@admetos/contracts";
import { reviewMcpProduct } from "./mcp-review.js";
import { MCP_REGISTRY_BYTES, releaseRecord, withProposalId } from "./mcp-release.js";

const reject = (reason: string) => ({ ok: false as const, problems: [reason] });

/** Offline, add-only deployment proposal. Transport is a separate input
 * from the person preparing the deployment, never a field the app chooses.
 * Do not replace an existing record or infer any provider exceptions. */
export async function stageMcpProduct(manifest: unknown, options: {
  listing: unknown; registry: unknown; transport: unknown;
}) {
  const transport = McpDeploymentProduct.shape.transport.safeParse(options.transport);
  if (!transport.success) return reject("Choose service, public or disabled explicitly.");
  const current = McpDefinitionPolicy.safeParse(options.registry);
  if (!current.success) return reject("Supply the complete current version 2 definition registry.");
  const draft = await prepareMcpStage(manifest, options.listing, transport.data);
  if (!draft.ok) return draft;
  const { entry } = draft;
  const { app, url } = entry;
  if (current.data.products.some(p => p.app === app || p.url === url)) {
    return reject("This product id or destination is already reserved. Review an upgrade separately.");
  }
  const products = [...current.data.products];
  // A stable insertion keeps every existing row in its original position
  // relative to each other, including independently staged records.
  const after = products.findIndex(p => p.app > app);
  products.splice(after === -1 ? products.length : after, 0, entry);
  const next = McpDefinitionPolicy.safeParse({ ...current.data, products });
  if (!next.success || new TextEncoder().encode(JSON.stringify(next.data, null, 2) + "\n").byteLength > MCP_REGISTRY_BYTES) {
    return reject("The candidate exceeds the registry contract or byte limit.");
  }
  const [baseDigest, candidateDigest] = await Promise.all([mcpDigest(current.data), mcpDigest(next.data)]);
  return { ok: true as const, candidate: next.data, report: await stageReport(draft, baseDigest, candidateDigest) };
}

/** @internal Prepare one release without granting it a place in a registry. */
export async function prepareMcpStage(manifest: unknown, listing: unknown, transport: McpDeploymentProduct["transport"]) {
  const review = await reviewMcpProduct(manifest, { listing });
  if (!review.ok || !review.listingChecked || !review.definitions) {
    return reject("Check the manifest and complete listing with --mcp before proposing a route.");
  }
  const entry = { ...review.definitions, transport };
  const release = await releaseRecord(manifest, listing, entry, review.registeredBinding);
  return { ok: true as const, entry, release };
}

export type StageDraft = Extract<Awaited<ReturnType<typeof prepareMcpStage>>, { ok: true }>;

/** @internal Both callers must supply the exact baseline and single-addition digests. */
export function stageReport({ entry, release }: StageDraft, baseDigest: string, candidateDigest: string) {
  const { app, url, transport, tools } = entry;
  return withProposalId({
    format: "admetos.mcp-stage/v1" as const, app, url, transport,
    ...(transport === "service" ? { binding: mcpServiceRoute(app, url).binding } : {}),
    toolCount: tools.length, registeredBinding: release.registeredBinding,
    baseDigest, candidateDigest, entryDigest: release.entryDigest, release,
    listingChecked: true, runtimeChecked: false, approved: false, applied: false,
  });
}
