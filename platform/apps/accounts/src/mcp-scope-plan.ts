import {
  MCP_SPEND_SCOPES, MCP_STATELESS_VERSION, isMcpRead, type Scope, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import type { PermissionEditor } from "./mcp-permissions.js";

/** Given already eligible declarations from ONE application, compute the
 * unique smallest set satisfying every conjunctive requirement. Each
 * scope gets a witness. Missing data is never interpreted as no scopes. */
export function minimumScopes(tools: readonly ToolPolicyDeclaration[], ceiling: readonly Scope[]) {
  const required = new Map<Scope, { witness: string; count: number }>();
  const available = new Set(ceiling);
  for (const tool of tools) {
    if (!tool.access?.principals.length || !tool.access.scopes.length) return;
    for (const scope of tool.access.scopes) {
      if (!available.has(scope)) return;
      const prior = required.get(scope);
      if (prior) prior.count++;
      else required.set(scope, { witness: tool.name, count: 1 });
    }
  }
  // Use the same order as manual selections, independent of form order.
  return [...available].flatMap(scope => {
    const item = required.get(scope);
    return item ? [{ scope, ...item }] : [];
  });
}

/** Prepare a preview only. Resolve names from the caller's current,
 * filtered catalog. The ordinary selection parser checks the rebuilt
 * scopes, graph choices, off-page removals, enrollment and deadline.
 * A paid scope participates in the projection but is never auto-checked. */
export function scopeDraft(editor: PermissionEditor, data: URLSearchParams) {
  if (data.get("intent") !== "minimum" || data.getAll("intent").length !== 1 ||
      data.get("preset") !== "custom" || data.getAll("preset").length !== 1) return;
  const allowed = new Set(["intent", "org", "target", "revision", "after", "app", "preset", "expiresAt",
    "enrollment", "tool", "scope", "graph", "remove", ...editor.apps.map(a => "binding." + a.id)]);
  for (const key of data.keys()) if (!allowed.has(key)) return;
  if (data.getAll("graph").includes("on")) return; // Only explicit graph checkboxes on this new form.
  const removed = data.getAll("remove");
  if (new Set(removed).size !== removed.length) return;
  const wanted = data.getAll("tool"), posted = data.getAll("scope");
  const tools = new Set(wanted), scopes = new Set(posted);
  if (!wanted.length || tools.size !== wanted.length || scopes.size !== posted.length) return;
  const form = new URLSearchParams(data);
  form.delete("scope");
  const pages = [];
  for (const app of editor.apps) {
    const chosen = app.tools.filter(t => tools.delete(app.id + "_" + t.name));
    const checked = new Set(app.scopes.filter(s => scopes.delete(app.id + "/" + s)));
    const seen = data.getAll("binding." + app.id);
    if (seen.length > 1 || (seen.length && seen[0] !== app.binding)) return;
    if (!chosen.length && !checked.size) continue;
    if (seen.length !== 1 || (chosen.length && app.protocolVersion !== MCP_STATELESS_VERSION)) return;
    const required = minimumScopes(chosen, app.scopes);
    if (!required) return;
    const reasons = required.map(item => {
      form.append("scope", app.id + "/" + item.scope);
      const selected = checked.delete(item.scope);
      return { ...item, selected, pending: !selected && MCP_SPEND_SCOPES.includes(item.scope) };
    });
    pages.push({
      app: app.id, count: chosen.length, actions: chosen.filter(t => !isMcpRead(t)).length,
      reasons, unused: [...checked],
    });
  }
  if (tools.size || scopes.size) return;
  return { form, pages };
}

export type ScopeDraft = NonNullable<ReturnType<typeof scopeDraft>>["pages"];
