import type { ToolPolicyDeclaration } from "@admetos/contracts";
import type { Principal } from "./auth.js";
import type { Outcome } from "./errors.js";

/**
 * The one registry of Candor's MCP tools (ADR 0078 decision 8): `tools/list`
 * answers from it and the manifest's `mcp.tools` is its declarations, a test
 * holding the two equal. Empty until M3 lands the `evidence_*` tools; the
 * endpoint is live so the gateway can federate it and refuse its own token.
 */
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint?: boolean };
  declaration: ToolPolicyDeclaration;
  run(caller: Principal, args: Record<string, unknown>): Promise<Outcome<unknown>>;
}

export const TOOLS: ToolDef[] = [];

/** What the manifest's `mcp.tools` must equal. */
export function toolDeclarations(): ToolPolicyDeclaration[] {
  return TOOLS.map((t) => t.declaration);
}
