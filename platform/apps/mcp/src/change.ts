import {
  ACCEPT_CREDENTIAL_META, IDEMPOTENCY_META, IF_MATCH_META, MANDATE_META, MCP_DEFINITION_META,
  MCP_APPROVAL_RESPONSE_META, MCP_CHANGE_MATCH, MCP_CHANGE_NONCE, MCP_CHANGE_RESPONSE_META, MCP_CHANGE_TTL_MS, MCP_IDEMPOTENCY_KEY, UNTRUSTED_INPUT_META,
  admitsTool, compensationFor, currentMcpProduct, mcpChangeCommitment, mcpChangeDeadline, mcpChangeIntent, mcpDigest,
  type McpChangePreview, type McpChangeRequest, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import type { Caller, CatalogApp } from "./gateway.js";
import { liveDefinition, type Tool } from "./catalog.js";

const fields = {
  arguments: { type: "object", additionalProperties: true,
    description: "Exact product fields, up to 64 KiB. Omit operation keys. The gateway supplies idempotencyKey where declared." },
  mandate: { type: "string", description: "The granted mandate covering this action, if any." },
  untrustedInput: { type: "object",
    properties: { since: { type: "string" }, app: { type: "string" }, tool: { type: "string" } },
    required: ["since", "app", "tool"], additionalProperties: false,
    description: "Preserve the untrusted-output label of any source used as input." },
} as const;

export const previewField = {
  type: "object",
  properties: {
    ...fields,
    requireApprovalCheck: { type: "boolean", enum: [true], description: "Private SDK only. With a commitment, require the same host to inspect and conditionally resume any hold." },
    commitment: { type: "string", pattern: "^sha256:[0-9a-f]{64}$", description: "Private SDK mode only. Can be combined with the optional approval check." },
  },
  additionalProperties: false,
  description: "With a new operation key, review one canonical non-credential action. Supply arguments and any provenance or mandate, or a private SDK commitment and optional approval check. No command or approval is started. Use the returned condition only with admetos_change.",
} as const;

export const changeTool = {
  name: "admetos_change",
  title: "Submit a reviewed change",
  description: "Only after reviewing previewChange from admetos_describe and obtaining permission. Copy the exact action, key and condition within five minutes. This can make irreversible changes, contact other people or request approval. Check the outcome. Never retry or switch tools on uncertainty.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", maxLength: 192, description: "Exact canonical <app>_<tool> from the review." },
      idempotencyKey: { type: "string", pattern: MCP_IDEMPOTENCY_KEY.source, description: "The one operation key used in the review." },
      ...fields,
      ifChangeMatches: { type: "string", pattern: MCP_CHANGE_MATCH.source, description: "The unmodified condition from the same review." },
      requireApprovalCheck: { type: "boolean", enum: [true], description: "Private SDK only. Preserve the option chosen on the preview." },
      privateNonce: { type: "string", pattern: MCP_CHANGE_NONCE.source, description: "Only for the SDK that created the private commitment." },
    },
    required: ["name", "idempotencyKey", "arguments", "ifChangeMatches"], additionalProperties: false,
  },
  annotations: { title: "Submit a reviewed change", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
} as const;

const reserved = [MCP_APPROVAL_RESPONSE_META, MCP_DEFINITION_META, MCP_CHANGE_RESPONSE_META, "ifChangeMatches", "privateNonce", "previewChange",
  "requireApprovalCheck", "ifApprovalMatches", "ifHeldMatches", "checkNonce"];
export function hasChangeControls(value: unknown) {
  return record(value) && reserved.some(key => Object.hasOwn(value, key));
}
const controls = [IDEMPOTENCY_META, MANDATE_META, IF_MATCH_META, UNTRUSTED_INPUT_META,
  "ifReadMatches", ...reserved];
export function controlConflict(meta: Record<string, unknown>) {
  return (Object.hasOwn(meta, ACCEPT_CREDENTIAL_META) && meta[ACCEPT_CREDENTIAL_META] !== false) ||
    controls.some(key => Object.hasOwn(meta, key));
}

export function eligibleChange(caller: Caller, app: CatalogApp, tool?: ToolPolicyDeclaration): tool is ToolPolicyDeclaration {
  return !!caller.connection?.client && currentMcpProduct(app) && !!tool?.access?.scopes.length &&
    tool.effect !== "read" && !tool.credential && admitsTool(tool, app.scopes, caller.kind, caller.org.role);
}
export function suppliesKey(tool: Tool) {
  return record(tool.inputSchema) && record(tool.inputSchema.properties) && Object.hasOwn(tool.inputSchema.properties, "idempotencyKey");
}

export type ChangeReview = { approval?: { binding: string; salt: string }; pin: string; definition: string; compensation: ReturnType<typeof compensationFor>; source?: { app: string; tool: string } };
export function changePrincipal(caller: Caller, grant?: string, proofKey?: string) {
  const { id, slug, role, membershipVersion } = caller.org;
  return { id, slug, role, membershipVersion, kind: caller.kind, sub: caller.sub, connection: caller.connection,
    scopes: caller.scope.split(/\s+/).filter(Boolean).sort(), delegation: caller.delegation ?? [], teams: [...(caller.org.teams ?? [])].sort(), grant, proofKey };
}
export async function changeReview(
  issuer: string, origin: string, principal: ReturnType<typeof changePrincipal>, app: CatalogApp, declared: ToolPolicyDeclaration,
  tool: Tool, tools: readonly Tool[], key: string,
): Promise<ChangeReview | undefined> {
  const definition = liveDefinition(tool);
  if (!definition || tool.name !== declared.name) return;
  const compensation = compensationFor(declared, name => tools.some(t => t.name === name));
  const pin = await mcpDigest(["admetos.change-review/v1", issuer, origin, principal,
    { app: app.id, mcp: app.mcp, protocolVersion: app.protocolVersion, scopes: [...app.scopes].sort(),
      requireChangeReview: app.requireChangeReview, changeApproval: app.changeApproval, inputLimits: app.inputLimits },
    declared, definition, compensation, key]);
  return { pin, definition, compensation };
}
export function conditionCurrent(condition: string, now: number) {
  const remaining = mcpChangeDeadline(condition) - now;
  return remaining > 0 && remaining <= MCP_CHANGE_TTL_MS + 5000;
}
export async function changeCondition(
  review: ChangeReview, request: McpChangePreview | McpChangeRequest, until: number,
) {
  let commitment: string;
  if ("previewChange" in request) {
    const preview = request.previewChange;
    commitment = "commitment" in preview ? preview.commitment : await mcpChangeCommitment(preview);
  } else {
    const { arguments: args, mandate, untrustedInput, privateNonce } = request;
    commitment = await mcpChangeCommitment({ arguments: args, mandate, untrustedInput }, privateNonce);
  }
  const intentId = await mcpChangeIntent(request.name, request.idempotencyKey, commitment);
  const mode = "previewChange" in request ? ("commitment" in request.previewChange ? "private" : "inline")
    : request.privateNonce ? "private" : "inline";
  const locked = "previewChange" in request ? "commitment" in request.previewChange && request.previewChange.requireApprovalCheck :
    request.requireApprovalCheck;
  const digest = await mcpDigest(["admetos.change-match/v1", locked ? "private-approval" : mode, until, review.pin, intentId]);
  return { intentId, expiresAt: new Date(until).toISOString(), ifChangeMatches: `c1.${until}.${digest.slice(7)}` };
}
