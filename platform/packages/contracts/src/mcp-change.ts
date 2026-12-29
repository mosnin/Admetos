import { z } from "zod";
import { McpApprovalMinimum } from "./mcp-change-approval.js";
import { McpInputFields } from "./mcp-input-limits.js";
import { MCP_IDEMPOTENCY_KEY, mcpDigest } from "./mcp-access.js";
import { MCP_NATIVE_OPERATION_KEY, McpSearchDetails, splitFederatedToolName } from "./mcp.js";
import { canonicalMcpProductName } from "./mcp-read-check.js";
import { MandateId, PolicyEffect, Sha256Ref, TaintLabel, ToolPolicyDeclaration } from "./policy.js";

/** An equality check on one product action. This is never an approval,
 * authorization, reservation or proof of the client's review ceremony. */
export const MCP_CHANGE_VERSION = 1;
export const MCP_CHANGE_TTL_MS = 300_000;
export const MCP_CHANGE_ARGUMENT_BYTES = 64 * 1024;
export const MCP_CHANGE_NONCE = /^[0-9a-f]{64}$/;
export const MCP_CHANGE_MATCH = /^c1\.[1-9][0-9]{12}\.[0-9a-f]{64}$/;
export const McpChangeGuard = z.string().length(81).regex(MCP_CHANGE_MATCH);

const encoder = new TextEncoder();
const identity = {
  name: z.string().max(192).refine(value => !!canonicalMcpProductName(value)),
  idempotencyKey: z.string().max(200).regex(MCP_IDEMPOTENCY_KEY),
};
const reserved = [MCP_NATIVE_OPERATION_KEY, "idempotencyKey", "ifReadMatches", "ifChangeMatches", "privateNonce", "previewChange",
  "ifHeldMatches", "ifApprovalMatches", "requireApprovalCheck", "checkNonce"];

// The gateway has already decoded bounded JSON. The SDK supplies a plain
// detached snapshot. Avoid dropping arbitrary product-specific fields.
function plain(value: unknown, depth: number): boolean {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (typeof value !== "object" || depth >= 48) return false;
  return Object.entries(value).every(([key, v]) => key !== "__proto__" && plain(v, depth + 1));
}
const fields = {
  arguments: z.custom<Record<string, unknown>>(v => {
    if (!v || typeof v !== "object" || Array.isArray(v) || reserved.some(k => Object.hasOwn(v, k))) return false;
    try { return plain(v, 0) && encoder.encode(JSON.stringify(v)).length <= MCP_CHANGE_ARGUMENT_BYTES; }
    catch { return false; }
  }),
  mandate: MandateId.optional(),
  untrustedInput: TaintLabel.strict().optional(),
};
export const McpChangePayload = z.strictObject(fields);
export type McpChangePayload = z.infer<typeof McpChangePayload>;
export const McpChangeDraft = z.strictObject({ ...identity, ...fields });
export type McpChangeDraft = z.infer<typeof McpChangeDraft>;
export const McpChangePreview = z.strictObject({
  ...identity, previewChange: z.union([McpChangePayload, z.strictObject({ commitment: Sha256Ref.length(71), requireApprovalCheck: z.literal(true).optional() })]),
});
export type McpChangePreview = z.infer<typeof McpChangePreview>;
export const McpChangeRequest = z.strictObject({
  ...identity, ...fields, ifChangeMatches: McpChangeGuard, privateNonce: z.string().length(64).regex(MCP_CHANGE_NONCE).optional(),
  requireApprovalCheck: z.literal(true).optional(),
}).refine(r => !r.requireApprovalCheck || !!r.privateNonce);
export type McpChangeRequest = z.infer<typeof McpChangeRequest>;

/** In private mode the SDK withholds nonce and arguments until dispatch.
 * Inline mode is for clients that can copy a condition verbatim. */
export function mcpChangeCommitment(payload: McpChangePayload, privateNonce?: string) {
  const approved = McpChangePayload.parse(payload);
  if (privateNonce === undefined) return mcpDigest(["admetos.inline-change/v1", approved]);
  if (!MCP_CHANGE_NONCE.test(privateNonce)) throw TypeError("Expected a fresh private nonce");
  return mcpDigest(["admetos.private-change/v1", privateNonce, approved]);
}
export function mcpChangeIntent(name: string, idempotencyKey: string, commitment: string) {
  return mcpDigest(["admetos.change-intent/v1", name, idempotencyKey, commitment]);
}
export function mcpChangeDeadline(condition: string) {
  return Number(McpChangeGuard.parse(condition).slice(3, 16));
}

/** Strict client receipt for a preview. Keep this separate from the
 * eventual policy receipt and any subsequent approval handle. */
export const McpChangeCheck = z.strictObject({
  changeCheck: z.literal(MCP_CHANGE_VERSION),
  name: identity.name,
  app: z.string().max(64),
  mode: z.enum(["inline", "private"]),
  intentId: Sha256Ref.length(71),
  ifChangeMatches: McpChangeGuard,
  expiresAt: z.string().datetime(),
  operation: z.strictObject({ state: z.literal("absent"), retentionDays: z.number().int().positive() }),
  effect: PolicyEffect.exclude(["read"]),
  irreversible: z.boolean(),
  requiresApproval: McpApprovalMinimum.optional(),
  restrictedInputs: McpInputFields.optional(),
  requiresApprovalCheck: z.literal(true).optional(),
  compensation: z.enum(["manual", "none", "inverse"]),
  environment: ToolPolicyDeclaration.shape.environment,
  target: ToolPolicyDeclaration.shape.target,
  suppliesProductKey: z.boolean(),
  description: z.string().max(4096).optional(),
  details: McpSearchDetails,
}).refine(r => r.app === splitFederatedToolName(r.name)?.appId &&
  MCP_CHANGE_MATCH.test(r.ifChangeMatches) && Date.parse(r.expiresAt) === mcpChangeDeadline(r.ifChangeMatches) &&
  (!r.requiresApprovalCheck || r.mode === "private") && (r.effect === "write" || r.irreversible) && !r.details.returnsCredential &&
  r.details.requiresIdempotencyKey === true && !!r.details.principals?.length && !!r.details.requiredScopes?.length);
export type McpChangeCheck = z.infer<typeof McpChangeCheck>;

/** Correlate one submission with the reply delivered over authenticated
 * transport. This marker alone says nothing about approval or execution. */
export const MCP_CHANGE_RESPONSE_META = "com.admetos/change-response";
export function mcpChangeResponseId(request: McpChangeRequest) {
  return mcpDigest(["admetos.change-response/v1", request]);
}
