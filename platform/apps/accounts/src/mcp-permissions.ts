import { currentMcpProduct, mcpLimitFact, MCP_GRAPH_TOOLS, Slug, admitsTool, compareMcpBoundaries, isMcpRead, mcpParentSelection, MCP_READ_LIST_APPS, MCP_SCOPES, MCP_STATELESS_VERSION, McpBoundary, mcpAccess, mcpBinding, mcpClientAllowed, missingMcpTickets, type McpAccess, type Scope } from "@admetos/contracts";
import { ACCESS_KEY_PRESETS } from "./access-keys.js";
import { permissionConnections, permissionTeams, type ConnectionFilter } from "./mcp-connections.js";
import type { Sql } from "./limits.js";
import { catalogWindow } from "./mcp-directory.js";
import { minimumScopes, type ScopeDraft } from "./mcp-scope-plan.js";
import { readBoundaries, teamTargets, type BoundaryTarget } from "./mcp-boundaries.js";
import { findOrgClaim, listUserOrgs, type Db } from "./org.js";
import { ownerTicketReview } from "./mcp-ticket-receipt.js";

/** All choices are derived from this person's live membership. The form
 * cannot name another person's id or choose an arbitrary OAuth client. */
export async function permissionContext(db: Db, store: Sql, userId: string, slug?: string, choice = "me", filter: ConnectionFilter = {}) {
  const workspaces = await listUserOrgs(db, userId);
  const workspace = slug === undefined ? workspaces[0] : workspaces.find((w) => w.slug === slug);
  if (!workspace) return null;
  const org = await findOrgClaim(db, workspace.id, userId);
  if (!org) return null;
  const admin = org.role === "admin" || org.role === "owner";
  const directory = await permissionConnections(db, store, org.id, userId, admin, choice, filter);
  if (!directory) return null;
  return { workspaces, org, admin, directory };
}

