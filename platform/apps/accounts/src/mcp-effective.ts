import {
  AGENT_LAYER_APP, AGENTS_GATEWAY_SCOPE, MCP_ACCESS_KEY_CLIENT, MCP_AUDIENCE,
  MCP_READ_LIST_APPS, MCP_SCOPES, Slug, currentMcpProduct, mcpClientAllowed, mcpGraphSelection, mcpInputFieldLookup,
  mcpAccess, mcpAgentRule, mcpReadRow, missingMcpTickets,
} from "@admetos/contracts";
import { AGENT_AUTHORITY_SCOPE, AGENT_STATUS } from "./agents.js";
import { accessKeyCheck } from "./access-keys.js";
import { clientAppMetadata } from "./apps.js";
import { list } from "./installations.js";
import type { Sql } from "./limits.js";
import { consentScopes, GATEWAY_GRAPH_SCOPE } from "./mcp.js";
import { inspectLimits, targetsFor, type LimitIdentity, type LimitSnapshot } from "./mcp-boundaries.js";
import { permissionTeams } from "./mcp-connections.js";
import { catalogWindow, permitted, readChoices } from "./mcp-directory.js";
import { agentState, consentState, liveMembership } from "./mcp-identity.js";
import { consentTicketUsage } from "./mcp-ticket-receipt.js";
import { permissionContext } from "./mcp-permissions.js";
import { registration } from "./mcp-registration.js";
import type { Db } from "./org.js";

type Context = NonNullable<Awaited<ReturnType<typeof permissionContext>>>;
type Ceiling = {
  identity: LimitIdentity;
  limits: LimitSnapshot;
  scopes: string[];
  keyEnd?: number;
  ticketUsage?: ReturnType<typeof consentTicketUsage>;
  needsGovern?: boolean;
};

/** The session chooser establishes the viewer and target. Then load the
 * same live principal and rule snapshot used on the exchange path. No token
 * is issued, assumed, accepted or redeemed by this page. */
async function ceiling(store: Sql, context: Context, viewer: string): Promise<Ceiling | null> {
  const { org: { id, slug }, directory: { option } } = context;
  const { target } = option;
  if (target.kind === "agent" && context.admin) {
    const state = await agentState(store, id, target.agentId, { viewer });
    if (!state || state.identity.status !== AGENT_STATUS.active || state.identity.slug !== slug) return null;
    return {
      identity: { kind: "agent", agentId: target.agentId, org: { id } },
      limits: state.limits, scopes: state.graphScope ? MCP_SCOPES : MCP_SCOPES.filter(scope => scope !== GATEWAY_GRAPH_SCOPE),
      needsGovern: !list(state.identity.scopes).includes(AGENT_AUTHORITY_SCOPE),
    };
  }
  if (target.kind === "key") {
    const { keyId, userId } = target;
    const live = await accessKeyCheck(store)(keyId, userId, id);
    if (typeof live === "string" || live.org.slug !== slug) return null;
    return {
      identity: { kind: "person", userId, org: live.org, keyId, keyRequiresSelection: live.requiresSelection, clientId: MCP_ACCESS_KEY_CLIENT },
      limits: live.limits, scopes: live.scopes, keyEnd: Math.floor(live.expiresAt / 1000),
    };
  }
  if (target.kind !== "client") return null;
  const { userId, clientId } = target;
  const state = await consentState(store, id, userId, clientId);
  const org = state && liveMembership(id, state.identity);
  if (!state || !org || org.slug !== slug || state.identity.clientId !== clientId) return null;
  const row = state.identity;
  const app = clientAppMetadata(row.metadata);
  if (option.via?.kind === "specialist") {
    if (!app?.firstParty || app.appId !== AGENT_LAYER_APP) return null;
    return { identity: { kind: "person", userId, org, clientId, specialist: true },
      limits: state.limits, scopes: [AGENTS_GATEWAY_SCOPE] };
  }
  if (app || row.audience !== MCP_AUDIENCE || row.scopes === null || option.via?.kind !== "oauth" ||
      option.value !== "client:" + row.consentId) return null;
  return {
    identity: { kind: "person", userId, org, clientId, dpop: row.dpop === 1, registration: (await registration(row))?.pin },
    limits: state.limits, scopes: consentScopes(row.scopes),
    ticketUsage: state.limits.oauthApproval &&
      consentTicketUsage(state.limits.oauthApproval.tickets.inputs.hashes.length, row.usedSlots),
  };
}

/** A read-only ceiling for one real connection. Keep only the current
 * projection and non-sensitive layer summaries. Never serialize the full
 * policy, hidden product selections, other actors or callback allowlists. */
