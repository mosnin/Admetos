// The products setup can turn on: the ecosystem registry's own entries (@admetos/site-kit ecosystem.json),
// never a second list. Names and one-line jobs come from the registry as they are.
import { agentInstalls, type AgentInstall, brands } from "@admetos/site-kit";
import type { AiClient } from "../../client/types";

/** The products a workspace turns on at setup, in the order setup offers them. */
export const SETUP_PRODUCTS = ["operate", "companyos", "podium", "govern", "glove", "symbolic", "pipes", "overkill", "stored", "scalar"] as const;

export const PRODUCTS = SETUP_PRODUCTS.map((id) => {
  const b = brands.find((x) => x.id === id);
  if (!b) throw new Error(`setup product ${id} is not in the ecosystem registry`);
  return { id: b.id, name: b.name, tagline: b.tagline ?? "" };
});

export const productName = (id: string) => PRODUCTS.find((p) => p.id === id)?.name ?? brands.find((b) => b.id === id)?.name ?? id;

/** The one line that connects an AI client to the workspace's MCP address (the site kit's install rows). */
export function installFor(client: AiClient, mcpUrl: string, workspaceSlug?:string): AgentInstall {
  const rows = agentInstalls({ id: workspaceSlug ? "admetos-"+workspaceSlug : "admetos", name: "Admetos", domain: null, theme: null, tagline: null, category: "Platform", mcp: mcpUrl })!;
  return rows.find((r) => r.id === client)!;
}
