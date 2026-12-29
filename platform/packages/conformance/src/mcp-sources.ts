import { canonicalJson, McpAdoptionPlan, ToolPolicyDeclaration, type Scope } from "@admetos/contracts";
import { planMcpAdoption } from "./mcp-adoption.js";
import { distinctJson } from "./mcp-files.js";

export const MCP_SOURCE_BYTES = 4 * 1024 * 1024;
export interface McpSourceFile {
  bytes: Uint8Array;
  /** 'source' on an independently reviewed adoption worksheet. */
  expected: string;
}

type Row = Record<string, unknown>;
const fields = Object.keys(ToolPolicyDeclaration.shape).filter(k => k !== "name").sort();
const known = new Set(["name", ...fields]);
const other = (value: Row, skip: Set<string>) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !skip.has(key)));
const different = (a: unknown, b: unknown) => canonicalJson(a) !== canonicalJson(b);

async function open(file: McpSourceFile) {
  const { bytes, expected } = file;
  if (!(bytes instanceof Uint8Array) || bytes.length > MCP_SOURCE_BYTES || typeof expected !== "string") return;
  const raw = distinctJson(bytes) as Row;
  const review = await planMcpAdoption(raw);
  if (!review.ok || review.plan.source !== expected || !McpAdoptionPlan.safeParse(review.plan).success) return;
  // The validated manifest and worksheet describe the same ordered input.
  // Compare original fields too. Parsing into the schema alone loses extensions.
  const { auth, mcp, ...registration } = raw;
  const { url, protocolVersion, tools, ...extensions } = mcp as Row;
  const { scopes, agents } = auth as Row;
  const declared = tools as Row[];
  const plan = review.plan;
  const byName = new Map(plan.tools.map((item, i) => [item.tool, { item, raw: declared[i]! }]));
  return {
    app: plan.app, source: plan.source, byName, registration, auth, url, protocolVersion, extensions,
    scopes: scopes as Scope[], agents: (agents as { scopes: Scope[] } | undefined)?.scopes ?? [],
    undecided: plan.tools.filter(t => t.access === null).length,
  };
}

function delta(before: Scope[], after: Scope[]) {
  const a = new Set(before);
  const b = new Set(after);
  return {
    added: [...b].filter(s => !a.has(s)).sort(),
    removed: [...a].filter(s => !b.has(s)).sort(),
  };
}

type Snapshot = NonNullable<Awaited<ReturnType<typeof open>>>;
function compare(before: Snapshot, after: Snapshot) {
  const a = before.byName, b = after.byName;
  const changes = [];
  let added = 0, removed = 0, modified = 0;
  for (const tool of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const old = a.get(tool), next = b.get(tool);
    if (!old || !next) {
      if (next) added++; else removed++;
      changes.push({ tool, kind: next ? "added" as const : "removed" as const,
        from: old?.item.effect ?? null, to: next?.item.effect ?? null });
      continue;
    }
    if (!different(old.raw, next.raw)) continue;
    const changed = fields.filter(key => Object.hasOwn(old.raw, key) !== Object.hasOwn(next.raw, key) ||
      different(old.raw[key], next.raw[key]));
    if (different(other(old.raw, known), other(next.raw, known))) changed.push("extensions");
    modified++;
    changes.push({ tool, kind: "modified" as const, fields: changed,
      from: old.item.effect, to: next.item.effect });
  }
  const scopes = delta(before.scopes, after.scopes);
  const agentScopes = delta(before.agents, after.agents);
  const summary = {
    identical: before.source === after.source,
    before: a.size, after: b.size, added, removed, modified, unchanged: a.size - removed - modified,
    undecidedBefore: before.undecided, undecidedAfter: after.undecided,
    registrationChanged: different(before.registration, after.registration),
    authChanged: different(before.auth, after.auth),
    scopesAdded: scopes.added.length, scopesRemoved: scopes.removed.length,
    agentScopesAdded: agentScopes.added.length, agentScopesRemoved: agentScopes.removed.length,
    destinationChanged: before.url !== after.url,
    protocolChanged: before.protocolVersion !== after.protocolVersion,
    mcpExtensionsChanged: different(before.extensions, after.extensions),
    retainedOrderChanged: different([...a.keys()].filter(k => b.has(k)), [...b.keys()].filter(k => a.has(k))),
  };
  return {
    format: "admetos.mcp-source-comparison/v1" as const,
    app: before.app, from: before.source, to: after.source, summary, scopes, agentScopes, changes,
  };
}

/** Two pinned, complete local sources, including legacy manifests. Returns
 * a private change report. Never copies grants or edits either worksheet. */
export async function compareMcpSources(previous: McpSourceFile, current: McpSourceFile) {
  try {
    const [a, b] = await Promise.all([open(previous), open(current)]);
    if (a && b && a.app === b.app) return { ok: true as const, report: compare(a, b) };
  } catch {
    // Never echo validator paths, input values, unknown field names or parser text.
  }
  return { ok: false as const, problem: "invalid_source_pair" as const };
}
