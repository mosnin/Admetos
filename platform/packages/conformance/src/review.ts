import {
  AppContract, MCP_TOOL_SCOPES_META, argumentsHash, canonicalJson, pendingToolChanges, toolChanges, toolsDigest,
  type ToolChange, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import type { Application } from "@admetos/sdk/app";
import { catalogInputs, catalogRows, type CatalogReview, type CatalogSource } from "./adoption.js";
import { readerDirections, type Inclusion } from "./shape-inclusion.js";

export { reviewManifestRoutes, type ManifestRouteReview } from "./routes.js";
export type { AppContract } from "@admetos/contracts";
export type { CatalogEntryReview, CatalogReview, CatalogSource } from "./adoption.js";
export type { Inclusion } from "./shape-inclusion.js";

export const MAX_CONTRACT_BYTES = 16 * 1024 * 1024;
const encoder = new TextEncoder();
type Edit = "added" | "removed" | "changed";
type Switch = "enabled" | "disabled";

export type ContractChange =
  | { area: "manifest"; field: string; kind: Edit }
  | { area: "policy"; tool: string; kind: ToolChange["kind"]; fields: string[]; pendingIfPinned: boolean }
  | { area: "tool"; tool: string; field: "agents" | "acceptsIfMatch"; kind: Switch }
  | { area: "tool"; tool: string; field: "description" | "scopes" | "keyArgument"; kind: Edit }
  | { area: "schema"; tool: string; field: "inputSchema" | "outputSchema"; upgrade: Inclusion; rollback: Inclusion };

export interface ContractReview {
  reviewVersion: 1;
  appId: string;
  status: "unchanged" | "changed";
  baseline: { contractDigest: string; toolsDigest: string };
  candidate: { contractDigest: string; toolsDigest: string };
  changes: ContractChange[];
}

function bounded(text: string) {
  if (typeof text !== "string" || text.length > MAX_CONTRACT_BYTES || encoder.encode(text).length > MAX_CONTRACT_BYTES) {
    throw new TypeError("Expected an application contract of at most 16 MiB");
  }
  return text;
}

function json(value: unknown, depth = 0): void {
  if (depth > 64) throw new TypeError("Contract nesting exceeds 64 levels");
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) return;
  if (typeof value !== "object") throw new TypeError("Expected JSON contract values");
  if (Array.isArray(value)) {
    for (const item of value) json(item, depth + 1);
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Expected a JSON object");
    for (const item of Object.values(value)) json(item, depth + 1);
  }
}

// Validate the complete normalized envelope. Do not silently discard an
// unknown manifest keyword or fill a missing field while reading a baseline.
function checked(value: unknown): AppContract {
  json(value);
  const wire = bounded(canonicalJson(value));
  const result = AppContract.safeParse(JSON.parse(wire));
  if (!result.success || wire !== canonicalJson(result.data)) throw new TypeError("Invalid or incomplete application contract");
  return result.data;
}

/** Capture declared behavior only. Keep this file private to build/review tooling. */
export function captureAppContract(app: Application): AppContract {
  const tools = app.catalog.map(({ name, description, inputSchema, outputSchema }) => {
    const spec = app.tools[name]!;
    return {
      name, description, inputSchema, outputSchema, scopes: [...spec.scopes],
      agents: spec.agents === true, acceptsIfMatch: spec.acceptsIfMatch === true,
      ...(spec.keyArgument === undefined ? {} : { keyArgument: spec.keyArgument }),
    };
  });
  // Match the actual JSON transport of optional fields in an authored definition.
  return checked(JSON.parse(JSON.stringify({ contractVersion: 1, manifest: app.manifest, tools })));
}

function pretty(wire: string): string {
  // Keep both encoding and canonical-file checks bounded for a deeply
  // nested catalog. Large contracts use the compact representation.
  if (wire.length > 512 * 1024) return wire;
  const expanded = JSON.stringify(JSON.parse(wire), null, 2) + "\n";
  return encoder.encode(expanded).length <= MAX_CONTRACT_BYTES ? expanded : wire;
}

/** Stable review file with sorted object keys. Array order is significant. */
export function formatAppContract(value: AppContract): string {
  return pretty(canonicalJson(checked(value)));
}

/** Require the emitted spelling or compact canonical JSON. This rejects duplicate keys. */
export function readAppContract(text: string): AppContract {
  const input = bounded(text).replaceAll("\r\n", "\n");
  let contract: AppContract;
  try { contract = checked(JSON.parse(input)); }
  catch { throw new TypeError("Invalid application contract"); }
  const wire = canonicalJson(contract);
  if (input !== wire && input !== wire + "\n" && input !== pretty(wire)) {
    throw new TypeError("Expected the canonical or formatted application contract");
  }
  return contract;
}

