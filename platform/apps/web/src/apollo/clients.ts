import ecosystem from "../../../../packages/site-kit/ecosystem.json" with { type: "json" };
import claude from "../../../../packages/site-kit/marks/claude.svg";
import grok from "../../../../packages/site-kit/marks/grok.svg";
import chatgpt from "../../../../packages/site-kit/marks/openai.svg";
import cursor from "../../../../packages/site-kit/marks/cursor.svg";
import gemini from "../../../../packages/site-kit/marks/gemini-color.svg";
import mcp from "../../../../packages/site-kit/marks/mcp.svg";

export const hosts = [
  {
    id: "chatgpt", title: "ChatGPT", mark: chatgpt, kind: "Plugin",
    how: "In Plugins, choose Add custom MCP server if available. Enter the address, select OAuth and choose Create as a plugin. For managed installation with skills, upload the ZIP through your approved workflow.",
    check: "Confirm the callback and requested permissions before approving the registration.",
  },
  {
    id: "claude", title: "Claude Code", mark: claude, kind: "Plugin",
    how: "Extract the archive. Run claude plugin validate --strict on the extracted folder, then start Claude Code with that folder. In Claude on the web or desktop, use the server address as a custom connector.",
    command: "claude --plugin-dir /absolute/path/to/plugin",
    check: "Open /mcp in Claude Code, select Admetos and authenticate.",
  },
  {
    id: "cursor", title: "Cursor", mark: cursor, kind: "Plugin",
    how: "Extract the archive into a trusted plugin folder, then enable the Admetos plugin. You can also merge the server entry from mcp.json into your Cursor MCP settings.",
    check: "Check the server and included skills in Cursor. Leave tool confirmations on.",
  },
  {
    id: "gemini", title: "Gemini CLI", mark: gemini, kind: "Extension",
    how: "Extract the extension. In its folder, run gemini extensions validate . and review the manifest. Install it after validation succeeds.",
    command: "gemini extensions install .",
    check: "Use /mcp to find the server and authorize it with your workspace account.",
  },
  {
    id: "grok-build", title: "Grok Build", mark: grok, kind: "Agents Window",
    how: "In the Agents Window, load the extracted Cursor-compatible plugin. For the xAI Responses API, choose the complete kit and use the server-side adapter instead.",
    check: "Review the OAuth destination and the installed skills. Keep confirmation enabled.",
  },
  {
    id: "grok-cli", title: "Grok Terminal", mark: grok, kind: "CLI plugin",
    how: "Extract the Claude-compatible plugin into a trusted plugin directory. Check /plugins and /mcps in the terminal, then confirm the included server.",
    check: "Verify the skills and workspace before accepting the OAuth request.",
  },
  {
    id: "portable", title: "Other MCP", mark: mcp, kind: "Portable",
    how: "For Streamable HTTP, add the server address to your MCP client and choose OAuth. Agent Plugins 1.0 hosts can load the extracted plugin and the included skills.",
    check: "Find Codex settings under View files and skills → Direct setup. Choose the complete kit for the local stdio bridge or xAI adapter.",
  },
  {
    id: "kit", title: "Complete kit", mark: "", kind: "All clients",
    how: "Extract the ZIP, read README.md and follow the instructions for one client. The kit includes all seven packages, HTTP settings, the stdio bridge and an xAI adapter.",
    check: "Compare SHA256SUMS with an independent release. Keep keys in a trusted secret store.",
  },
] as const;

export type Host = (typeof hosts)[number];
export type Profile = "standard" | "ticketed";
export const initialHost = (id: string | null) => hosts.find(h => h.id === id) ?? hosts[0];
export const accountOrigin = "https://accounts.admetos.org";
export const appOrigin = "https://app.admetos.org";
export const gateway = "https://mcp.admetos.org/";
export const slugPattern = /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/;
export const products = ecosystem.workspaceApps.map(a => [a.id, a.name] as const);
