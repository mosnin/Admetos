import { z } from "zod";
import {
  AgentId, MCP_SELECTION_FORMAT, McpAgentRule, mcpAgentRule, McpAgentRequirement, McpBoundary, Sha256Ref, canonicalJson, compareMcpBoundaries, mcpGraphSelection, mcpInputRuleCount,
  mcpBoundaryApplies, mcpBoundaryBytes, MCP_READ_GRANT_MAX, MCP_READ_LIST_BYTES,
  McpOAuthTicketReceipt, mcpOAuthReadListDigest, type McpReadList,
  MCP_FIXED_INPUT_BYTES, mcpFixedReadInputs, mcpFixedReadBoundary, mcpFixedReadListDigest, mcpReadGroups, parseMcpReadList,
} from "@admetos/contracts";
import { parseJson } from "@admetos/sdk/mcp-wire";

// Room for the canonical envelope, two opaque ids and a client URL.
export const MCP_RECEIPT_BYTES = 544 * 1024;
const opaque = z.string().min(1).max(8192).regex(/^[^\u0000-\u001f\u007f]+$/);
const Receipt = z.strictObject({
  format: z.literal(MCP_SELECTION_FORMAT),
  organizationId: opaque,
  target: z.union([
    z.tuple([z.literal("workspace")]),
    z.tuple([z.enum(["team", "agent", "person"]), opaque]),
    z.tuple([z.enum(["key", "client"]), opaque, opaque]),
  ]),
  revision: z.int().positive(),
  updatedAt: z.int().nonnegative(),
  nonce: z.uuidv4(),
  boundary: McpBoundary,
});
export interface McpReceiptFile {
  bytes: Uint8Array;
  /** From the independent audit entry, never from the supplied file. */
  expected: string;
}