export async function permissionEditor(db: Db, store: Sql, userId: string, slug?: string, choice = "me", after?: string, only?: string, filter: ConnectionFilter = {}, inputsOnly = false) {
  if ((after && only) || (after && !Slug.safeParse(after).success) || (only && !Slug.safeParse(only).success)) return null;
  const context = await permissionContext(db, store, userId, slug, choice, filter);
  if (!context) return null;
  const { workspaces, org, admin, directory } = context;
  const { option } = directory;
  const { target } = option;
  const review = option.firstReads === "retained" && target.kind === "client"
    ? await ownerTicketReview(store, org.id, userId, target.clientId, option.value) : undefined;
  const task = review?.status;
  const chain: BoundaryTarget[] = [];
  if (target.kind !== "workspace") chain.push({ kind: "workspace" });
  const teams = "userId" in target ? await permissionTeams(store, org.id, userId) : [];
  chain.push(...teamTargets(teams.map(t => t.id)));
  if (target.kind === "client" || target.kind === "key") chain.push({ kind: "person", userId });
  const rows = await readBoundaries(store, org.id, [...chain, target]);
  const selected = rows.pop()!;
  const managesEnrollment = mcpParentSelection(target.kind);
  // For a member the first parent is the workspace, followed by their teams.
  const teamLimits = teams.filter((_, index) => {
    const { boundary } = rows[index + 1]!;
    return boundary.mode !== "inherit" || boundary.safety || boundary.requireChangeReview || boundary.changeApproval || boundary.inputLimits || boundary.requireSelection || boundary.expiresAt !== undefined;
  });
  const clientRules = (target.kind === "workspace" ? selected : rows[0])?.boundary.clients;
  // The read-list editor can prepare a narrower selection for a
  // restricted agent. No credential is presented or authorized here.
  const via = review && option.via?.kind === "oauth"
    ? { ...option.via, approval: review.file.approval } : option.via;
  const missingTickets = !!clientRules && !!via && missingMcpTickets(clientRules, via, selected.boundary);
  const deniedClient = !!clientRules && !!via &&
    (via.kind === "agent" ? !clientRules.agents : !mcpClientAllowed(clientRules, via, undefined, selected.boundary));
  const keyRequiresSelection = option.via?.kind === "key" && option.via.requiresSelection === true;
  const parentRequiresSelection = rows.some(r => r.boundary.requireSelection);
  // Show what can be selected, even when the connection starts blocked.
  // Every parent tool, scope, graph and binding restriction still applies.
  const parent = mcpAccess(rows.map(r => ceiling(r.boundary)));
  const scopeCeiling = option.scopes ?? MCP_SCOPES;
  const { apps, next } = await catalogWindow(store, org.id, only ? [only] : parent.candidates, after, MCP_READ_LIST_APPS, async products => {
    const available = await Promise.all(products.map(async app => {
      const held = scopeCeiling.filter(s => target.kind !== "agent" || app.agentScopes.includes(s));
      const kind = target.kind === "workspace" ? undefined : target.kind === "agent" ? "agent" :
        target.kind === "team" ? "people" : "person";
      // A client with an approved OAuth task can select guarded reads.
      const future = (target.kind !== "client" || !!task) && target.kind !== "key";
      const visible = await (future ? parent.choices : parent.apply)(app, held, kind, org.role);
      if (!visible) return null;
      if (inputsOnly && (!currentMcpProduct(app) ||
          !visible.tools.some(t => t.facts?.some(f => !!mcpLimitFact(t, f.name))))) return null;
      // Keep the full product for the binding, but never reveal tools or
      // scopes removed by a parent. Preview uses the authorization evaluator.
      const project = (access: McpAccess) => (future ? access.choices : access.apply)(app, visible.scopes, kind, org.role);
      return {
        id: app.id, name: app.name, protocolVersion: app.protocolVersion, binding: await mcpBinding(app),
        ...(inputsOnly && { endpoint: app.mcp }), scopes: visible.scopes, tools: visible.tools, project,
      };
    }));
    return available.filter(a => a !== null);
  }, { maxTools: 1000, reach: { scopes: scopeCeiling, agent: target.kind === "agent" } });
  const connectionPreview = (saved: McpBoundary) => {
    return mcpAccess(parentRequiresSelection ? [{ version: 1, mode: "inherit", requireSelection: true }] : [], saved, via);
  };
  return {
    workspaces, org, admin, deniedClient, missingTickets, clientRules, ...directory, task, connectionPreview,
    selected, apps, after, next, only, inherited: parent.restricted,
    teamLimits, parentInputs: rows.some(r => !!r.boundary.inputLimits), parentSafety: parent.safety, parentReview: parent.requireChangeReview, parentApproval: parent.changeApproval,
    managesEnrollment, keyRequiresSelection, parentRequiresSelection, parentExpiresAt: parent.expiresAt,
    graphTools: scopeCeiling.includes("events:read") ? parent.graphTools : [],
  };
}
export type PermissionEditor = NonNullable<Awaited<ReturnType<typeof permissionEditor>>>;

// Only for editor projections. Runtime authorization always evaluates the
// original parent chain and the resolved connection in resolveAuthority().
function ceiling({ requireSelection: _gate, clients: _clients, ...limit }: McpBoundary): McpBoundary {
  return limit;
}

/** Accept only values served in this editor. A newly registered product,
 * changed declaration, stale checkbox or typo can never grant by wildcard. */
