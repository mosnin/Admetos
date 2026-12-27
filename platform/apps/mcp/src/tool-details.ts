import { MCP_SEARCH_DETAIL_BYTES, returnsCredential, toolOutput, type ToolPolicyDeclaration } from "@admetos/contracts";
import type { IndexedTool } from "./search.js";

const encoder = new TextEncoder();

/** Project the effective declaration, never hints asserted by a product. */
export function toolRequirements(approved: ToolPolicyDeclaration | undefined, enterprise: boolean) {
  return {
    areas: approved?.areas ?? [],
    output: toolOutput(approved),
    returnsCredential: returnsCredential(approved),
    ...(approved?.access ? { requiredScopes: approved.access.scopes, principals: approved.access.principals } : {}),
    ...(approved?.access?.personRoles ? { personRoles: approved.access.personRoles } : {}),
    ...(enterprise && approved?.effect !== "read" ? { requiresIdempotencyKey: true as const } : {}),
  };
}

/** Input and output schemas have already passed admission and scope checks.
 * Use the canonical product input, as for admetos_describe. No operation
 * lookup, product request, caller arguments or credential material. */
export function searchDetails({ tool, declaration }: IndexedTool, enterprise: boolean) {
  const details = {
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...toolRequirements(declaration, enterprise),
  };
  if (encoder.encode(JSON.stringify(details)).length > MCP_SEARCH_DETAIL_BYTES) return { schemaOmitted: "size" as const };
  return { details };
}