const equal = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const edit = (a: unknown, b: unknown): Edit => a === undefined ? "added" : b === undefined ? "removed" : "changed";

function changedKeys(before: object, after: object): string[] {
  const a = before as Record<string, unknown>, b = after as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
    .filter((k) => Object.hasOwn(a, k) !== Object.hasOwn(b, k) || !equal(a[k], b[k]));
}

function policyFields(before?: ToolPolicyDeclaration, after?: ToolPolicyDeclaration): string[] {
  return changedKeys(before ?? {}, after ?? {}).filter((k) => k !== "name");
}

function manifestFields(m: AppContract["manifest"]): Record<string, unknown> {
  const { auth, events, mcp: { tools: _policy, ...mcp }, ...fields } = m;
  const flat: Record<string, unknown> = { ...fields };
  for (const [group, data] of Object.entries({ auth, events, mcp })) {
    for (const [key, value] of Object.entries(data)) flat[group + "." + key] = value;
  }
  return flat;
}

async function identity(value: AppContract) {
  return { contractDigest: await argumentsHash(value), toolsDigest: await toolsDigest(value.manifest.mcp.tools) };
}

function declarations(a: AppContract["manifest"], b: AppContract["manifest"]) {
  const changes: NonNullable<CatalogReview["candidate"]>["declarationChanges"] = [];
  const before = manifestFields(a), after = manifestFields(b);
  for (const field of changedKeys(before, after)) {
    changes.push({ area: "manifest", field, kind: edit(before[field], after[field]) });
  }
  const pinned = a.mcp.tools, proposed = b.mcp.tools;
  const pending = new Set(pendingToolChanges(pinned, proposed).map((c) => c.tool));
  for (const { tool, kind, from, to } of toolChanges(pinned, proposed)) {
    changes.push({ area: "policy", tool, kind, fields: policyFields(from, to), pendingIfPinned: pending.has(tool) });
  }
  return changes;
}

/**
 * Inventory questions for a hand-written server or compare one with a proposed
 * SDK build. Local inputs only. No part of this report grants an installation.
 */
export async function reviewCatalog(source: CatalogSource, candidate?: unknown): Promise<CatalogReview> {
  const { manifest: raw, listing: tools, coverage = "view" } = source;
  if (coverage !== "view" && coverage !== "inventory") throw new TypeError("Expected an inventory or one view");
  json(raw);
  json(tools);
  const { manifest, listing } = catalogInputs(
    JSON.parse(bounded(canonicalJson(raw))), JSON.parse(bounded(canonicalJson(tools))),
  );
  const proposal = candidate === undefined ? undefined : checked(candidate);
  if (proposal && manifest.id !== proposal.manifest.id) throw new TypeError("Expected the same application");
  const report: CatalogReview = {
    catalogReviewVersion: 1, appId: manifest.id, coverage,
    sourceDigest: await argumentsHash({ catalogReviewVersion: 1, coverage, manifest, listing }),
    manual: ["agents", "acceptsIfMatch", "keyArgument", "handlers"],
    tools: catalogRows(manifest, listing.tools, coverage, proposal),
  };
  if (proposal) report.candidate = {
    contractDigest: await argumentsHash(proposal), declarationChanges: declarations(manifest, proposal.manifest),
  };
  return report;
}

export interface CatalogViewsSource {
  manifest: unknown;
  /** Stable role labels, never an account id, subject, credential or installation key. */
  views: readonly { name: string; listing: unknown }[];
}

type ViewField = "description" | "inputSchema" | "outputSchema" | "annotations" | "scopes" | "metadata" | "extensions";

export interface CatalogViewsReview {
  catalogViewsVersion: 1;
  appId: string;
  sourceDigest: string;
  views: { name: string; report: CatalogReview }[];
  /** Observed differences can be intentional. Review each in the caller's context. */
  tools: { tool: string; declared: boolean; visibleIn: string[]; differences: ViewField[] }[];
}

function viewFields(item: Record<string, unknown>): Record<ViewField, string> {
  const { name: _name, description, inputSchema, outputSchema, annotations, _meta, ...extensions } = item;
  const { [MCP_TOOL_SCOPES_META]: scopes, ...metadata } = (_meta ?? {}) as Record<string, unknown>;
  // An omitted field is distinct from a present JSON null.
  const field = (value: unknown) => value === undefined ? "" : canonicalJson(value);
  return {
    description: field(description), inputSchema: field(inputSchema), outputSchema: field(outputSchema),
    annotations: field(annotations), scopes: field(scopes), metadata: field(metadata), extensions: field(extensions),
  };
}

