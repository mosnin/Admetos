import {
  MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT, MCP_SERVICE_REVIEW_APPS, McpDefinitionPolicy, Slug,
  formatMcpReadList, isMcpPilotRead, isReservedAppId, mcpDeploymentDigests, mcpDigest, mcpReadRow,
  type AppManifest, type McpDeploymentProduct, type McpReadRow,
} from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk/manifest";
import { record } from "@admetos/sdk/mcp-wire";
import { z } from "zod";
import { MCP_REGISTRY_BYTES, withProposalId } from "./mcp-release.js";
import { prepareMcpStage, stageReport, type StageDraft } from "./mcp-stage.js";

const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const distinct = (values: readonly string[]) => new Set(values).size === values.length;
const reject = (problem: string) => ({ ok: false as const, problems: [problem] });
const host = (url: string) => new URL(url).hostname.replace(/\.$/, "");
const offline = { runtimeChecked: false, approved: false, applied: false } as const;

/** The operator chooses every app and independently records each service
 * proposal against one reviewed base. No filenames or routing overrides. */
function serviceSet(min: number, max: number) {
  return z.array(z.strictObject({
    app: Slug.refine(id => !isReservedAppId(id, false)),
    firstParty: z.boolean(),
    proposalId: digest,
  })).min(min).max(max)
    .refine(rows => distinct(rows.map(r => r.app)) && distinct(rows.map(r => r.proposalId)));
}
export const McpServicePins = z.strictObject({
  format: z.literal("admetos.mcp-service-pins/v1"),
  baseDigest: digest,
  services: serviceSet(1, MCP_READ_LIST_APPS),
});
export type McpServicePins = z.infer<typeof McpServicePins>;
const multipleLists = z.strictObject({
  format: z.literal("admetos.mcp-service-pins/v2"),
  baseDigest: digest,
  services: serviceSet(MCP_READ_LIST_APPS + 1, MCP_SERVICE_REVIEW_APPS),
});
export const McpServiceDeploymentPins = z.discriminatedUnion("format", [McpServicePins, multipleLists]);
export type McpServiceDeploymentPins = z.infer<typeof McpServiceDeploymentPins>;
export type McpServiceReview = { manifest: unknown; listing: unknown };
export type McpServiceInputs = { registry: unknown; reviews: readonly McpServiceReview[] };

// Stable insertion before the first greater id, even if the original
// registry isn't sorted. Inputs are disjoint and additions are sorted.
function combine(base: McpDefinitionPolicy, additions: McpDeploymentProduct[]) {
  const products: McpDeploymentProduct[] = [];
  let next = 0;
  for (const row of base.products) {
    while (next < additions.length && additions[next]!.app < row.app) products.push(additions[next++]!);
    products.push(row);
  }
  return { ...base, products: products.concat(additions.slice(next)) };
}

function indexReviews(reviews: readonly McpServiceReview[], count: number) {
  if (!Array.isArray(reviews) || reviews.length !== count) return;
  const byApp = new Map<string, McpServiceReview>();
  for (const item of reviews) {
    if (!record(item) || !record(item.manifest) || typeof item.manifest.id !== "string" ||
        !Object.hasOwn(item, "listing") || Object.keys(item).length !== 2 || byApp.has(item.manifest.id)) return;
    // A listing page with a cursor is not evidence of a complete catalog.
    if (!Array.isArray(item.listing) && (!record(item.listing) || !Array.isArray(item.listing.tools) ||
        Object.keys(item.listing).length !== 1)) return;
    byApp.set(item.manifest.id, structuredClone({ manifest: item.manifest, listing: item.listing }));
  }
  return byApp;
}

/** Shared by the owner packaging check and controller composition. */
export function privateServiceReads(manifest: AppManifest) {
  if (!manifest.mcp?.tools.length || manifest.mcp.tools.length > MCP_READ_LIST_LIMIT) return;
  const rows: McpReadRow[] = [];
  for (const read of manifest.mcp.tools) {
    const row = mcpReadRow(manifest.id, read, "person");
    if (!row || !isMcpPilotRead(read) || read.output !== "untrusted" || read.readTicket !== "fixed-single-use" ||
        read.access?.principals.length !== 1) return;
    rows.push(row);
  }
  return rows;
}

