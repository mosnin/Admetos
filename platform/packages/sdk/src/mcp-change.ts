import { z } from "zod";
import { createApprovalScope, type DeliveryCheck } from "./mcp-approval.js";
import {
  ApprovalHandle, INDETERMINATE_META, MCP_CHANGE_ARGUMENT_BYTES, MCP_CHANGE_RESPONSE_META, MCP_CHANGE_TTL_MS,
  COMPENSATION_META, ETAG_META, JOURNAL_META,
  MCP_RECEIPT_META, McpChangeCheck, McpChangeDraft, McpChangeRequest, PENDING_APPROVAL_META, PendingApproval,
  RETURNS_CREDENTIAL_META, ReceiptId, TaintLabel, UNTRUSTED_OUTPUT_META, canonicalJson, mcpChangeCommitment,
  mcpChangeDeadline, mcpChangeIntent, mcpChangeResponseId, mcpDigest, splitFederatedToolName, hasMcpInputFields,
} from "@admetos/contracts";
import type { GatewayReply } from "./mcp-client.js";
import { fields, json, freezeReview } from "./mcp-review-input.js";
import { argumentNamesMatch, portableSchema, record } from "./mcp-wire.js";

/** Keep this object local. The proposal is for review in a trusted host.
 * It contains exact business data but no token, nonce or usable guard. */
export interface GatewayChangeReview {
  readonly server: string;
  readonly change: Readonly<McpChangeDraft>;
  readonly check: Readonly<Omit<McpChangeCheck, "ifChangeMatches">>;
}
export interface GatewayChangeInput {
  signal: AbortSignal;
  token: string;
  change: McpChangeDraft;
  /** Require the original host and a fresh approval comparison if held. */
  requireApprovalCheck?: true;
}
export interface GatewayChangeSubmission {
  signal: AbortSignal;
  token: string;
  review: GatewayChangeReview;
}
export type GatewayChangeResult =
  | { status: "returned" | "tool_error"; receipt: string; result: Record<string, unknown> }
  | { status: "pending_approval"; requiresApprovalCheck?: true; receipt: string; approval: { id: string; expiresAt: string }; reasons: PendingApproval["reasons"] }
  | { status: "unconfirmed"; reason: "transport" | "reply" | "indeterminate" | "no_receipt"; httpStatus?: number };

type Source = { signal: AbortSignal; token?: string };
type Review = Omit<GatewayChangeInput, "token"> & Source;
type Submit = Omit<GatewayChangeSubmission, "token"> & Source;
type Send = (source: Source, params: { name: "admetos_describe" | "admetos_change" | "admetos_approval"; arguments: Record<string, unknown> }) => Promise<GatewayReply>;
type Entry = { request: McpChangeRequest; response: string; argumentsHash: string; binding?: string };

function invalid() {
  return new TypeError("Use an exact, unexpired change review on the original connection");
}
export function checkChangeTime(guard: string) {
  const left = mcpChangeDeadline(guard) - Date.now();
  if (left <= 0 || left > MCP_CHANGE_TTL_MS + 5000) throw invalid();
}
function source(request: Source, session: boolean) {
  const { signal, token } = request;
  if (!(signal instanceof AbortSignal) ||
      (session ? token !== undefined : typeof token !== "string" || !token || /\s/.test(token))) throw invalid();
  signal.throwIfAborted();
  return { signal, token };
}
function localBinding(nonce: string, token?: string) {
  return token ? mcpDigest(["admetos.client-change/v1", nonce, token]) : undefined;
}
function snapshot(input: McpChangeDraft) {
  const keys = fields(input, ["name", "idempotencyKey", "arguments", "mandate", "untrustedInput"]);
  const copy = {
    name: keys.name, idempotencyKey: keys.idempotencyKey,
    arguments: json(keys.arguments, MCP_CHANGE_ARGUMENT_BYTES),
    ...(Object.hasOwn(keys, "untrustedInput") ? { untrustedInput: json(keys.untrustedInput, 4096) } : {}),
    ...(Object.hasOwn(keys, "mandate") ? { mandate: json(keys.mandate, 256) } : {}),
  };
  const parsed = McpChangeDraft.safeParse(copy);
  if (!parsed.success) throw invalid();
  return freezeReview(parsed.data);
}