export function parseSelection(editor: PermissionEditor, data: URLSearchParams): McpBoundary | undefined {
  const enroll = data.getAll("enrollment");
  if (enroll.length > 1 || (enroll.length && (!editor.managesEnrollment || !["allow", "require"].includes(enroll[0]!)))) return;
  const mode = parseMode(editor, data);
  if (!mode) return;
  // An older form or a partial update cannot silently clear this setting.
  const required = enroll.length ? enroll[0] === "require" : editor.selected.boundary.requireSelection;
  const deadlines = data.getAll("expiresAt");
  if (deadlines.length > 1) return;
  const prior = editor.selected.boundary;
  const original = prior.mode === "off" ? undefined : prior.expiresAt;
  let expiresAt = original;
  const requested = deadlines[0];
  if (mode.mode !== "off" && requested !== undefined) {
    if (requested === "none") expiresAt = undefined;
    else {
      if (!/^[1-9][0-9]{0,11}$/.test(requested)) return;
      expiresAt = Number(requested);
      const now = Math.floor(Date.now() / 1000);
      // Existing absolute deadlines may be retained, even after they
      // have passed. Saving another setting must never restart the clock.
      if (expiresAt !== original && (expiresAt <= now || expiresAt > now + 30 * 86400)) return;
    }
  }
  const timed = mode.mode === "off" || expiresAt === undefined ? mode : { ...mode, expiresAt };
  return {
    ...timed, ...(required ? { requireSelection: true } : {}),
    ...(prior.safety ? { safety: prior.safety } : {}),
    ...(prior.agentReads && { agentReads: prior.agentReads }),
    ...(prior.inputLimits && { inputLimits: prior.inputLimits }),
    ...(prior.changeApproval && { changeApproval: prior.changeApproval }),
    ...(prior.requireChangeReview && { requireChangeReview: true }),
    ...(prior.clients ? { clients: prior.clients } : {}),
  };
}

function parseMode(editor: PermissionEditor, data: URLSearchParams): McpBoundary | undefined {
  const mode = data.get("preset");
  if (data.getAll("preset").length !== 1) return;
  if (mode === "inherit" && editor.keyRequiresSelection) return;
  if (mode === "inherit" || mode === "off") return { version: 1, mode };
  // A convenience preset compiles into a snapshot, never a standing rule.
  // A product added after the form was rendered cannot join the selection.
  if (mode === "read") {
    const apps = editor.apps.flatMap((a) => {
      const seen = data.getAll("binding." + a.id);
      if (seen.length !== 1 || seen[0] !== a.binding) return [];
      const available = a.scopes.filter((s) => ACCESS_KEY_PRESETS.read.includes(s));
      const reads = a.tools.filter((t) => admitsTool(t, available) && isMcpRead(t));
      // Current products declare every required scope. A legacy manifest
      // can omit them and keeps the existing read-only ceiling.
      const scopes = a.protocolVersion === MCP_STATELESS_VERSION
        ? minimumScopes(reads, available)?.map(x => x.scope) ?? [] : available;
      const tools = reads.map(t => t.name);
      return scopes.length && tools.length ? [{ app: a.id, binding: a.binding, scopes, tools }] : [];
    });
    const parsed = McpBoundary.safeParse({ version: 1, mode: "custom", graph: false, apps });
    return parsed.success ? parsed.data : undefined;
  }
  if (mode !== "custom") return;
  const posted = data.getAll("graph");
  const saved = editor.selected.boundary;
  // A still-open legacy form means all four reads. Never treat it as an
  // instruction to broaden a partial choice or override a parent.
  const legacy = posted.length === 1 && posted[0] === "on";
  if (legacy && (editor.graphTools.length !== MCP_GRAPH_TOOLS.length ||
      (saved.mode === "custom" && saved.graphTools))) return;
  const chosen = legacy ? [...MCP_GRAPH_TOOLS] : editor.graphTools.filter(tool => posted.includes(tool));
  if (!legacy && chosen.length !== posted.length) return;
  const graph = chosen.length > 0;
  const subset = graph && chosen.length !== MCP_GRAPH_TOOLS.length ? { graphTools: chosen } : {};
  const apps: { app: string; binding: string; tools: string[]; scopes: Scope[] }[] = [];
  const wanted = data.getAll("tool"), requested = data.getAll("scope");
  const tools = new Set(wanted);
  const scopes = new Set(requested);
  if (tools.size !== wanted.length || scopes.size !== requested.length) return;
  for (const app of editor.apps) {
    const chosenTools = app.tools.filter((t) => tools.delete(app.id + "_" + t.name)).map((t) => t.name);
    const chosenScopes = app.scopes.filter((s) => scopes.delete(app.id + "/" + s));
    if (!chosenTools.length && !chosenScopes.length) continue;
    const seen = data.getAll("binding." + app.id);
    if (!chosenTools.length || !chosenScopes.length || seen.length !== 1 || seen[0] !== app.binding) return;
    const names = new Set(chosenTools);
    if (app.tools.some(t => names.has(t.name) && !admitsTool(t, chosenScopes))) return;
    apps.push({ app: app.id, binding: app.binding, tools: chosenTools, scopes: chosenScopes });
  }
  if (tools.size || scopes.size) return;
  // Only server-stored grants can carry across pages. Preserve their exact
  // old bindings, so the next save cannot approve any change off screen.
  const existing = editor.selected.boundary;
  const remove = new Set(data.getAll("remove"));
  if (existing.mode === "custom") {
    const shown = new Set(editor.apps.map(a => a.id));
    for (const old of existing.apps) {
      if (!shown.has(old.app) && !remove.delete(old.app)) apps.push(old);
    }
  }
  if (remove.size) return;
  apps.sort((a, b) => a.app < b.app ? -1 : a.app > b.app ? 1 : 0);
  const parsed = McpBoundary.safeParse({ version: 1, mode, graph, ...subset, apps });
  return parsed.success ? parsed.data : undefined;
}
/** Diff only the visible catalog slice. Do not promise downstream access,
 * issue tokens, check private records or run any product or policy call. */
