import {
  MCP_SCOPES, MCP_STATELESS_VERSION, McpReadTicket, McpAdoptionPlan, canonicalJson, federatedToolName,
  ToolPolicyDeclaration, isMcpPilotRead, mcpDigest, nativeMcpName,
} from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk/manifest";
import { record } from "@admetos/sdk/mcp-wire";
import { reviewMcpProduct } from "./mcp-review.js";

const problem = (message: string) => ({ ok: false as const, problems: [message] });

/** Produce an offline worksheet, not an access grant. Keep URLs,
 * descriptions, argument values, registration data and credentials out.
 * Bind the decisions to the entire input, including extension fields. */
export async function planMcpAdoption(input: unknown) {
  const source = checkManifest(input);
  if (!source.ok) return problem("Resolve the base manifest errors before planning MCP adoption.");
  const { id, auth, mcp } = source.manifest;
  if (id === "admetos" || !mcp?.tools.length) return problem("Provide a product manifest with declared MCP tools.");
  const plan: McpAdoptionPlan = {
    format: "admetos.mcp-plan/v1" as const,
    app: id,
    source: await mcpDigest(input),
    currentProtocol: mcp.protocolVersion ?? null,
    targetProtocol: MCP_STATELESS_VERSION,
    installationScopes: [...new Set(auth.scopes.filter(s => MCP_SCOPES.includes(s)))].sort(),
    agentScopes: [...new Set(auth.agents?.scopes ?? [])].sort(),
    tools: mcp.tools.map(t => ({
      tool: t.name,
      name: federatedToolName(id, t.name),
      nativeName: nativeMcpName(id, t.name) ?? null,
      effect: t.effect,
      ...(t.readTicket && { readTicket: t.readTicket }),
      issuesCredential: t.credential === true,
      needsOperationKey: t.effect !== "read",
      access: t.access ?? null,
    })),
  };
  return { ok: true as const, plan };
}

/** The source of a draft determines which entries are immutable. A
 * detached draft can only fill blanks until the original is supplied.
 * Never infer authority from the hash printed on the worksheet. */
export async function resumeMcpAdoption(draft: unknown, source?: unknown) {
  const invalid = () => problem("The worksheet is invalid, changed beyond missing access fields or is stale. Generate a fresh plan.");
  const parsed = McpAdoptionPlan.safeParse(draft);
  if (!parsed.success || canonicalJson(parsed.data) !== canonicalJson(draft)) return invalid();
  const plan = parsed.data;
  if (source === undefined) return { ok: true as const, plan, verified: false, locked: plan.tools.map(t => t.access !== null) };
  const expected = await planMcpAdoption(source);
  if (!expected.ok) return expected;
  const tools = expected.plan.tools.map((t, i) => ({ ...t, access: t.access ?? plan.tools[i]?.access }));
  if (canonicalJson(plan) !== canonicalJson({ ...expected.plan, tools })) return invalid();
  return { ok: true as const, plan, verified: true, locked: expected.plan.tools.map(t => t.access !== null) };
}

/** UI hint for a source-matched worksheet. Preparation independently checks
 * the complete source, selected names, decisions and exported listing. */
export function pilotRead(entry: McpAdoptionPlan["tools"][number], original: unknown): boolean {
  const policy = ToolPolicyDeclaration.safeParse(original);
  return entry.access !== null && !!entry.nativeName && entry.effect === "read" &&
    !entry.issuesCredential && policy.success && policy.data.name === entry.tool &&
    isMcpPilotRead({ ...policy.data, access: entry.access });
}

/** Only fill previously absent access fields. No generated roles, no
 * blanket granting a scope to every tool, and no automatic approval.
 * Require an independent combined listing before emitting a candidate. */
export function prepareMcpAdoption(input: unknown, plan: unknown, listing: unknown) {
  return prepare(input, plan, listing, null);
}

/** A separate, explicit action for an unversioned product with no existing
 * access decisions. No fallback to a full release, even on a missing list. */
export function prepareMcpPilot(input: unknown, plan: unknown, listing: unknown, only: readonly string[], readTicket?: McpReadTicket) {
  return prepare(input, plan, listing, only ?? [], readTicket);
}