function inspect(reply: GatewayReply, change: McpChangeDraft, intentId: string) {
  const { status, result, receipt, error } = reply;
  const failure = () => new Error("Unconfirmed change preview");
  if (status !== 200 || error || receipt || !result || (result.isError !== undefined && result.isError !== false) ||
      !record(result._meta) || Object.keys(result._meta).some(k => k.toLowerCase().startsWith("com.admetos/")) ||
      !Array.isArray(result.content) || result.content.length !== 1 || !record(result.content[0]) || result.content[0].type !== "text" ||
      result.content[0].text !== JSON.stringify(result.structuredContent)) throw failure();
  const parsed = McpChangeCheck.safeParse(result.structuredContent);
  if (!parsed.success || parsed.data.mode !== "private" || parsed.data.name !== change.name ||
      parsed.data.intentId !== intentId || canonicalJson(parsed.data) !== canonicalJson(result.structuredContent)) throw failure();
  const { ifChangeMatches, ...check } = parsed.data;
  const { inputSchema: schema, outputSchema } = check.details;
  const supplies = record(schema.properties) && Object.hasOwn(schema.properties, "idempotencyKey");
  const args = supplies ? { ...change.arguments, idempotencyKey: change.idempotencyKey } : change.arguments;
  if (check.suppliesProductKey !== supplies || !portableSchema(schema) || (outputSchema && !portableSchema(outputSchema)) ||
      !argumentNamesMatch(schema, args)) throw failure();
  checkChangeTime(ifChangeMatches);
  return { check, ifChangeMatches, args };
}

function unconfirmed(reason: Extract<GatewayChangeResult, { status: "unconfirmed" }>["reason"], httpStatus?: number): GatewayChangeResult {
  return { status: "unconfirmed", reason, ...(httpStatus !== undefined ? { httpStatus } : {}) };
}

// Only the gateway can add this namespace. Unknown controls require
// an SDK upgrade before a reviewed outcome can be treated as confirmed.
const controls = new Set<string>([
  MCP_CHANGE_RESPONSE_META, MCP_RECEIPT_META, INDETERMINATE_META, PENDING_APPROVAL_META,
  UNTRUSTED_OUTPUT_META, COMPENSATION_META, JOURNAL_META, ETAG_META,
]);
const held = PendingApproval.strict().extend({
  receipt: z.strictObject({ id: ReceiptId, at: z.string().datetime() }),
});
function content(row: unknown) {
  if (!record(row)) return false;
  switch (row.type) {
    case "text": return typeof row.text === "string";
    case "audio":
    case "image": return typeof row.data === "string" && typeof row.mimeType === "string";
    case "resource_link": return typeof row.uri === "string" && typeof row.name === "string";
    case "resource": return record(row.resource) && typeof row.resource.uri === "string" &&
      (typeof row.resource.text === "string" || typeof row.resource.blob === "string");
    default: return false;
  }
}

/** Treat a returned result, an approval request and lost evidence as
 * separate outcomes. No outcome is a signal to try again. */
function resultFor(review: DeliveryCheck, responseId: string, response: GatewayReply,
  submission?: { server: string; argumentsHash: string; requiresApprovalCheck?: true }): GatewayChangeResult {
  const { status, result, receipt, error } = response;
  const uncertain = () => unconfirmed("reply", status);
  if (status !== 200 || error || !result || !record(result._meta) ||
      result._meta[MCP_CHANGE_RESPONSE_META] !== responseId || Object.hasOwn(result._meta, RETURNS_CREDENTIAL_META) ||
      (result.isError !== undefined && typeof result.isError !== "boolean") ||
      (result.structuredContent !== undefined && !record(result.structuredContent)) ||
      !Array.isArray(result.content) || !result.content.every(content)) return uncertain();
  const meta = result._meta;
  if (Object.keys(meta).some(k => /^com\.admetos(?:\/|$)/i.test(k) && !controls.has(k))) return uncertain();
  if (Object.hasOwn(meta, INDETERMINATE_META)) return unconfirmed("indeterminate", status);
  if (Object.hasOwn(meta, PENDING_APPROVAL_META)) {
    const parsed = held.safeParse(result.structuredContent);
    if (!submission || !parsed.success || meta[PENDING_APPROVAL_META] !== true || result.isError !== true || receipt ||
        canonicalJson(parsed.data) !== canonicalJson(result.structuredContent) ||
        Object.keys(meta).some(k => controls.has(k) && k !== PENDING_APPROVAL_META && k !== MCP_CHANGE_RESPONSE_META)) return uncertain();
    const pending = parsed.data;
    const { approval } = pending;
    if (!approval || pending.requiresApprovalCheck !== submission.requiresApprovalCheck ||
        !ApprovalHandle.safeParse(approval.id).success ||
        pending.tool !== review.change.name || pending.argumentsHash !== submission.argumentsHash ||
        !pending.obligations.some(o => o.type === "approval") ||
        pending.obligations.some(o => o.type === "approval" && o.argumentsHash !== submission.argumentsHash) ||
        !(Date.parse(approval.expiresAt) > Date.parse(pending.receipt.at))) return uncertain();
    const endpoint = submission.server + "/approvals/" + approval.id;
    if (approval.url !== endpoint && approval.url !== submission.server.replace(/\/all$/, "") + "/approvals/" + approval.id) return uncertain();
    return { status: "pending_approval", receipt: pending.receipt.id, reasons: pending.reasons,
      ...(submission.requiresApprovalCheck && { requiresApprovalCheck: true as const }),
      approval: { id: approval.id, expiresAt: approval.expiresAt } };
  }
  if (!receipt) return unconfirmed("no_receipt", status);
  if (meta[MCP_RECEIPT_META] !== receipt) return uncertain();
  if (review.check.details.output === "untrusted") {
    const parsed = TaintLabel.strict().safeParse(meta[UNTRUSTED_OUTPUT_META]);
    if (!parsed.success || parsed.data.app !== review.check.app ||
        parsed.data.tool !== splitFederatedToolName(review.change.name)?.tool) return uncertain();
  } else if (Object.hasOwn(meta, UNTRUSTED_OUTPUT_META)) return uncertain();
  return { status: result.isError ? "tool_error" : "returned", receipt, result };
}

