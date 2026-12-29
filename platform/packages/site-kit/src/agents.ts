import type { Brand } from "./ecosystem.js";

/**
 * "Get started with your agent": the strip under every hero. One row of three
 * agents; picking one reveals the single line that connects it. The marks are
 * the vendors' own (vendored from @lobehub/icons-static-svg, MIT) and are used
 * only to name the agent they belong to.
 */
export type AgentId = "claude" | "codex" | "grok";

export interface AgentInstall {
  id: AgentId;
  name: string;
  /** Path inside @admetos/site-kit/marks. */
  mark: string;
  /** What the person runs or pastes. Plain text, copyable. */
  command: string;
  language: "shell" | "json";
}

const slug = (b: Brand) => b.id.replace(/[^a-z0-9-]/g, "");

export function agentInstalls(b: Brand): AgentInstall[] | null {
  // With a scoped key or workspace grant, a command containing the server
  // URL alone would imply working access. Send users through setup instead.
  if (!b.mcp || b.guides?.agentSetup) return null;
  const url = b.mcp;
  const name = slug(b);
  return [
    {
      id: "claude",
      name: "Claude",
      mark: "marks/claude.svg",
      command: `claude mcp add --transport http ${name} ${url}`,
      language: "shell",
    },
    {
      id: "codex",
      name: "Codex",
      mark: "marks/codex.svg",
      command: `codex mcp add ${name} --url ${url}`,
      language: "shell",
    },
    {
      id: "grok",
      name: "Grok",
      mark: "marks/grok.svg",
      // Grok connects to remote MCP servers as a tool on the xAI API.
      command: JSON.stringify({ tools: [{ type: "mcp", server_url: url, server_label: name }] }, null, 2),
      language: "json",
    },
  ];
}
