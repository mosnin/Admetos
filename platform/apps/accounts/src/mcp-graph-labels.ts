import { MCP_GRAPH_TOOLS, type McpGraphTool } from "@admetos/contracts";

/** Keep the editor, preview and current-connection review in the same order. */
export const graphLabels: Record<McpGraphTool, { title: string; detail: string }> = {
  admetos_object: { title: "Record cards", detail: "Look up one shared record by its ID." },
  admetos_related: { title: "Linked records", detail: "Read incoming and outgoing links, including card details for linked records." },
  admetos_brief: { title: "Briefs", detail: "Read a summary of a record and up to 60 nearby records, including links up to two steps away." },
  admetos_fitness: { title: "Agent fitness", detail: "Read performance for one agent or compare agents across the workspace." },
};

export function graphStatus(tools: readonly McpGraphTool[]) {
  if (!tools.length) return "Off";
  return tools.length === MCP_GRAPH_TOOLS.length ? "On" : tools.length + " of " + MCP_GRAPH_TOOLS.length;
}

export function graphNames(tools: readonly McpGraphTool[]) {
  return tools.map(tool => graphLabels[tool].title).join(", ");
}
