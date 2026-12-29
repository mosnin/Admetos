import { z } from "zod";
import {
  MCP_SELECTION_FORMAT, McpBoundary, Sha256Ref, canonicalJson, compareMcpBoundaries, mcpGraphSelection, mcpInputRuleCount,
  mcpBoundaryApplies, mcpBoundaryBytes, MCP_READ_GRANT_MAX, MCP_READ_LIST_BYTES,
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

async function verify({ bytes, expected }: McpReceiptFile) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 2 || bytes.byteLength > MCP_RECEIPT_BYTES ||
      !Sha256Ref.safeParse(expected).success) return;
  const copy = new Uint8Array(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
  if ("sha256:" + Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") !== expected) return;
  // Preserve a BOM so it fails the exact text check. Canonical equality
  // also excludes duplicate fields, suffixes and alternate encodings.
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(copy);
  const file = Receipt.parse(parseJson(text));
  const kind = file.target[0];
  if (canonicalJson(file) !== text || !mcpBoundaryApplies(kind, file.boundary) ||
      (mcpFixedReadBoundary(file.boundary) && file.revision !== 1) ||
      new TextEncoder().encode(JSON.stringify(file.boundary)).length > mcpBoundaryBytes(kind)) return;
  if (file.boundary.mode === "custom" && file.boundary.fixedReadListDigest !== undefined) {
    const lifetime = file.boundary.expiresAt! * 1000 - file.updatedAt;
    if (lifetime <= 0 || lifetime > 30 * 86400_000) return;
  }
  return file;
}

function counts(b: McpBoundary) {
  const apps = b.mode === "custom" ? b.apps : [];
  return {
    mode: b.mode,
    ...(b.inputLimits && { inputRules: mcpInputRuleCount(b.inputLimits), limitedProducts: b.inputLimits.length }),
    ...(b.changeApproval && { changeApproval: b.changeApproval }),
    ...(b.requireChangeReview && { requireChangeReview: true as const }),
    ...(b.safety ? { safety: b.safety, savedGraphReads: mcpGraphSelection({ ...b, safety: undefined }).length } : {}),
    selectedApps: apps.length,
    graphReads: mcpGraphSelection(b).length,
    selectedTools: apps.reduce((n, a) => n + a.tools.length, 0),
    selectedScopes: apps.reduce((n, a) => n + a.scopes.length, 0),
    ...(b.mode === "custom" && b.readGrantLimit !== undefined ? { readGrantLimit: b.readGrantLimit } : {}),
    savedReviews: b.clients?.approved.length ?? 0,
  };
}

const readList = z.string().min(1).max(MCP_READ_LIST_BYTES);
const Expectation = z.discriminatedUnion("target", [
  z.strictObject({ target: z.literal("key"), readList, readGrantLimit: z.int().positive().max(MCP_READ_GRANT_MAX).nullable(),
    readInputs: z.string().min(2).max(MCP_FIXED_INPUT_BYTES).optional(),
    allowGrouped: z.literal(true).optional() }).refine(e => !e.allowGrouped || !e.readInputs),
  z.strictObject({ target: z.literal("client"), readList }),
  z.strictObject({ target: z.literal("agent"), readList }),
]);

/** For a key, null explicitly requires the absence of a lifetime ceiling.
 * Expect the complete fixed list unless the caller consciously allows
 * an older or editable key with only per-app evidence. */
export type McpReceiptExpectation = z.infer<typeof Expectation>;

async function matchExpectation(file: z.output<typeof Receipt>, expected: McpReceiptExpectation) {
  const list = parseMcpReadList(expected.readList);
  if (!list || list.principal !== (expected.target === "agent" ? "agent" : "person")) return "invalid_expectation";
  if (file.target[0] !== expected.target) return "different_kind";
  const b = file.boundary;
  if (b.mode !== "custom" || b.graph) return "different_selection";
  if (expected.target === "key" && (b.readGrantLimit ?? null) !== expected.readGrantLimit) return "different_limit";
  const grouped = mcpReadGroups(list);
  if (grouped.length !== b.apps.length) return "different_selection";
  const saved = new Map(b.apps.map(a => [a.app, a]));
  const same = (actual: string[], ordered: string[]) => actual.length === ordered.length &&
    actual.slice().sort().every((value, i) => value === ordered[i]);
  for (const group of grouped) {
    const savedApp = saved.get(group.app);
    if (!savedApp || !same(savedApp.tools, group.tools) || !same(savedApp.scopes, group.scopes)) return "different_selection";
  }
  if (expected.target === "key" && file.target[0] === "key") {
    if (b.fixedReadListDigest === undefined) {
      if (!expected.allowGrouped) return "missing_commitment";
    } else if (await mcpFixedReadListDigest(file.organizationId, file.target[1], file.target[2], list) !== b.fixedReadListDigest) {
      return "different_assignment";
    }
    if (b.fixedReadInputs) {
      if (!expected.readInputs) return "missing_inputs";
      const table = await mcpFixedReadInputs(expected.readInputs, list.rows.map(row => row.name), b.fixedReadInputs.nonce);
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
    ...counts(b), requiresSelection: b.requireSelection === true, hasClientRules: !!b.clients,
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
    before: { revision: before.revision, ...counts(before.boundary) },
    after: { revision: after.revision, ...counts(after.boundary) },
    skippedRevisions: after.revision - before.revision - 1,
    ...compareMcpBoundaries(kind, before.boundary, after.boundary),
  } as const;
}
