import * as z from "zod";
import {
  AppManifest, CLIENT_TOOL_NAME, MCP_TOOL_ERROR_META, MCP_TOOL_SCOPES_META, PERSON_SCOPES,
  Scope, ToolName, canonicalJson, declaredArguments, federatedToolName, isIrreversibleEffect, manifestProblems,
  type AppContract, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { readerDirections, type Inclusion } from "./shape-inclusion.js";
import type { ContractChange } from "./review.js";

type Observation = "same" | "changed" | "unresolved";
interface Directions {
  schema: Observation;
  upgrade: Inclusion;
  rollback: Inclusion;
}

export interface CatalogSource {
  /** A product's own manifest and a fully consumed local tools/list result. */
  manifest: unknown;
  listing: unknown;
  /** A caller view alone cannot establish absence. Opt in only for a complete build inventory. */
  coverage?: "view" | "inventory";
}

export interface CatalogEntryReview {
  tool: string;
  declared: boolean;
  observation: "listed" | "unlisted" | "unobserved";
  /** Information to supply or adapt when authoring a definition. No grant can be inferred. */
  needs: Array<
    "policy" | "name" | "description" | "scopes" | "installationScopes" |
    "inputShape" | "outputShape" | "policyArguments" | "errorProfile" | "annotations" | "extensions"
  >;
  candidate?: {
    present: false;
  } | {
    present: true;
    description: Observation;
    annotations: Observation;
    scopes: Observation;
    input: Directions;
    output: Directions;
  };
}

export interface CatalogReview {
  catalogReviewVersion: 1;
  appId: string;
  coverage: "view" | "inventory";
  /** Digest of the normalized manifest, coverage and supplied list, in the supplied order. */
  sourceDigest: string;
  /** A descriptor cannot establish the product's checks or its side effects. */
  manual: readonly ["agents", "acceptsIfMatch", "keyArgument", "handlers"];
  candidate?: {
    contractDigest: string;
    declarationChanges: Extract<ContractChange, { area: "manifest" | "policy" }>[];
  };
  tools: CatalogEntryReview[];
}

type Json = Record<string, unknown>;
type Shape = AppContract["tools"][number]["inputSchema"];
type Manifest = AppContract["manifest"];
const property = z.union([z.boolean(), z.record(z.string(), z.unknown())]);
const shape = z.looseObject({
  type: z.literal("object"), properties: z.record(z.string(), property),
  required: z.array(z.string()).optional(), additionalProperties: z.literal(false),
});
const record = z.record(z.string(), z.unknown());
const descriptor = z.looseObject({
  name: ToolName,
  description: z.string().optional(),
  inputSchema: record,
  outputSchema: record.optional(),
  annotations: record.optional(),
  _meta: record.optional(),
});
const catalog = z.strictObject({ tools: z.array(descriptor).max(500) });
type Listed = z.output<typeof descriptor>;
const scopes = z.array(Scope).min(1).refine(a => new Set(a).size === a.length);
const equal = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

// Permit the existing manifest parser to insert defaults. Never silently
// discard or rewrite supplied data during an adoption comparison.
export function preserved(raw: unknown, normalized: unknown): boolean {
  if (raw === normalized) return true;
  if (!raw || !normalized || typeof raw !== "object" || typeof normalized !== "object" ||
      Array.isArray(raw) !== Array.isArray(normalized)) return false;
  return Object.entries(raw).every(([k, v]) =>
    Object.hasOwn(normalized, k) && preserved(v, (normalized as Json)[k]));
}

export function catalogInputs(raw: unknown, tools: unknown): { manifest: Manifest; listing: { tools: Listed[] } } {
  const source = AppManifest.safeParse(raw);
  if (!source.success || !source.data.mcp || !preserved(raw, source.data) || manifestProblems(source.data).length) {
    throw new TypeError("Expected a product manifest with a declared MCP endpoint");
  }
  const inventory = catalog.safeParse(tools);
  if (!inventory.success || !equal(tools, inventory.data) ||
      new Set(inventory.data.tools.map(t => t.name)).size !== inventory.data.tools.length) {
    throw new TypeError("Use one local tools list with unique names and no outstanding cursor");
  }
  return { manifest: { ...source.data, mcp: source.data.mcp }, listing: inventory.data };
}

/** Compare the record envelope understood by the SDK. Unknown nested keywords
 * are retained. The direction checker will not reason about an unfamiliar edit. */
function closed(raw: Json | undefined): Shape | undefined {
  const result = shape.safeParse(raw);
  if (!result.success || !equal(result.data, raw)) return;
  const required = result.data.required ?? [];
  if (new Set(required).size !== required.length || required.some(k => !Object.hasOwn(result.data.properties, k)) ||
      ["oneOf", "anyOf", "allOf", "not", "enum"].some(k => Object.hasOwn(result.data, k))) return;
  return result.data;
}

function different(a: unknown, b: unknown): Observation {
  return a === undefined ? "unresolved" : equal(a,b) ? "same" : "changed";
}

function compare(raw: Json | undefined, before: Shape | undefined, next: Shape, output: boolean): Directions {
  const schema = different(raw, next);
  return before ? { schema, ...readerDirections(before, next, output) }
    : { schema, upgrade: "unresolved", rollback: "unresolved" };
}

// Exact comparison, including absence. Hints are descriptive and never grant permission.
function hints(declaration: ToolPolicyDeclaration) {
  return {
    readOnlyHint: declaration.effect === "read",
    destructiveHint: isIrreversibleEffect(declaration.effect) || declaration.irreversible === true,
    openWorldHint: declaration.effect === "external",
  };
}

function unknownFields(tool: Listed) {
  return Object.keys(tool).some(k => !Object.hasOwn(descriptor.shape,k)) ||
    Object.keys(tool._meta ?? {}).some(k => k !== MCP_TOOL_SCOPES_META && k !== MCP_TOOL_ERROR_META) ||
    Object.keys(tool.annotations ?? {}).some(k => !["readOnlyHint", "destructiveHint", "openWorldHint"].includes(k));
}

function boundArguments(policy: ToolPolicyDeclaration, input: Json): boolean {
  const props = input.properties;
  return declaredArguments(policy).every(({ argument, field }) => {
    if (!props || typeof props !== "object" || Array.isArray(props) || !Object.hasOwn(props,argument)) return false;
    const p = (props as Json)[argument];
    return !field.startsWith("cardinality.") || !!p && typeof p === "object" &&
      ((p as Json).type === "array" || (p as Json).type === "integer");
  });
}

export function catalogRows(manifest: Manifest, tools: Listed[], coverage: CatalogReview["coverage"],
  proposal?: AppContract): CatalogEntryReview[] {
  const policy = new Map(manifest.mcp.tools.map(d => [d.name, d]));
  const visible = new Map(tools.map(t => [t.name, t]));
  const proposed = new Map(proposal?.tools.map(t => [t.name, t]));
  const newPolicy = new Map(proposal?.manifest.mcp.tools.map(t => [t.name, t]));
  const names = new Set([...policy.keys(), ...visible.keys(), ...proposed.keys()]);
  return [...names].sort().map(tool => {
    const declaration = policy.get(tool), seen = visible.get(tool), next = proposed.get(tool);
    const needs: CatalogEntryReview["needs"] = [];
    if (seen && !declaration) needs.push("policy");
    if (!CLIENT_TOOL_NAME.test(federatedToolName(manifest.id, tool))) needs.push("name");
    const requests = closed(seen?.inputSchema), replies = closed(seen?.outputSchema);
    const held = scopes.safeParse(seen?._meta?.[MCP_TOOL_SCOPES_META]);
    if (seen) {
      if (!seen.description?.trim() || seen.description.length > 2048) needs.push("description");
      if (!held.success) needs.push("scopes");
      else if (held.data.some(k => !manifest.auth.scopes.includes(k) ||
        (PERSON_SCOPES as readonly string[]).includes(k))) needs.push("installationScopes");
      if (!requests) needs.push("inputShape");
      if (!replies) needs.push("outputShape");
      if (declaration && !boundArguments(declaration, seen.inputSchema)) needs.push("policyArguments");
      if (seen._meta?.[MCP_TOOL_ERROR_META] !== 1) needs.push("errorProfile");
      if (declaration && !equal(seen.annotations, hints(declaration))) needs.push("annotations");
      if (unknownFields(seen)) needs.push("extensions");
    }
    const row: CatalogEntryReview = {
      tool, declared: !!declaration,
      observation: seen ? "listed" : coverage === "view" ? "unobserved" : "unlisted", needs,
    };
    if (proposal) row.candidate = next ? {
      present: true,
      description: different(seen?.description, next.description),
      annotations: different(seen?.annotations, hints(newPolicy.get(tool)!)),
      scopes: different(held.data, next.scopes),
      input: compare(seen?.inputSchema, requests, next.inputSchema, false),
      output: compare(seen?.outputSchema, replies, next.outputSchema, true),
    } : { present: false };
    return row;
  });
}