async function canonicalReceipt<T extends z.ZodType>({ bytes, expected }: McpReceiptFile, schema: T): Promise<z.output<T> | undefined> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 2 || bytes.byteLength > MCP_RECEIPT_BYTES ||
      !Sha256Ref.safeParse(expected).success) return;
  const copy = new Uint8Array(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
  if ("sha256:" + Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") !== expected) return;
  // Preserve a BOM so it fails the exact text check. Canonical equality
  // also excludes duplicate fields, suffixes and alternate encodings.
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(copy);
  const file = schema.parse(parseJson(text));
  if (canonicalJson(file) === text) return file;
}

async function verify(input: McpReceiptFile) {
  const file = await canonicalReceipt(input, Receipt);
  if (!file) return;
  const kind = file.target[0];
  if (!mcpBoundaryApplies(kind, file.boundary) ||
      (mcpFixedReadBoundary(file.boundary) && file.revision !== 1) ||
      new TextEncoder().encode(JSON.stringify(file.boundary)).length > mcpBoundaryBytes(kind)) return;
  if (file.boundary.mode === "custom" && file.boundary.fixedReadListDigest !== undefined) {
    const lifetime = file.boundary.expiresAt! * 1000 - file.updatedAt;
    if (lifetime <= 0 || lifetime > 30 * 86400_000) return;
  }
  return file;
}

function counts(b: McpBoundary, kind: z.output<typeof Receipt>["target"][0]) {
  const apps = b.mode === "custom" ? b.apps : [];
  return {
    mode: b.mode,
    ...(kind === "agent" ? { agentRule: b.agentReads ?? "inherit" as const } :
      kind === "workspace" ? { agentRule: mcpAgentRule(b.clients) } : {}),
    ...(b.inputLimits && { inputRules: mcpInputRuleCount(b.inputLimits), limitedProducts: b.inputLimits.length }),
    ...(b.changeApproval && { changeApproval: b.changeApproval }),
    ...(b.requireChangeReview && { requireChangeReview: true as const }),
    ...(b.safety ? { safety: b.safety, savedGraphReads: mcpGraphSelection({ ...b, safety: undefined }).length } : {}),
    selectedApps: apps.length,
    graphReads: mcpGraphSelection(b).length,
    selectedTools: apps.reduce((n, a) => n + a.tools.length, 0),
    selectedScopes: apps.reduce((n, a) => n + a.scopes.length, 0),
    ...(b.mode === "custom" && b.readGrantLimit !== undefined ? { readGrantLimit: b.readGrantLimit } : {}),
    ...(b.mode === "custom" && b.oncePerTool ? { oncePerTool: true as const } : {}),
    ...(b.mode === "custom" && b.fixedReadInputs?.issueTogether && { issueTogether: true as const }),
    savedReviews: b.clients?.approved.length ?? 0,
    ...(b.clients?.requireOAuthTickets && { requireOAuthTickets: true as const }),
    ...(b.clients?.requireKeyTickets && { requireKeyTickets: true as const }),
  };
}

const readList = z.string().min(1).max(MCP_READ_LIST_BYTES);
const Expectation = z.discriminatedUnion("target", [
  z.strictObject({ target: z.literal("key"), readList, readGrantLimit: z.int().positive().max(MCP_READ_GRANT_MAX).nullable(),
    readInputs: z.string().min(2).max(MCP_FIXED_INPUT_BYTES).optional(),
    oncePerTool: z.literal(true).optional(), issueTogether: z.literal(true).optional(), allowGrouped: z.literal(true).optional() })
    .refine(e => !e.issueTogether || e.oncePerTool === true)
    .refine(e => (!e.allowGrouped || !e.readInputs) && (!e.oncePerTool || (!!e.readInputs && !!e.readGrantLimit))),
  z.strictObject({ target: z.literal("client"), readList }),
  z.strictObject({ target: z.literal("agent"), readList, agentRule: McpAgentRequirement.or(z.literal("inherit")).optional() }),
]);

/** For a key, null explicitly requires the absence of a lifetime ceiling.
 * A numeric ceiling expects a shared budget unless oncePerTool is true.
 * Expect the complete fixed list unless the caller consciously allows
 * an older or editable key with only per-app evidence. */
export type McpReceiptExpectation = z.infer<typeof Expectation>;

function sameSelection(list: McpReadList, b: McpOAuthTicketReceipt["approval"]["boundary"] | Extract<McpBoundary, { mode: "custom" }>) {
  const grouped = mcpReadGroups(list);
  if (grouped.length !== b.apps.length) return false;
  const saved = new Map(b.apps.map(a => [a.app, a]));
  const same = (actual: string[], ordered: string[]) => actual.length === ordered.length &&
    actual.slice().sort().every((value, i) => value === ordered[i]);
  return grouped.every(group => {
    const app = saved.get(group.app);
    return !!app && same(app.tools, group.tools) && same(app.scopes, group.scopes);
  });
}

const OAuthExpectation = z.strictObject({
  readList, readInputs: z.string().min(2).max(MCP_FIXED_INPUT_BYTES), issueTogether: z.literal(true).optional(),
});
export type McpOAuthTicketExpectation = z.infer<typeof OAuthExpectation>;

/** The independent reference authenticates the original task. The two
 * private inputs are mandatory because this mode checks every assignment.
 * Never emit the ticket table, addresses, names or original values. */
export async function verifyMcpOAuthTicketReceipt(input: McpReceiptFile, expected: McpOAuthTicketExpectation) {
  let intent: McpOAuthTicketExpectation;
  try { intent = OAuthExpectation.parse(expected); }
  catch { return { ok: false, problem: "invalid_expectation" } as const; }
  const file = await canonicalReceipt(input, McpOAuthTicketReceipt).catch(() => undefined);
  if (!file) return { ok: false, problem: "invalid_receipt" } as const;
  try {
    const list = parseMcpReadList(intent.readList);
    if (!list || list.principal !== "person") return { ok: false, problem: "invalid_expectation" } as const;
    const { boundary, tickets } = file.approval;
    if (!sameSelection(list, boundary)) return { ok: false, problem: "different_selection" } as const;
    if (intent.issueTogether !== tickets.inputs.issueTogether) return { ok: false, problem: "different_group" } as const;
    const nonce = tickets.inputs.nonce;
    const digest = await mcpOAuthReadListDigest(file.organizationId, file.target[1], file.target[2], nonce, list);
    if (digest !== tickets.readListDigest) return { ok: false, problem: "different_assignment" } as const;
    const table = await mcpFixedReadInputs(intent.readInputs, list.rows.map(row => row.name), nonce, intent.issueTogether);
    if (!table) return { ok: false, problem: "invalid_expectation" } as const;
    if (canonicalJson(table) !== canonicalJson(tickets.inputs)) return { ok: false, problem: "different_inputs" } as const;
    return {
      ok: true, format: "admetos.oauth-ticket-check/v1", kind: "task", checked: "audit_and_exact_reads",
      apps: boundary.apps.length, tools: list.rows.length, oncePerTool: true, hasSelectionDeadline: true,
      ...(intent.issueTogether && { issueTogether: true as const }),
    } as const;
  } catch { return { ok: false, problem: "invalid_expectation" } as const; }
}

async function matchExpectation(file: z.output<typeof Receipt>, expected: McpReceiptExpectation) {
  const list = parseMcpReadList(expected.readList);
  if (!list || list.principal !== (expected.target === "agent" ? "agent" : "person")) return "invalid_expectation";
  if (file.target[0] !== expected.target) return "different_kind";
  const b = file.boundary;
  if (expected.target === "agent" && expected.agentRule !== undefined &&
      (b.agentReads ?? "inherit") !== expected.agentRule) return "different_agent_rule";
  if (b.mode !== "custom" || b.graph) return "different_selection";
  if (expected.target === "key" && (b.readGrantLimit ?? null) !== expected.readGrantLimit) return "different_limit";
  if (expected.target === "key" && b.oncePerTool !== expected.oncePerTool) return "different_allocation";
  if (expected.target === "key" && b.fixedReadInputs?.issueTogether !== expected.issueTogether) return "different_group";
  if (!sameSelection(list, b)) return "different_selection";
  if (expected.target === "key" && file.target[0] === "key") {
    if (b.fixedReadListDigest === undefined) {
      if (!expected.allowGrouped) return "missing_commitment";
    } else if (await mcpFixedReadListDigest(file.organizationId, file.target[1], file.target[2], list) !== b.fixedReadListDigest) {
      return "different_assignment";
    }
    if (b.fixedReadInputs) {
      if (!expected.readInputs) return "missing_inputs";
      const table = await mcpFixedReadInputs(expected.readInputs, list.rows.map(row => row.name), b.fixedReadInputs.nonce, expected.issueTogether);
      if (!table) return "invalid_expectation";
      if (canonicalJson(table) !== canonicalJson(b.fixedReadInputs)) return "different_inputs";
    } else if (expected.readInputs) return "different_inputs";
  }
}

/** Verify a canonical receipt against a separately trusted audit digest.
 * All lists can check the product-level scope unions. A fixed read list
 * commitment also checks each assignment. Neither file proves current
 * authority, current tool scopes or the actual effect of code. */
export async function verifyMcpReceipt(input: McpReceiptFile, expected?: McpReceiptExpectation) {
  // Snapshot the caller's expectation before yielding to digest the file.
  let selection: McpReceiptExpectation | undefined;
  if (expected !== undefined) {
    try { selection = Expectation.parse(expected); }
    catch { return { ok: false, problem: "invalid_expectation" } as const; }
  }
  const file = await verify(input).catch(() => undefined);
  if (!file) return { ok: false, problem: "invalid_receipt" } as const;
  if (selection) {
    const problem = await matchExpectation(file, selection).catch(() => "invalid_expectation" as const);
    if (problem) return { ok: false, problem } as const;
  }
  const b = file.boundary;
  const committed = b.mode === "custom" && b.fixedReadListDigest !== undefined;
  return {
    ok: true, format: "admetos.mcp.receipt-check/v1", kind: file.target[0], revision: file.revision,
    ...counts(b, file.target[0]), requiresSelection: b.requireSelection === true, hasClientRules: !!b.clients,
    hasSelectionDeadline: b.mode !== "off" && b.expiresAt !== undefined,
    hasListCommitment: committed, hasFixedInputs: b.mode === "custom" && !!b.fixedReadInputs,
    checked: !selection ? "audit" : committed ? "audit_and_exact_reads" : "audit_and_grouped_reads",
  } as const;
}

/** Offline comparison. Keep identifiers, timestamps, fingerprints, nonces,
 * names and file contents out of BOTH successful and failed results. */
export async function compareMcpReceipts(earlier: McpReceiptFile, later: McpReceiptFile) {
  const [before, after] = await Promise.all([verify(earlier).catch(() => undefined), verify(later).catch(() => undefined)]);
  if (!before) return { ok: false, problem: "invalid_earlier" } as const;
  if (!after) return { ok: false, problem: "invalid_later" } as const;
  if (before.organizationId !== after.organizationId || !before.target.every((v, i) => v === after.target[i])) {
    return { ok: false, problem: "different_target" } as const;
  }
  if (before.revision >= after.revision || before.nonce === after.nonce) {
    return { ok: false, problem: "revision_order" } as const;
  }
  if (mcpFixedReadBoundary(before.boundary)) {
    return { ok: false, problem: "immutable_key" } as const;
  }
  const kind = after.target[0];
  return {
    ok: true,
    format: "admetos.mcp.comparison/v1",
    kind,
    before: { revision: before.revision, ...counts(before.boundary, kind) },
    after: { revision: after.revision, ...counts(after.boundary, kind) },
    skippedRevisions: after.revision - before.revision - 1,
    ...compareMcpBoundaries(kind, before.boundary, after.boundary),
  } as const;
}

const AgentExpectation = z.strictObject({ rule: McpAgentRule, readList: readList.optional() });
export type McpAgentReceiptExpectation = z.infer<typeof AgentExpectation>;

/** Does the workspace's *saved* product selection cover each agent app,
 * binding, local name and per-app scope union? Ignore time, safety, live
 * declarations and credential class here. A missing named list is unknown. */
function coversAgentApps(parent: McpBoundary, agent: McpBoundary) {
  if (agent.mode !== "custom" || !agent.apps.length) return null;
  if (parent.mode !== "custom") return parent.mode === "inherit";
  const saved = new Map(parent.apps.map(p => [p.app, p]));
  return agent.apps.every(({ app, binding, tools, scopes }) => {
    const allowed = saved.get(app);
    if (!allowed || allowed.binding !== binding) return false;
    const names = new Set(allowed.tools), held = new Set(allowed.scopes);
    return tools.every(name => names.has(name)) && scopes.every(scope => held.has(scope));
  });
}

/** A pair of authenticated snapshots, not proof of simultaneous or live
 * authority. Resolve the two audit fingerprints independently. The caller
 * must obtain each fingerprint for the intended workspace, target and revision. */
export async function verifyMcpAgentReceipts(
  workspace: McpReceiptFile, agent: McpReceiptFile, expected: McpAgentReceiptExpectation,
) {
  let intent: McpAgentReceiptExpectation;
  try { intent = AgentExpectation.parse(expected); }
  catch { return { ok: false, problem: "invalid_expectation" } as const; }
  const [w, a] = await Promise.all([verify(workspace).catch(() => undefined), verify(agent).catch(() => undefined)]);
  if (!w || w.target[0] !== "workspace") return { ok: false, problem: "invalid_workspace_receipt" } as const;
  if (!a || a.target[0] !== "agent" || !AgentId.safeParse(a.target[1]).success) {
    return { ok: false, problem: "invalid_agent_receipt" } as const;
  }
  if (w.organizationId !== a.organizationId || w.nonce === a.nonce) {
    return { ok: false, problem: "unrelated_receipts" } as const;
  }
  const rule = mcpAgentRule(w.boundary.clients, a.boundary.agentReads);
  if (rule !== intent.rule) return { ok: false, problem: "different_combined_rule" } as const;
  const covered = coversAgentApps(w.boundary, a.boundary);
  if (intent.readList !== undefined) {
    const problem = await matchExpectation(a, { target: "agent", readList: intent.readList })
      .catch(() => "invalid_expectation" as const);
    if (problem) return { ok: false, problem } as const;
    if (!covered) return { ok: false, problem: "outside_workspace_selection" } as const;
  }
  const summary = ({ boundary: b, revision }: z.output<typeof Receipt>) => ({
    revision, mode: b.mode, ...(b.safety && { safety: b.safety }),
    hasSelectionDeadline: b.mode !== "off" && b.expiresAt !== undefined,
  });
  return {
    ok: true, format: "admetos.mcp.agent-receipts/v1",
    checked: intent.readList === undefined ? "credential_rules" : "credential_rules_and_grouped_reads",
    rule, workspace: { ...summary(w), rule: mcpAgentRule(w.boundary.clients) },
    agent: { ...summary(a), rule: a.boundary.agentReads ?? "inherit" },
    requiresSelection: !!w.boundary.requireSelection, coversAgentApps: covered,
  } as const;
}
