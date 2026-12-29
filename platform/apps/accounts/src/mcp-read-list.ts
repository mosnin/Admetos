import {
  MCP_STATELESS_VERSION, McpBoundary, formatMcpReadList, mcpReadGroups,
  mcpReadRow, parseMcpReadList, type McpReadList, type McpReadPrincipal, type McpReadRow,
} from "@admetos/contracts";
import type { PermissionEditor } from "./mcp-permissions.js";

type Custom = Extract<McpBoundary, { mode: "custom" }>;

type ListedApp = Pick<PermissionEditor["apps"][number], "id" | "protocolVersion" | "binding" | "tools" | "scopes">;

/** For a new key and the existing editor use the same exact row check.
 * The caller must separately verify the target identity and parent rules. */
export function resolveReadList(list: McpReadList, products: ListedApp[]) {
  const requested = new Map(list.rows.map(row => [row.name, row.scopes]));
  const apps: Custom["apps"] = [];
  for (const group of mcpReadGroups(list)) {
    const app = products.find(a => a.id === group.app);
    if (!app || app.protocolVersion !== MCP_STATELESS_VERSION || !group.scopes.every(s => app.scopes.includes(s))) return;
    const tools = new Map(app.tools.map(t => [t.name, t]));
    for (const name of group.tools) {
      const t = tools.get(name);
      const row = t && mcpReadRow(app.id, t, list.principal);
      if (!row || requested.get(row.name)?.join(" ") !== row.scopes.join(" ")) return;
    }
    apps.push({ ...group, binding: app.binding });
  }
  return apps;
}

export function readListPrincipal(editor: PermissionEditor): McpReadPrincipal | undefined {
  if (editor.deniedClient || editor.managesEnrollment) return;
  switch (editor.option.via?.kind) {
    case "oauth":
    case "key": return "person";
    case "agent": return "agent";
    // The specialist dock has a separate, narrower context contract.
    default: return;
  }
}

/** Resolve every row against the visible page. The request cannot name
 * a destination, change a timer, enable graph reads or edit a parent.
 * Never silently discard an unknown or stale row. */
export function readListPreview(editor: PermissionEditor, form: URLSearchParams) {
  const principal = readListPrincipal(editor);
  const inputs = form.getAll("readList");
  if (!principal || inputs.length !== 1) return;
  const fields = new Set(["intent", "readList", "org", "target", "revision", "app", "after", ...editor.apps.map(a => "seen." + a.id)]);
  for (const key of form.keys()) if (!fields.has(key)) return;
  const list = parseMcpReadList(inputs[0]!);
  if (!list || list.principal !== principal) return;
  const apps = resolveReadList(list, editor.apps);
  if (!apps) return;
  for (const app of apps) {
    const seen = form.getAll("seen." + app.app);
    if (seen.length !== 1 || seen[0] !== app.binding) return;
  }
  const prior = editor.selected.boundary;
  const expiresAt = prior.mode === "off" ? undefined : prior.expiresAt;
  const next = McpBoundary.safeParse({ version: 1, mode: "custom", graph: false, apps,
    ...(prior.agentReads && { agentReads: prior.agentReads }),
    ...(prior.inputLimits && { inputLimits: prior.inputLimits }),
    ...(prior.changeApproval && { changeApproval: prior.changeApproval }),
    ...(prior.safety && { safety: prior.safety }), ...(prior.requireChangeReview && { requireChangeReview: true }),
    ...(expiresAt === undefined ? {} : { expiresAt }) });
  return next.success ? next.data : undefined;
}

/** Put a saved selection back into text only when it already consists
 * entirely of visible eligible reads with their exact minimum scopes.
 * Never export a partial list or reveal tools removed by a parent. */
export function savedReadList(editor: PermissionEditor): string | undefined {
  const principal = readListPrincipal(editor);
  const current = editor.selected.boundary;
  if (!principal || current.mode !== "custom" || current.graph || !current.apps.length) return;
  const rows: McpReadRow[] = [];
  for (const saved of current.apps) {
    const app = editor.apps.find(a => a.id === saved.app);
    if (!app || app.protocolVersion !== MCP_STATELESS_VERSION || app.binding !== saved.binding ||
        !saved.scopes.every(s => app.scopes.includes(s))) return;
    const tools = new Map(app.tools.map(t => [t.name, t]));
    const minimal = new Set<string>();
    for (const name of saved.tools) {
      const t = tools.get(name);
      const row = t && mcpReadRow(app.id, t, principal);
      if (!row) return;
      for (const scope of row.scopes) minimal.add(scope);
      rows.push(row);
    }
    if (saved.scopes.length !== minimal.size || !saved.scopes.every(s => minimal.has(s))) return;
  }
  try {
    return formatMcpReadList({ principal, rows });
  } catch {
    // Selections larger than the portable format still work manually.
    return;
  }
}