/**
 * Compare several complete, paginated caller views from one local build.
 * A name may repeat across roles. A duplicate inside a role, a page with
 * an outstanding cursor or an incomplete descriptor is an input error.
 * Observations never prove inventory completeness or effective access.
 */
export async function reviewCatalogViews(source: CatalogViewsSource): Promise<CatalogViewsReview> {
  if (!Array.isArray(source.views) || !source.views.length || source.views.length > 16) {
    throw new TypeError("Expected one to sixteen caller views");
  }
  // Snapshot all views together before hashing or awaiting a caller's next mutation.
  json(source);
  const wire = JSON.parse(bounded(canonicalJson(source))) as CatalogViewsSource;
  const names = new Set<string>();
  const prepared = wire.views.map(({ name, listing }) => {
    if (typeof name !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(name) || names.has(name)) {
      throw new TypeError("Expected unique public role labels");
    }
    names.add(name);
    return { name, ...catalogInputs(wire.manifest, listing) };
  }).sort((a, b) => a.name < b.name ? -1 : 1);
  const manifest = prepared[0]!.manifest;
  const seen = new Map<string, { reference?: Record<ViewField, string>; declared: boolean; visibleIn: string[]; differences: Set<ViewField> }>();
  for (const tool of manifest.mcp.tools ?? []) {
    seen.set(tool.name, { declared: true, visibleIn: [], differences: new Set() });
  }
  const views: CatalogViewsReview["views"] = [];
  for (const { name, listing } of prepared) {
    const report = await reviewCatalog({ manifest, listing });
    views.push({ name, report });
    for (const descriptor of listing.tools) {
      if (!seen.has(descriptor.name)) {
        seen.set(descriptor.name, { declared: false, visibleIn: [], differences: new Set() });
      }
      const row = seen.get(descriptor.name)!;
      row.visibleIn.push(name);
      const fields = viewFields(descriptor);
      row.reference ??= fields;
      for (const field of Object.keys(fields) as ViewField[]) {
        if (row.reference[field] !== fields[field]) row.differences.add(field);
      }
    }
  }
  const sourceDigest = await argumentsHash({
    catalogViewsVersion: 1, views: views.map(v => ({ name: v.name, sourceDigest: v.report.sourceDigest })),
  });
  const tools = [...seen.keys()].sort().map(tool => {
    const { declared, visibleIn, differences } = seen.get(tool)!;
    return { tool, declared, visibleIn, differences: [...differences].sort() };
  });
  return { catalogViewsVersion: 1, appId: manifest.id, sourceDigest, tools, views };
}

/**
 * Directional review of two normalized local descriptions. A workspace's
 * real pin can differ from either build. This function never moves a pin.
 */
export async function compareAppContracts(baseline: unknown, candidate: unknown): Promise<ContractReview> {
  const a = checked(baseline), b = checked(candidate);
  if (a.manifest.id !== b.manifest.id) throw new TypeError("Expected the same application");
  const changes: ContractChange[] = declarations(a.manifest, b.manifest);
  const existing = new Map(a.tools.map((t) => [t.name, t]));
  for (const next of b.tools) {
    const tool = next.name;
    const prior = existing.get(tool);
    if (!prior) continue; // The addition is already visible in the policy comparison.
    for (const field of ["agents", "acceptsIfMatch"] as const) {
      if (prior[field] !== next[field]) changes.push({ area: "tool", tool, field, kind: next[field] ? "enabled" : "disabled" });
    }
    for (const field of ["description", "scopes", "keyArgument"] as const) {
      if (!equal(prior[field], next[field])) changes.push({ area: "tool", tool, field, kind: edit(prior[field], next[field]) });
    }
    for (const field of ["inputSchema", "outputSchema"] as const) {
      if (!equal(prior[field], next[field])) {
        const directions = readerDirections(prior[field], next[field], field === "outputSchema");
        changes.push({ area: "schema", tool, field, ...directions });
      }
    }
  }
  if ((changes.length === 0) !== equal(a, b)) throw new TypeError("Unclassified contract change");
  return {
    reviewVersion: 1, appId: a.manifest.id, status: changes.length ? "changed" : "unchanged",
    baseline: await identity(a), candidate: await identity(b), changes,
  };
}