/** @internal Derive a provisional selection for schema compilation only.
 * Never export that selection from the CLI or the package entry point. */
export async function selectMcpTools(input: unknown, plan: unknown, names: readonly string[] | null, readTicket?: McpReadTicket) {
  if (readTicket !== undefined && (names === null || !McpReadTicket.safeParse(readTicket).success)) {
    return problem("Choose a supported read ticket requirement for the pilot.");
  }
  if (names !== null && (!Array.isArray(names) || !names.length || names.length > 500 ||
      names.some(s => typeof s !== "string") || new Set(names).size !== names.length)) {
    return problem("Choose individual read tools once each for the pilot.");
  }
  const only = names === null ? null : new Set(names);
  const resumed = await resumeMcpAdoption(plan, input);
  if (!resumed.ok) return resumed;
  if (!resumed.verified || !record(input) || !record(input.mcp) || !Array.isArray(input.mcp.tools)) {
    return problem("Provide the original manifest.");
  }
  if (only && (resumed.plan.currentProtocol !== null || resumed.locked.some(Boolean) || only.size >= resumed.plan.tools.length)) {
    return problem("A pilot requires a strict subset of a legacy product without current access declarations.");
  }
  const tools = [];
  const selected: string[] = [];
  const explicitUntrusted: string[] = [];
  const deferred: string[] = [];
  for (const [index, entry] of resumed.plan.tools.entries()) {
    if (only && !only.has(entry.tool)) {
      deferred.push(entry.tool);
      continue;
    }
    const original: unknown = input.mcp.tools[index];
    if (!record(original) || !entry.access) return problem("Review scopes and principals for " + entry.tool + ".");
    if (only && !pilotRead(entry, original)) return problem(entry.tool + " is outside the read-only pilot rules.");
    selected.push(entry.tool);
    // Annotate the existing SDK default only on a new opt-in, fixed-ticket pilot.
    // pilotRead rejects trusted output before this projection.
    const annotate = readTicket === "fixed-single-use" && original.output === undefined;
    if (annotate) explicitUntrusted.push(entry.tool);
    tools.push({
      ...original, access: entry.access, ...(readTicket && { readTicket }),
      ...(annotate && { output: "untrusted" as const }),
    });
  }
  if (only && selected.length !== only.size) return problem("Choose exact local tool names from this worksheet.");
  const candidate = { ...input, mcp: { ...input.mcp, protocolVersion: MCP_STATELESS_VERSION, tools } };
  return { ok: true as const, candidate, selected, deferred, explicitUntrusted, source: resumed.plan.source };
}

async function prepare(input: unknown, plan: unknown, listing: unknown, only: readonly string[] | null, readTicket?: McpReadTicket) {
  const selection = await selectMcpTools(input, plan, only, readTicket);
  if (!selection.ok) return selection;
  const { candidate, selected, deferred, source } = selection;
  if (listing === undefined) return problem("Supply a combined listing from the candidate product.");
  if (only) {
    const entries = record(listing) ? listing.tools : listing;
    if (!Array.isArray(entries) || entries.length !== selected.length || !entries.every(t => {
      if (!record(t) || !record(t.annotations)) return false;
      const { readOnlyHint, destructiveHint, openWorldHint } = t.annotations;
      return readOnlyHint === true && (destructiveHint === undefined || destructiveHint === false) &&
        (openWorldHint === undefined || openWorldHint === false);
    })) return problem("Supply only the selected tools with explicit read-only annotations and no destructive or external hints.");
  }
  const result = await reviewMcpProduct(candidate, { previous: input, listing });
  if (!result.ok) return result;
  return { ok: true as const, candidate, report: {
    app: result.app, toolCount: result.toolCount, listingChecked: result.listingChecked,
    registeredBinding: result.registeredBinding, runtimeChecked: false as const, approved: false as const,
    ...(only ? {
      mode: "read-pilot" as const, selected, deferred, source, ...(readTicket && { readTicket, explicitUntrusted: selection.explicitUntrusted }),
      candidateDigest: await mcpDigest(candidate), definitionDigest: await mcpDigest(result.definitions),
    } : {}),
  } };
}
