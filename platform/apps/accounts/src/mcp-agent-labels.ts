import { mcpAgentRequirement, type McpAgentRequirement } from "@admetos/contracts";

export const agentRequirements = {
  selected: "Require selected reads",
  fixed: "Require exact read inputs",
  once: "Require one ticket per tool",
} satisfies Record<McpAgentRequirement, string>;

export const agentChoices = { inherit: "Follow the workspace rule", ...agentRequirements };
export const agentChoice = (required?: McpAgentRequirement) => agentChoices[required ?? "inherit"];

// A credential requirement alone never authorizes access.
export function agentRule(workspace: "general" | "off" | "unknown" | McpAgentRequirement | undefined,
  local?: McpAgentRequirement) {
  if (workspace === "off") return "Block agents";
  if (workspace === "unknown") return "Check the workspace policy";
  const required = mcpAgentRequirement(workspace === "general" ? undefined : workspace, local);
  return required ? agentRequirements[required] : "Allow general agent access";
}
