import { Slug } from "./ids.js";
import { MCP_SCOPES, federatedToolName, splitFederatedToolName } from "./mcp.js";
import { isMcpRead, ToolName, type ToolPolicyDeclaration } from "./policy.js";
import type { Scope } from "./scopes.js";

/** A list is a request for review, never a boundary or a grant. Explicit
 * canonical product names and exact required scopes are the entire format.
 * No endpoints, subject ids, graph permission, expiry or tool arguments. */
export const MCP_READ_LIST = "admetos.read-list/v1";
export const MCP_READ_LIST_LIMIT = 64;
export const MCP_READ_LIST_APPS = 12;
export const MCP_READ_LIST_BYTES = 24 * 1024;
export const MCP_SPEND_SCOPES: readonly string[] = Object.freeze([
  "wallet:charge", "cards:pay", "research:read", "research:run", "catalog:call",
] satisfies Scope[]);
// Future scopes need explicit review. A suffix is not a capability class.
export const MCP_PILOT_READ_SCOPES: readonly Scope[] = Object.freeze([
  "org:read", "events:read", "collab:read", "collab:inbox", "context:read", "agents:read", "wallet:read",
  "billing:summary", "drive:read", "connections:read", "messaging:read",
] satisfies Scope[]);
// These scopes can authorize other actions. Only an exact selection on
// a reviewed, installed service can pair them with a read. No pilot may.
export const MCP_MIXED_READ_SCOPES: readonly Scope[] = Object.freeze(["connections:use", "drive:app"] satisfies Scope[]);

export type McpReadPrincipal = "person" | "agent";
export type McpReadRow = { name: string; scopes: Scope[] };
export type McpReadList = { principal: McpReadPrincipal; rows: McpReadRow[] };

const allowed = new Set<string>([...MCP_PILOT_READ_SCOPES, ...MCP_MIXED_READ_SCOPES]
  .filter(s => MCP_SCOPES.includes(s) && !MCP_SPEND_SCOPES.includes(s)));
export const isMcpReadScope = (s: string): s is Scope => allowed.has(s);
const byName = (a: McpReadRow, b: McpReadRow) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

function readName(name: string) {
  const parts = splitFederatedToolName(name);
  if (!parts || parts.appId === "admetos" || !Slug.safeParse(parts.appId).success || !ToolName.safeParse(parts.tool).success) return;
  return parts;
}

/** Eligibility after structural validation. External actions, implicit
 * authority, trusted content and mixed-use grants stay outside a pilot.
 * Apply the same predicate before exporting and binding product code. */
export function isMcpPilotRead(d: ToolPolicyDeclaration): boolean {
  return isMcpRead(d) && d.output !== "trusted" && !!d.access?.principals.length &&
    !!d.access.scopes.length && d.access.scopes.every(s => MCP_PILOT_READ_SCOPES.includes(s));
}

/** Evaluate the effective declaration, including the installation pin,
 * before deriving the minimum set. Paid scopes always need manual review. */
export function mcpReadRow(app: string, d: ToolPolicyDeclaration, principal: McpReadPrincipal): McpReadRow | undefined {
  if (!isMcpRead(d) || !d.access?.principals.includes(principal) ||
      !d.access.scopes.length || !d.access.scopes.every(isMcpReadScope)) return;
  const name = federatedToolName(app, d.name);
  if (readName(name)?.appId !== app) return;
  return { name, scopes: [...d.access.scopes].sort() };
}

/** Reject duplicates and malformed rows as a whole. Accept CRLF or LF
 * and one optional final line ending. Return a deterministic order. */
export function parseMcpReadList(text: string): McpReadList | undefined {
  if (typeof text !== "string" || text.length > MCP_READ_LIST_BYTES || /[^\x20-\x7e\r\n]/.test(text)) return;
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const header = lines.shift();
  const principal = header === MCP_READ_LIST + " person" ? "person" : header === MCP_READ_LIST + " agent" ? "agent" : undefined;
  if (!principal || !lines.length || lines.length > MCP_READ_LIST_LIMIT) return;
  const names = new Set<string>();
  const apps = new Set<string>();
  const rows: McpReadRow[] = [];
  for (const line of lines) {
    const [name, ...scopes] = line.split(" ");
    if (!name) return;
    const parts = readName(name);
    if (!parts || names.has(name) || !scopes.length || scopes.length > allowed.size ||
        !scopes.every(isMcpReadScope) || new Set(scopes).size !== scopes.length) return;
    names.add(name);
    apps.add(parts.appId);
    if (apps.size > MCP_READ_LIST_APPS) return;
    rows.push({ name, scopes: scopes.sort() });
  }
  return { principal, rows: rows.sort(byName) };
}

/** Check runtime inputs too. A newline in a field must never create an
 * extra row, or a second scope inside an existing one. */
export function formatMcpReadList(list: McpReadList): string {
  const invalid = () => new TypeError("Invalid MCP read list");
  if (!list || !["person", "agent"].includes(list.principal) || !Array.isArray(list.rows) ||
      list.rows.length > MCP_READ_LIST_LIMIT) throw invalid();
  const lines = [MCP_READ_LIST + " " + list.principal];
  for (const row of [...list.rows].sort(byName)) {
    if (!row || typeof row.name !== "string" || !readName(row.name) ||
        !Array.isArray(row.scopes) || !row.scopes.every(isMcpReadScope)) throw invalid();
    lines.push([row.name, ...row.scopes.slice().sort()].join(" "));
  }
  const text = lines.join("\n") + "\n";
  if (!parseMcpReadList(text)) throw invalid();
  return text;
}

/** Once every row matches live authority, the smallest scope set for
 * each app is exactly the union of its tools' required scope sets. */
export function mcpReadGroups(list: McpReadList) {
  const groups = new Map<string, { scopes: Set<Scope>; tools: string[] }>();
  for (const { name, scopes } of list.rows) {
    const parts = readName(name);
    if (!parts) throw new TypeError("Expected a canonical product name");
    let group = groups.get(parts.appId);
    if (!group) groups.set(parts.appId, group = { scopes: new Set<Scope>(), tools: [] });
    for (const scope of scopes) group.scopes.add(scope);
    group.tools.push(parts.tool);
  }
  return [...groups].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([app, g]) => ({ app, scopes: [...g.scopes].sort(), tools: g.tools.sort() }));
}