export async function previewSelection(editor: PermissionEditor, boundary: McpBoundary, readList = false, scopes?: ScopeDraft) {
  const projection = (b: McpBoundary) => {
    if (editor.managesEnrollment) return mcpAccess([ceiling(b)]);
    // This previews the stored tool choices independently of which
    // credential the agent can present. Keep the rule on the saved row.
    const saved = b.agentReads && editor.option.via?.kind === "agent" ? { ...b, agentReads: undefined } : b;
    return editor.connectionPreview(saved);
  };
  const prior = projection(editor.selected.boundary);
  const next = projection(boundary);
  const changes = await Promise.all(editor.apps.map(async app => {
    const [before, after] = await Promise.all([app.project(prior), app.project(next)]);
    const oldNames = new Set(before?.tools.map(t => t.name));
    const newNames = new Set(after?.tools.map(t => t.name));
    const added = app.tools.filter(t => !oldNames.has(t.name) && newNames.has(t.name));
    const removed = app.tools.filter(t => oldNames.has(t.name) && !newNames.has(t.name));
    return {
      id: app.id, added, removed,
      count: app.tools.filter(t => newNames.has(t.name)).length,
      scopesAdded: after?.scopes.filter(s => !before?.scopes.includes(s)) ?? [],
      scopesRemoved: before?.scopes.filter(s => !after?.scopes.includes(s)) ?? [],
    };
  }));
  const visible = new Set(editor.apps.map(a => a.id));
  const retained = new Set(boundary.mode === "custom" ? boundary.apps.map(a => a.app) : []);
  const previous = editor.selected.boundary;
  const forgotten = previous.mode === "custom"
    ? previous.apps.filter(a => !visible.has(a.app) && !retained.has(a.app)).map(a => a.app) : [];
  return {
    comparison: compareMcpBoundaries(editor.option.target.kind, previous, boundary),
    readList, scopes, boundary, changes, forgotten, coverage: await editor.coverage(),
    endBefore: prior.expiresAt, endAfter: next.expiresAt,
    keptElsewhere: [...retained].filter(a => !visible.has(a)).length,
    individualBlocked: !editor.managesEnrollment && editor.parentRequiresSelection && !editor.task && boundary.mode === "inherit",
    requiresBefore: editor.parentRequiresSelection || !!previous.requireSelection,
    requiresAfter: editor.parentRequiresSelection || !!boundary.requireSelection,
    graphBefore: editor.graphTools.filter(tool => prior.graphTools.includes(tool)),
    graphAfter: editor.graphTools.filter(tool => next.graphTools.includes(tool)),
  };
}
export type PermissionPreview = Awaited<ReturnType<typeof previewSelection>>;