/** Reproduce every independent stage from the SAME base. Restrict the
 * combined release to private, guarded person reads. No partial output,
 * runtime credentials, trust decision or cross-product permission. */
async function reproduce(input: unknown, options: McpServiceInputs, schema: typeof McpServicePins | typeof McpServiceDeploymentPins) {
  try {
    const pins = schema.safeParse(input);
    if (!pins.success) return reject("Supply distinct, operator-pinned private services.");
    const registry = McpDefinitionPolicy.safeParse(options.registry);
    if (!registry.success) return reject("Supply the complete current version 2 definition registry.");
    const { baseDigest, services } = pins.data;
    const reviews = indexReviews(options.reviews, services.length);
    if (!reviews || services.some(p => !reviews.has(p.app))) {
      return reject("Supply exactly one manifest and complete listing for every pinned service.");
    }
    const base = registry.data;
    const hosts = new Set(base.products.map(p => host(p.url)));
    const drafts: StageDraft[] = [];
    const pages: McpReadRow[][] = [];
    let tools = 0;
    services.sort((a,b) => a.app < b.app ? -1 : 1);
    for (const { app, firstParty } of services) {
      const { manifest, listing } = reviews.get(app)!;
      const parsed = checkManifest(manifest);
      if (!parsed.ok || (parsed.manifest.publisher.firstParty ?? false) !== firstParty ||
          !parsed.manifest.mcp?.tools.length) {
        return reject("Check the pinned app, publisher class and MCP declaration for " + app + ".");
      }
      const reads = privateServiceReads(parsed.manifest);
      if (!reads || tools + reads.length > MCP_READ_LIST_LIMIT) {
        return reject("Require at most 64 untrusted person reads with fixed single-use tickets. Check " + app + ".");
      }
      // Every product stays whole. The aggregate tool limit already fits
      // each list. At most twelve distinct products may share a review list.
      if (drafts.length % MCP_READ_LIST_APPS === 0) pages.push([]);
      pages[pages.length - 1]!.push(...reads);
      tools += reads.length;
      const draft = await prepareMcpStage(manifest, listing, "service");
      if (!draft.ok || draft.entry.app !== app) return reject("Check the complete manifest and listing for " + app + ".");
      const destination = host(draft.entry.url);
      if (hosts.has(destination)) return reject("Each addition needs a separate product host. Check " + app + ".");
      hosts.add(destination);
      drafts.push(draft);
    }
    // Stable deletion of any other additions reproduces each singleton
    // stage. Counts, uniqueness and the serialized size bound are hereditary.
    const candidate = McpDefinitionPolicy.safeParse(combine(base, drafts.map(d => d.entry)));
    if (!candidate.success || new TextEncoder().encode(JSON.stringify(candidate.data, null, 2) + "\n").byteLength > MCP_REGISTRY_BYTES) {
      return reject("The combined candidate exceeds the registry contract or byte limit.");
    }
    const hashes = await mcpDeploymentDigests(candidate.data, services.map(p => p.app));
    if (hashes.baseDigest !== baseDigest) return reject("The shared base differs from the reviewed registry.");
    const members = [];
    for (const [i, { app, firstParty, proposalId }] of services.entries()) {
      const report = await stageReport(drafts[i]!, baseDigest, hashes.proposals.get(app)!);
      if (report.proposalId !== proposalId || !report.binding) {
        return reject("Reproduce the independently pinned service proposal for " + app + " against the shared base.");
      }
      const { binding, registeredBinding, entryDigest, release, toolCount } = report;
      members.push({ app, firstParty, proposalId, binding, registeredBinding, entryDigest, releaseId: release.releaseId, toolCount });
    }
    const readLists = pages.map(rows => formatMcpReadList({ principal: "person", rows }));
    return {
      ok: true as const, candidate: candidate.data, readLists, format: pins.data.format,
      listings: drafts.map(draft => draft.release.listingDigest),
      common: { profile: "fixed-person-reads" as const, baseDigest, candidateDigest: hashes.candidateDigest, services: members },
    };
  } catch {
    return reject("Use bounded JSON, valid service proposals and complete person read lists.");
  }
}