export async function connectionLimits(
  db: Db, store: Sql, viewer: string, slug: string, target: string, after?: string,
) {
  if (!Slug.safeParse(slug).success || !target || after !== undefined && !Slug.safeParse(after).success) return null;
  const context = await permissionContext(db, store, viewer, slug, target);
  if (!context || !context.directory.option.via) return null;
  const live = await ceiling(store, context, viewer);
  if (!live) return null;
  const { identity, limits, scopes, keyEnd, needsGovern } = live;
  const { access, layers, via } = inspectLimits(identity, limits);
  const targets = targetsFor(identity);
  const connection = layers.at(-1)!.boundary;
  const keySelection = via.kind === "key" && via.requiresSelection === true;
  const needsSelection = keySelection || layers.slice(0, -1).some(r => r.boundary.requireSelection);
  const missingSelection = needsSelection && connection.mode !== "custom" && !access.consentTickets;
  const clients = layers[0]!.boundary.clients;
  const rule = via.kind === "agent" ? mcpAgentRule(clients, connection.agentReads) : undefined;
  const agentReads = rule === "off" || rule === "general" ? undefined : rule;
  const reviewed = via.kind === "oauth" && limits.oauthApproval ? { ...via, approval: limits.oauthApproval } : via;
  const missingTickets = !!clients && missingMcpTickets(clients, reviewed, connection);
  const clientBlocked = !agentReads && !!clients && !mcpClientAllowed(clients, reviewed, undefined, connection);
  // Display only. No running token exists on this page. For an agent
  // requiring selected reads, show the union of eligible singleton selections.
  // Keep enrollment, expiry, safety and saved tool ceilings. No synthetic
  // run or candidate data ever flows to the issuer.
  const candidates = agentReads
    ? mcpAccess(layers.slice(0, -1).map(({ boundary }) => ({ ...boundary, clients: undefined })),
      { ...connection, agentReads: undefined }, via)
    : access;
  const personTeams = identity.kind === "person" && identity.org.teams?.length
    ? await permissionTeams(store, identity.org.id, viewer) : [];
  const teamNames = new Map(personTeams.map(t => [t.id, t.name]));
  const summaries = layers.map(({ boundary, revision }, i) => {
    const level = targets[i]!;
    const label = level.kind === "workspace" ? "Workspace" : level.kind === "person" ? "Personal limits"
      : level.kind === "team" ? "Team · " + (teamNames.get(level.teamId) ?? "Membership changed") : "This connection";
    return {
      label, mode: boundary.mode, revision, safety: boundary.safety, requireChangeReview: boundary.requireChangeReview, changeApproval: boundary.changeApproval,
      end: boundary.mode !== "off" ? boundary.expiresAt : undefined,
      individual: !!boundary.requireSelection, hasInputLimits: !!boundary.inputLimits,
      graphTools: mcpGraphSelection(boundary),
    };
  });
  const productWindow = needsGovern ? { apps: [], next: undefined } : await catalogWindow(
    store, identity.org.id, candidates.candidates, after, MCP_READ_LIST_APPS,
    async products => {
      const apps = (await (agentReads ? readChoices : permitted)(agentReads ? products.filter(currentMcpProduct) : products,
        { kind: identity.kind, scopes, ...(identity.kind === "person" ? { org: identity.org } : {}) },
        candidates)).filter(currentMcpProduct);
      if (!agentReads) return apps;
      return apps.map(app => ({ ...app, tools: app.tools.filter(t => mcpReadRow(app.id, t, "agent")) }))
        .filter(app => app.tools.length);
    },
    { maxTools: 1_000, reach: { scopes, agent: identity.kind === "agent" } },
  );
  const now = Math.floor(Date.now() / 1000);
  if (keyEnd !== undefined && keyEnd <= now) return null;
  const expired = access.expired;
  const graphScope = scopes.includes(GATEWAY_GRAPH_SCOPE);
  const graphTools = !needsGovern && graphScope ? access.graphTools : [];
  const { value, label } = context.directory.option;
  return {
    org: { slug, name: context.org.name }, target: value, label, kind: via.kind, summaries,
    fixedRead: context.directory.option.fixedRead === true,
    grantUsage: live.ticketUsage ?? context.directory.option.grantUsage,
    issueTogether: via.kind === "key" ? connection.mode === "custom" && !!connection.fixedReadInputs?.issueTogether
      : via.kind === "oauth" && !!limits.oauthApproval?.tickets.inputs.issueTogether,
    firstReads: limits.firstReads?.mode === "custom" ? limits.firstReads.expiresAt : undefined,
    keyEnd, keySelection, missingSelection, clientBlocked, missingTickets, agentReads, needsGovern, expired, now, safety: access.safety,
    requireChangeReview: access.requireChangeReview,
    changeApproval: access.changeApproval,
    graphScope, graph: graphTools.length > 0, graphTools,
    end: access.expiresAt, after,
    next: expired ? undefined : productWindow.next,
    apps: (expired ? [] : productWindow.apps).map(({ id, name, tools, requireChangeReview, inputLimits }) => {
      const fields = mcpInputFieldLookup(inputLimits);
      return {
        id, name, requireChangeReview, tools: tools.map(t => ({
          name: t.name, effect: t.effect, scopes: t.access!.scopes, readTicket: t.readTicket, credential: t.credential, areas: t.areas, irreversible: t.irreversible,
          restrictedInputs: fields?.(t),
        })),
      };
    }),
  };
}
export type ConnectionLimits = NonNullable<Awaited<ReturnType<typeof connectionLimits>>>;
