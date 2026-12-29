import { z } from "zod";
import { Slug } from "./ids.js";
import { MCP_SCOPES, MCP_STATELESS_VERSION, federatedToolName, nativeMcpName } from "./mcp.js";
import { PolicyEffect, ToolAccess, ToolName, McpReadTicket } from "./policy.js";
import { Scope } from "./scopes.js";

// Intentionally much narrower than a manifest. A worksheet may pass between
// reviewers but can never be used as a grant, installed or routed.
const scopeList = z.array(Scope).max(MCP_SCOPES.length).refine(items =>
  items.every((scope, i) => MCP_SCOPES.includes(scope) && (i === 0 || items[i - 1]! < scope)));

const decision = z.strictObject({
  tool: ToolName,
  name: z.string().max(169),
  nativeName: z.string().max(64).nullable(),
  effect: PolicyEffect,
  readTicket: McpReadTicket.optional(),
  issuesCredential: z.boolean(),
  needsOperationKey: z.boolean(),
  access: ToolAccess.nullable(),
});

export const McpAdoptionPlan = z.strictObject({
  format: z.literal("admetos.mcp-plan/v1"),
  app: Slug,
  source: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  currentProtocol: z.literal(MCP_STATELESS_VERSION).nullable(),
  targetProtocol: z.literal(MCP_STATELESS_VERSION),
  installationScopes: scopeList.min(1),
  agentScopes: scopeList,
  tools: z.array(decision).min(1).max(500),
}).refine(plan => {
  if (plan.app === "admetos" || plan.agentScopes.some(s => !plan.installationScopes.includes(s))) return false;
  const seen = new Set<string>();
  for (const t of plan.tools) {
    if (seen.has(t.tool) || t.name !== federatedToolName(plan.app, t.tool) ||
        t.nativeName !== (nativeMcpName(plan.app, t.tool) ?? null) || t.needsOperationKey !== (t.effect !== "read")) return false;
    seen.add(t.tool);
    const a = t.access;
    if (t.readTicket && (!a || t.effect !== "read" || t.issuesCredential || plan.currentProtocol !== MCP_STATELESS_VERSION)) return false;
    if (a && (!a.principals.length || a.scopes.some(s =>
      !plan.installationScopes.includes(s) || (a.principals.includes("agent") && !plan.agentScopes.includes(s))))) return false;
  }
  return true;
}, "Invalid adoption plan identities, principals, scopes or operation requirements.");
export type McpAdoptionPlan = z.infer<typeof McpAdoptionPlan>;