type Prepared = Extract<Awaited<ReturnType<typeof reproduce>>, { ok: true }>;

async function singleList({ candidate, common, readLists }: Prepared) {
  if (readLists.length !== 1) return reject("Expected a single read list.");
  const report = await withProposalId({
    format: "admetos.mcp-service-composition/v1" as const, ...common, readList: readLists[0]!, ...offline,
  });
  return { ok: true as const, candidate, report };
}

/** Preserve the original API and report bytes for a single list. */
export async function composeMcpServices(input: unknown, options: McpServiceInputs) {
  const prepared = await reproduce(input, options, McpServicePins);
  return prepared.ok ? singleList(prepared) : prepared;
}

/** One atomic proposal for a versioned deployment. Each read list is an
 * independent input for review. Nothing in the result issues a grant. */
export async function composeMcpServiceDeployment(input: unknown, options: McpServiceInputs) {
  const prepared = await reproduce(input, options, McpServiceDeploymentPins);
  return prepared.ok ? deployment(prepared) : prepared;
}

async function deployment(prepared: Prepared) {
  if (prepared.format === "admetos.mcp-service-pins/v1") return singleList(prepared);
  const { candidate, common, readLists } = prepared;
  const report = await withProposalId({
    format: "admetos.mcp-service-composition/v2" as const, ...common, readLists, ...offline,
  });
  return { ok: true as const, candidate, report };
}

type Verification = McpServiceInputs & { candidate: unknown; expect: string };

/** The combined id must come from a separate review of this exact set.
 * Per-app pins do not authorize a subset or superset. */
async function verify(input: unknown, options: Verification, schema: typeof McpServicePins | typeof McpServiceDeploymentPins) {
  if (!digest.safeParse(options.expect).success) return reject("Supply the independent combined proposal id.");
  const { expect } = options;
  const candidate = McpDefinitionPolicy.safeParse(options.candidate);
  if (!candidate.success) return reject("Supply the complete candidate registry.");
  const prepared = await reproduce(input, options, schema);
  if (!prepared.ok) return prepared;
  const result = await deployment(prepared);
  if (!result.ok) return result;
  const { proposalId, services, baseDigest, candidateDigest } = result.report;
  if (proposalId !== expect || await mcpDigest(candidate.data) !== candidateDigest) {
    return reject("The combined proposal or candidate differs from the independent review.");
  }
  const format = result.report.format === "admetos.mcp-service-composition/v1"
    ? "admetos.mcp-service-check/v1" as const : "admetos.mcp-service-check/v2" as const;
  return {
    ok: true as const,
    // Every field comes from the same immutable staging pass. Never reread
    // owner files or copy publisher-supplied instructions into this index.
    guideTargets: {
      format: "admetos.mcp-guide-targets/v1" as const, proposalId, candidateDigest,
      products: services.map(({ app, releaseId, registeredBinding, toolCount }, i) => ({
        app, releaseId, registeredBinding, listingDigest: prepared.listings[i]!, tools: toolCount,
      })),
      ...offline,
    },
    report: {
      format, proposalId, baseDigest, candidateDigest,
      services, reproduced: true as const, ...offline,
    },
  };
}

export async function verifyMcpServices(input: unknown, options: Verification) {
  const result = await verify(input, options, McpServicePins);
  if (!result.ok) return result;
  return { ok: true as const, report: { ...result.report, format: "admetos.mcp-service-check/v1" as const } };
}

export function verifyMcpServiceDeployment(input: unknown, options: Verification) {
  return verify(input, options, McpServiceDeploymentPins);
}