export function createChangeScope(server: string, send: Send, session?: AbortSignal) {
  const approvals = createApprovalScope(send, session, source, (target, expected, reply) => {
    const result = resultFor(target, expected, reply);
    if (result.status === "pending_approval") throw invalid();
    return result;
  });
  let entries = new WeakMap<GatewayChangeReview, Entry>();
  session?.addEventListener("abort", () => { entries = new WeakMap(); }, { once: true });
  function check(signal: AbortSignal) {
    signal.throwIfAborted();
    session?.throwIfAborted();
  }
  return {
    inspectApproval: approvals.inspectApproval,
    resumeChange: approvals.resumeChange,
    discardApproval: approvals.discardApproval,
    discard(review: GatewayChangeReview) { return entries.delete(review); },
    async review(input: Review): Promise<GatewayChangeReview> {
      const copy = fields(input, session ? ["signal", "change", "requireApprovalCheck"] : ["token", "signal", "change", "requireApprovalCheck"]);
      if (Object.hasOwn(copy, "requireApprovalCheck") && copy.requireApprovalCheck !== true) throw invalid();
      const options = copy.requireApprovalCheck ? { requireApprovalCheck: true as const } : {};
      const context = source(copy, !!session);
      check(context.signal);
      const change = snapshot(copy.change);
      const { name, idempotencyKey, ...payload } = change;
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
      const [commitment, binding] = await Promise.all([
        mcpChangeCommitment(payload, nonce), localBinding(nonce, context.token),
      ]);
      const intentId = await mcpChangeIntent(name, idempotencyKey, commitment);
      check(context.signal);
      let reply: GatewayReply;
      try {
        reply = await send(context, { name: "admetos_describe", arguments: { name, idempotencyKey, previewChange: { commitment, ...options } } });
      } catch { throw Error("Unconfirmed change preview"); }
      check(context.signal);
      const { check: observed, ifChangeMatches, args } = inspect(reply, change, intentId);
      if (observed.requiresApprovalCheck !== copy.requireApprovalCheck) throw new Error("Unconfirmed approval mode");
      if (observed.restrictedInputs && !hasMcpInputFields(observed.restrictedInputs, args)) {
        throw new Error("This connection requires explicit change inputs. Check the limits in Accounts.");
      }
      if (observed.requiresApproval && change.mandate) {
        throw new Error("Independent approval required. Remove the mandate and review a new intent.");
      }
      const request = McpChangeRequest.parse({ ...change, ...options, ifChangeMatches, privateNonce: nonce });
      const [response, argumentsHash] = await Promise.all([mcpChangeResponseId(request), mcpDigest(args)]);
      check(context.signal);
      const review = freezeReview({ server, change, check: observed });
      entries.set(review, { request, response, argumentsHash, binding });
      return review;
    },

    async submit(input: Submit): Promise<GatewayChangeResult> {
      const copy = fields(input, session ? ["signal", "review"] : ["token", "signal", "review"]);
      const { review } = copy;
      const entry = entries.get(review);
      if (!entry) throw invalid();
      // No await, access to the token, refresh or transport before deletion.
      entries.delete(review);
      const context = source(copy, !!session);
      check(context.signal);
      if (entry.binding !== await localBinding(entry.request.privateNonce!, context.token)) throw invalid();
      check(context.signal);
      checkChangeTime(entry.request.ifChangeMatches);
      let reply: GatewayReply;
      try {
        reply = await send(context, { name: "admetos_change", arguments: entry.request });
        check(context.signal);
      } catch { return unconfirmed("transport"); }
      try {
        const result = freezeReview(resultFor(review, entry.response, reply, {
          server, argumentsHash: entry.argumentsHash, requiresApprovalCheck: review.check.requiresApprovalCheck,
        }));
        if (result.status === "pending_approval" && review.check.requiresApprovalCheck) {
          await approvals.remember(result, review, entry.request, held.parse(reply.result?.structuredContent), context);
        }
        return result;
      } catch { return unconfirmed("reply"); }
    },
  };
}
