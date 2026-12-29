import { SigningKeyChanged, signingKeyHint, type SigningKeyCheck } from "./mcp-public-key.js";
import { delegatedSubject } from "./mcp-gateway-binding.js";
import { encodeMcpGroupGrants, encodeMcpReadResolution, encodeMcpTicketResolution, parseJson } from "@admetos/sdk/mcp-wire";
import { APIError } from "better-auth/api";
import { generateRandomString } from "better-auth/crypto";
import { resolveSigningKey, signJWT, type JwtOptions } from "better-auth/plugins";
import type { OAuthExtensionGrantHandler } from "@better-auth/oauth-provider";
import { base64url, createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload, type JWTVerifyGetKey } from "jose";
import {
  ACCESS_TOKEN_TYPE,
  mcpMount, mcpGatewayAudience, mcpGrantKind, hasMcpProductClaims,
  AGENT_AUTHORITY_APP,
  AGENT_LAYER_APP,
  AGENTS_GATEWAY_SCOPE,
  APP_ROLE,
  MCP_GRAPH_AUDIENCE,
  MCP_GRAPH_SCOPE,
  MCP_GRAPH_TTL_SECONDS,
  McpGraphPermit,
  AGENT_ROLE,
  AgentTokenClaims,
  EXCHANGED_TOKEN_TTL_SECONDS,
  MCP_CALL_TTL_SECONDS, HELD_CALL_TTL_SECONDS, type McpApprovalWitness,
  MCP_STATELESS_VERSION,
  MCP_ACCESS_KEY_CLIENT,
  MCP_AUDIENCE,
  MCP_AGENT_READ_AUDIENCE, MCP_AGENT_READ_TOKEN_BYTES, mcpAgentReadClaims, type McpAgentReadGrant,
  MCP_DISCOVERY_RESOURCE,
  MCP_DISCOVERY_TYPE,
  McpDiscoveryRequest,
  McpDiscoveryEnvelope,
  MCP_ACCESS_VERSION,
  MCP_GROUP_GRANTS_RESOURCE, MCP_GROUP_GRANTS_TYPE, MCP_GROUP_GRANTS_REQUEST_BYTES,
  McpGroupGrantsRequest, isMcpRead,
  MCP_READ_RESOLUTION_TYPE,
  MCP_READ_RESOLUTION_RESOURCE,
  MCP_READ_RESOLUTION_REQUEST_BYTES,
  McpResolutionRequest, McpBudgetRequest, declaredMcpBudgetReads, mcpReadTargets,
  resolutionBudgetRequest, projectMcpReadBudget, type McpReadBudget, type McpTicketPlanDecision,
  currentMcpProduct,
  resolvedReadNames,
  canonicalJson,
  mcpDigest,
  MCP_GATEWAY_APP,
  McpExchangePermit,
  mcpExchangeTools,
  mcpExchangeInputs,
  mcpIssuedPermit,
  mcpListRequest, mcpChangeListRequest,
  mcpAuthority,
  mcpListCatalog, type McpListingName,
  MemberRole,
  OrgClaim,
  Slug,
  agentIdFromSubject,
  isAgentToken,
  parseScopes,
  type McpAccess,
} from "@admetos/contracts";
import { AGENT_AUTHORITY_SCOPE, AGENT_STATUS } from "./agents.js";
import { appAudience, clientAppMetadata } from "./apps.js";
import { list } from "./installations.js";
import { REGISTERED_NAMES, permittedAtSnapshot, type CatalogEntry } from "./mcp-directory.js";
import type { Db } from "./org.js";
import type { AuditInput, AuditLog } from "./audit.js";
import type { ClientPin } from "./mcp-registration.js";
import { resolveLimits, resolveOAuthLimits, type LimitSnapshot } from "./mcp-boundaries.js";
import type { Sql } from "./limits.js";
import { readBudget, ticketPlanDecision, type KeyUsage, type ReadLedger } from "./mcp-read-budget.js";
import { agentReadReference, agentReadSpend } from "./mcp-agent-spend.js";
import type { ReadSlotSpend } from "./mcp-read-slots.js";
import { keyReadSpend, poolGuard, type PoolGuard } from "./mcp-key-spend.js";
import { oauthReadSpend } from "./mcp-oauth-spend.js";
import { agentState, consentState, liveMembership, type ConsentRow } from "./mcp-identity.js";
import type { AccessKeyCheck, ReadKeyMember } from "./access-keys.js";

/**
 * Accounts' side of the MCP gateway (ADR 0012, specs/mcp-gateway.md).
 *
 * The gateway holds a token with audience `MCP_AUDIENCE`: a person's, from an
 * MCP client that registered itself and signed in, or an agent's, minted
 * through the ADR 0011 grant. It never forwards that token to an app. It asks
 * here which installed apps it may reach (`mcpCatalog`) and exchanges the
 * token for one per app (`tokenExchangeGrant`, RFC 8693). Both re-check the
 * subject now, not as it was when the token was issued.
 */

export type Subject =
  | { kind: "person"; userId: string; keyId?: string; keyRequiresSelection?: boolean; specialist?: true; dpop?: boolean; registration?: ClientPin; org: OrgClaim; scopes: string[]; clientId: string; exp: number }
  | { kind: "agent"; agentId: string; name: string; org: OrgClaim; scopes: string[]; clientId: string; app: string; exp: number; reads?: McpAgentReadGrant };

export class Refused extends Error {
  constructor(
    readonly code: string,
    description: string,
  ) {
    super(description);
  }
}

/** Signature, issuer, `typ`, expiry, and the gateway's audience. Anything else is not a gateway token. */
async function verifyGatewayToken(token: string, jwks: JWTVerifyGetKey, issuer: string) {
  try {
    const { payload, protectedHeader } = await jwtVerify(token, jwks, {
      issuer, audience: [MCP_AUDIENCE, MCP_AGENT_READ_AUDIENCE], typ: "at+jwt", algorithms: ["ES256"],
    });
    if (payload.aud === MCP_AGENT_READ_AUDIENCE || "admetos_agent_reads" in payload) {
      if (!delegatedSubject() || token.length > MCP_AGENT_READ_TOKEN_BYTES || !mcpAgentReadClaims(payload)) {
        throw new Error("Invalid agent read assertion");
      }
    } else if (!mcpGatewayAudience(payload.aud, issuer)) throw new Error("Invalid gateway audience");
    // A bound access token is a delegated assertion only on the
    // trusted gateway binding. Never accept it as a public bearer.
    if ("cnf" in payload && (!delegatedSubject() || "key" in payload || "app" in payload ||
        !payload.cnf || typeof payload.cnf !== "object" || Array.isArray(payload.cnf) ||
        Object.keys(payload.cnf).length !== 1 || !("jkt" in payload.cnf) ||
        typeof payload.cnf.jkt !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(payload.cnf.jkt))) {
      throw new Error("Expected a delegated proof-bound subject");
    }
    return { payload, kid: protectedHeader.kid };
  } catch {
    throw new Refused("invalid_grant", "the subject token is not a valid gateway token");
  }
}

type Targets = readonly string[] | "graph" | { budget: McpBudgetRequest };

/** A refusal after current signature verification is auditable in the
 * claimed workspace. A provisional result must never reach that audit or
 * supply a grant. An absent principal, changed key or unsupported shape
 * takes the ordinary current-JWKS path. Infrastructure errors propagate. */
export function mcpSubjectResolver(
  issuer: string, load: () => Promise<JSONWebKeySet>, rules: Sql, accessKeys: AccessKeyCheck, compare: boolean,
) {
  const hints = signingKeyHint();
  async function resolve(claims: JWTPayload, targets?: Targets, check?: SigningKeyCheck) {
    try {
      const value = await resolveAuthority(rules, claims, accessKeys, targets, check);
      return { claims, value, error: undefined };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return { claims, error };
    }
  }
  return async (token: string, targets?: Targets) => {
    const delegated = compare && delegatedSubject();
    const candidate = delegated && hints.next();
    let changed = false;
    if (candidate) {
      // Check the signature again for every token, with the same JOSE
      // policy as the cold path. Only the authenticated header selects a hint.
      const provisional = await verifyGatewayToken(token, candidate.verify, issuer)
        .catch(error => { if (!(error instanceof Refused)) throw error; return undefined; });
      if (provisional?.kid === candidate.kid) {
        try {
          const result = await resolve(provisional.payload, targets, candidate.check);
          if (candidate.check.matched) return result;
        } catch (error) {
          if (!(error instanceof SigningKeyChanged)) throw error;
          candidate.discard();
          changed = true;
        }
      }
    }
    const keys = await load();
    const { payload, kid } = await verifyGatewayToken(token, createLocalJWKSet(keys), issuer);
    if (delegated && !changed) hints.remember(keys, kid);
    return resolve(payload, targets);
  };
}

type Presented = ReturnType<typeof mcpSubjectResolver>;

/**
 * Who the token speaks for, checked against today's state: a person still a
 * member with a verified address, through an MCP client still enabled and
 * still consented to for that org, or an agent still bound to the org, not
 * revoked, with Govern still installed there with `agents:act`.
 */
export async function resolveAuthority(
  rules: Sql, payload: JWTPayload, accessKeys?: AccessKeyCheck, targets?: Targets, signingKey?: SigningKeyCheck,
) {
  if (hasMcpProductClaims(payload)) throw new Refused("invalid_grant", "unexpected product credential");
  // Copy the exact bounded target set before yielding. Never resolve a
  // different selection from the one named in the database statement.
  const budgetRequest = typeof targets === "object" && "budget" in targets
    ? McpBudgetRequest.parse(targets.budget) : undefined;
  if (budgetRequest && !delegatedSubject()) throw new Refused("invalid_grant", "expected private directory");
  const observe = budgetRequest?.v === 2 ? "plan" : !!budgetRequest;
  const apps = budgetRequest ? [...mcpReadTargets(budgetRequest.reads).keys()].sort()
    : Array.isArray(targets) ? [...targets] as string[] : undefined;
  const resolve = async (actor: Subject, limits: LimitSnapshot,
    { limit, client, readMember, usage, agentMask }: {
      limit?: number; client?: ConsentRow; readMember?: ReadKeyMember; usage?: KeyUsage; agentMask?: number;
    } = {},
  ) => {
    const { subject, access } = client
      ? await resolveOAuthLimits(actor, limits, client)
      : { subject: actor, access: resolveLimits(actor, limits) };
    if (access.readGrantLimit !== limit || payload.admetos_metered_read !== (limit === undefined ? undefined : true) ||
        (limit !== undefined) !== !!readMember || access.perToolKey !== readMember?.oncePerTool || payload.admetos_key_once !== access.perToolKey) {
      throw new Refused("invalid_grant", "the key and its read limit differ");
    }
    const ticketed = typeof payload.mcpGrant === "string" && mcpGrantKind(payload.mcpGrant) === "tickets";
    if (access.consentTickets !== ticketed || (payload.mcpGrant !== undefined && !client)) {
      throw new Refused("invalid_grant", "the consent and grant differ");
    }
    if (ticketed) {
      if (!access.fixedInputs || !client || client.grantId !== payload.mcpGrant || actor.kind !== "person" ||
          actor.keyId || actor.specialist || "app" in payload || "key" in payload || "act" in payload ||
          "admetos_read_inputs" in payload) throw new Refused("invalid_grant", "the consent approval changed");
    } else if (actor.kind === "agent" && actor.reads) {
      if (payload.admetos_read_inputs !== undefined ||
          canonicalJson(access.fixedInputs ?? null) !== canonicalJson(actor.reads.inputs ?? null)) {
        throw new Refused("invalid_grant", "the agent read inputs changed");
      }
    } else if ((access.fixedInputs !== undefined || payload.admetos_read_inputs !== undefined) &&
        (!access.fixedInputs || !payload.admetos_read_inputs || subject.kind !== "person" || !subject.keyId ||
         canonicalJson(access.fixedInputs) !== canonicalJson(payload.admetos_read_inputs))) {
      throw new Refused("invalid_grant", "the input approval changed");
    }
    const products = apps ? await permittedAtSnapshot(subject, access, apps, limits.products) : undefined;
    let spend: ReadSlotSpend | undefined, guard: PoolGuard | undefined;
    if (ticketed && actor.kind === "person" && client) {
      spend = oauthReadSpend(rules, actor, client, limits);
    } else if (actor.kind === "agent" && actor.reads?.oncePerTool) {
      spend = agentReadSpend(rules, actor, payload.iss, payload.jti, actor.reads.inputs!, limits);
    } else if (readMember) {
      if (actor.kind !== "person" || !actor.keyId || actor.clientId !== MCP_ACCESS_KEY_CLIENT) {
        throw new Refused("invalid_grant", "the limited key changed");
      }
      if (readMember.oncePerTool) {
        if (!access.fixedInputs || access.fixedInputs.hashes.length !== limit) {
          throw new Refused("invalid_grant", "the per-tool approval changed");
        }
        spend = keyReadSpend(rules, actor, actor.keyId, readMember, access.fixedInputs, limits);
      } else {
        guard = poolGuard(actor, actor.keyId, readMember, limits);
      }
    }
    if (budgetRequest) {
      if (budgetRequest.org.id !== actor.org.id || budgetRequest.org.slug !== actor.org.slug ||
          actor.exp <= Math.floor(Date.now() / 1000) || !products) {
        throw new Refused("invalid_grant", "invalid budget subject");
      }
      let ledger: ReadLedger | undefined;
      if (ticketed) ledger = { kind: "oauth", slots: client?.usedSlots };
      else if (actor.kind === "agent" && actor.reads?.oncePerTool) ledger = { kind: "agent", mask: agentMask };
      else if (limit !== undefined) ledger = { kind: "key", usage };
      const visible = declaredMcpBudgetReads(budgetRequest.reads, products.filter(currentMcpProduct));
      if (budgetRequest.v === 2) return { subject, access, products,
        plan: ticketPlanDecision(access, visible, budgetRequest.reads.length, ledger) };
      return { subject, access, products, budget: readBudget(access, visible, ledger) };
    }
    return { subject, access, products, spend, guard };
  };
  const claimed = OrgClaim.safeParse(payload.org);
  if (!claimed.success) throw new Refused("invalid_grant", "the subject token names no organization");
  const scopes = parseScopes(typeof payload.scope === "string" ? payload.scope : "");
  const exp = typeof payload.exp === "number" ? payload.exp : 0;
  const clientId = typeof payload.client_id === "string" ? payload.client_id : "";
  if (!clientId) throw new Refused("invalid_grant", "the subject token names no client");

  const run = payload.aud === MCP_AGENT_READ_AUDIENCE || "admetos_agent_reads" in payload ||
    (Array.isArray(payload.aud) && payload.aud.includes(MCP_AGENT_READ_AUDIENCE));
  const reads = run ? mcpAgentReadClaims(payload)?.admetos_agent_reads : undefined;
  if (run && (!reads || !delegatedSubject() || targets === "graph")) {
    throw new Refused("invalid_grant", "a private agent read grant is required");
  }
  if (isAgentToken(payload as { sub?: unknown; org?: { role?: unknown } })) {
    const agent = AgentTokenClaims.safeParse(payload);
    if (!agent.success) throw new Refused("invalid_grant", "malformed agent token");
    const org = agent.data.org;
    const graph = targets === "graph" && scopes.includes(GATEWAY_GRAPH_SCOPE);
    const state = await agentState(rules, org.id, agent.data.agent.id, { apps, graph, signingKey,
      ...(observe === "plan" && { ticketPlan: true }),
      ...(reads && { readClient: clientId }),
      ...(budgetRequest && reads?.oncePerTool && { usage: { ref: await agentReadReference(payload.iss, payload.jti), exp } }) });
    if (!state || state.identity.status !== AGENT_STATUS.active) {
      throw new Refused("invalid_grant", "the agent is not active in that organization");
    }
    const principal = state.identity;
    if (!list(principal.scopes).includes(AGENT_AUTHORITY_SCOPE)) {
      throw new Refused("invalid_grant", `${AGENT_AUTHORITY_APP} is no longer installed with ${AGENT_AUTHORITY_SCOPE} in that organization`);
    }
    if (principal.slug !== org.slug) throw new Refused("invalid_grant", "unknown organization");
    if (graph && !state.graphScope) throw new Refused("invalid_scope", "no installed app grants agents this graph read");
    return resolve({
      kind: "agent",
      agentId: agent.data.agent.id,
      ...(reads && { reads }),
      name: principal.name,
      org: OrgClaim.parse({ id: org.id, slug: principal.slug, name: principal.orgName, role: AGENT_ROLE }),
      scopes,
      clientId,
      app: agent.data.app,
      exp,
    }, state.limits, { agentMask: principal.spent });
  }

  // A person, positively: a machine token (role `app`) never reaches the gateway.
  if (!MemberRole.safeParse(claimed.data.role).success || typeof payload.sub !== "string") {
    throw new Refused("invalid_grant", "the subject token is neither a person's nor an agent's");
  }
  const userId = payload.sub;
  const expected = claimed.data;
  const checkMembership = (org: OrgClaim) => {
    if (org.role !== expected.role || org.slug !== expected.slug || org.id !== expected.id) {
      throw new Refused("invalid_grant", "the membership or address changed");
    }
    if (org.membershipVersion !== expected.membershipVersion) {
      throw new Refused("invalid_grant", "the membership version changed");
    }
  };
  if (clientId === MCP_ACCESS_KEY_CLIENT) {
    const keyId = typeof payload.key === "string" ? payload.key : "";
    const live = accessKeys && keyId ? await accessKeys(keyId, userId, expected.id, apps, signingKey, observe) : "access keys are not accepted here";
    if (typeof live === "string") throw new Refused("invalid_grant", live);
    checkMembership(live.org);
    return resolve({
      kind: "person", userId, keyId, ...(live.requiresSelection ? { keyRequiresSelection: true } : {}), org: live.org, clientId, scopes: scopes.filter(s => live.scopes.includes(s)),
      exp: Math.min(exp, Math.floor(live.expiresAt / 1000)),
    }, live.limits, { limit: live.readGrantLimit, readMember: live.readMember, usage: live.usage });
  }

  const sid = payload.app === AGENT_LAYER_APP && typeof payload.sid === "string" ? payload.sid : undefined;
  const grant = payload.mcpGrant;
  if (grant !== undefined && (typeof grant !== "string" || !mcpGrantKind(grant))) {
    throw new Refused("invalid_grant", "invalid MCP authorization");
  }
  const state = await consentState(rules, expected.id, userId, clientId, apps, sid, grant, signingKey, observe);
  const org = state && liveMembership(expected.id, state.identity);
  if (!state || !org) throw new Refused("invalid_grant", "no unique verified membership and client consent");
  checkMembership(org);
  const row = state.identity;
  if (!row.clientId) throw new Refused("invalid_grant", "the client is unknown or disabled");
  const app = clientAppMetadata(row.metadata);
  // A specialist has an additional, live session and refresh token check.
  if (app?.appId === AGENT_LAYER_APP && app.firstParty) {
    if (scopes.length !== 1 || scopes[0] !== AGENTS_GATEWAY_SCOPE) throw new Refused("invalid_grant", `the agent layer carries ${AGENTS_GATEWAY_SCOPE} alone`);
    const ends = Math.min(exp, dockExpiry(row.sessionEnd), dockExpiry(row.refreshEnd));
    if (!sid || ends <= Math.floor(Date.now() / 1000)) throw new Refused("invalid_grant", "the dock session has ended");
    return resolve({ kind: "person", userId, org, scopes, clientId, specialist: true, exp: ends }, state.limits);
  }
  if (app || row.audience !== MCP_AUDIENCE) throw new Refused("invalid_grant", "the client is unknown or disabled");
  // Only the private, proof-verified gateway path can present cnf.
  // Re-check today's registration even for an unexpired older token.
  if (row.dpop !== 0 && (row.dpop !== 1 || !("cnf" in payload) || !delegatedSubject())) {
    throw new Refused("invalid_grant", "the client requires sender proof");
  }
  if (row.scopes === null) throw new Refused("invalid_grant", "consent for the client was revoked");
  if (grant ? grant !== row.grantId : row.bound !== 0) {
    throw new Refused("invalid_grant", "the MCP authorization has ended");
  }
  const consented = new Set(consentScopes(row.scopes));
  const ceiling = row.ceiling == null ? undefined : new Set(consentScopes(row.ceiling));
  return resolve({
    kind: "person", userId, org, scopes: scopes.filter(s => consented.has(s) && (!ceiling || ceiling.has(s))), clientId, exp,
    dpop: row.dpop === 1,
  }, state.limits, { client: row });
}

export function consentScopes(value: unknown): string[] {
  return typeof value === "string" && !value.trim().startsWith("[") ? value.split(/[\s,]+/).filter(Boolean) : list(value);
}

// A name vector can recur only when the declaration reader has the
// exact same immutable, validated registration. No grant is cached.
const listingCatalogs = new WeakMap<readonly McpListingName[], ReturnType<typeof mcpListCatalog>>();
async function issueListSelection(entry: CatalogEntry, selected: CatalogEntry["tools"]) {
  const names = entry[REGISTERED_NAMES];
  if (!names) throw new Refused("invalid_target", "missing product registration");
  let catalog = listingCatalogs.get(names);
  if (!catalog) {
    catalog = mcpListCatalog(entry.id, names);
    if (Object.isFrozen(names)) listingCatalogs.set(names, catalog);
  }
  return catalog.issue(selected.map(t => t.name));
}

/** Compare against the fresh directory, not a tool/scope supplied by the
 * client. The authorized gateway binds the call parameters after policy.
 * An older gateway can only use an unrestricted, legacy registration. */
async function bindExchange(entry: CatalogEntry, body: Record<string, unknown>) {
  const asked = "scope" in body ? parseScopes(typeof body.scope === "string" ? body.scope : "") : entry.scopes;
  const scopes = entry.scopes.filter(s => (asked as string[]).includes(s));
  if (!scopes.length) throw invalidExchangeScope();
  if (!("admetos_mcp" in body)) {
    if (entry.restricted || entry.tools.some(t => t.access)) throw new Refused("invalid_request", "the gateway must bind this exchange");
    return { scopes, permit: undefined, selection: undefined, approval: undefined };
  }
  let request: McpExchangePermit;
  try {
    const raw = body.admetos_mcp;
    if (typeof raw !== "string" || raw.length > 3072 || (entry.inputLimits && !delegatedSubject())) throw new Error();
    request = McpExchangePermit.parse(JSON.parse(raw));
    if ("selection" in request) {
      if (!delegatedSubject() || raw !== JSON.stringify(request)) throw new Error();
    } else if ("approval" in request) {
      // A confidential OAuth client alone cannot attest to votes. Only
      // the trusted gateway binding, in the unique issuer wire order.
      if (raw.length > 2048 || !delegatedSubject() || raw !== JSON.stringify(request)) throw new Error();
    } else if (raw.length > 1024) throw new Error();
  } catch {
    throw new Refused("invalid_request", "invalid MCP binding");
  }
  const tool = request.purpose === "list" ? undefined : request.tool;
  const expected = "onlyChange" in request ? await mcpChangeListRequest(entry, request.onlyChange)
    : "onlyReads" in request ? await mcpListRequest(entry, request.onlyReads) : await mcpAuthority(entry, tool, "approval" in request ? request.approval : undefined);
  if (request.authority !== expected.authority || request.destination !== expected.destination) {
    throw new Refused("invalid_target", "MCP authority changed, rediscover the tool");
  }
  return narrowExchange(entry, request, scopes);
}

// Same check before either debit path. The product must still bind
// the signed proof to its actual request body.
function checkInput(access: McpAccess, entry: CatalogEntry, permit: ReturnType<typeof mcpIssuedPermit> | undefined) {
  if (permit?.purpose === "call") {
    if (!access.matchesInput(entry.id, permit.tool, permit.fixedInput) || (permit.fixedInput &&
        (permit.effect !== "read" || entry.protocolVersion !== MCP_STATELESS_VERSION))) {
      throw new Refused("invalid_target", "the requested read is outside the input approval");
    }
  } else if (access.fixedInputs && permit?.purpose !== "list") {
    throw new Refused("invalid_target", "a reviewed read is required");
  }
}

const invalidExchangeScope = () => new Refused("invalid_scope", "no valid scopes for the requested operation");

/** Only after checking an incoming binding or constructing it ourselves
 * from this same subject and snapshot. Both must pass the same scope,
 * effect and registered tool selection checks. */
async function narrowExchange(entry: CatalogEntry, request: McpExchangePermit, scopes: CatalogEntry["scopes"]) {
  if (!scopes.length) throw invalidExchangeScope();
  const permit = mcpIssuedPermit(request);
  const tool = permit.purpose === "list" ? undefined : permit.tool;
  const eligible = mcpExchangeTools(entry, request);
  if (!eligible || (tool !== undefined && !eligible.length)) throw new Refused("invalid_target", "this tool is not approved");
  if ((entry.inputLimits || "selection" in request) && !await mcpExchangeInputs(entry, request)) {
    throw new Refused("invalid_target", "the selected change inputs do not match");
  }
  if (permit.purpose === "status" && (entry.protocolVersion !== MCP_STATELESS_VERSION || !eligible[0]?.access)) {
    throw new Refused("invalid_target", "this product cannot report operation status");
  }
  if (permit.purpose !== "list" && permit.effect !== eligible[0]?.effect) {
    throw new Refused("invalid_target", "the tool effect changed, rediscover the tool");
  }
  if (eligible.length && eligible.every(t => t.access)) {
    const needed = new Set<string>(eligible.flatMap(t => t.access!.scopes));
    scopes = scopes.filter(s => needed.has(s));
    if (scopes.length !== needed.size) throw invalidExchangeScope();
  }
  const selection = permit.purpose === "list" && entry.protocolVersion === MCP_STATELESS_VERSION &&
    eligible.length && eligible.every(t => t.access) ? await issueListSelection(entry, eligible) : undefined;
  return { scopes, permit, selection, approval: "approval" in request ? request.approval : undefined };
}

/** A fresh subject, including its client and complete chain. The
 * gateway also excludes the principal chain at the original hold. */
function independentApproval(approval: McpApprovalWitness, subject: Subject, claims: JWTPayload) {
  const principal = subject.kind === "agent" ? subject.agentId : subject.userId;
  const exclude = new Set([principal, subject.clientId, claims.sub]);
  let hop = claims.act;
  for (let i = 0; hop !== undefined; i++) {
    if (i >= 8 || !hop || typeof hop !== "object" || !("sub" in hop) || typeof hop.sub !== "string") return false;
    exclude.add(hop.sub);
    exclude.add(agentIdFromSubject(hop.sub) ?? hop.sub);
    hop = "act" in hop ? hop.act : undefined;
  }
  const remaining = approval.expiresAt - Math.floor(Date.now() / 1000);
  return remaining > 0 && remaining <= HELD_CALL_TTL_SECONDS + 5 && approval.people.every(id => !exclude.has(id));
}

const APP_AUDIENCE_PREFIX = appAudience("");

/**
 * What the gateway may read at the event bus for a subject: the workspace's
 * shared graph (cards and links), and nothing else. Only for a subject that
 * itself holds `events:read`.
 */
export const GATEWAY_GRAPH_SCOPE = MCP_GRAPH_SCOPE;

/**
 * RFC 8693 token exchange, for the gateway's first-party client only:
 *
 *   grant_type=urn:ietf:params:oauth:grant-type:token-exchange
 *   subject_token=<gateway token>&subject_token_type=urn:ietf:params:oauth:token-type:access_token
 *   resource=urn:admetos:app:<id>[&scope=…][&requested_token_type=…access_token]
 *
 * or `resource=urn:admetos:mcp:graph` with an `admetos_mcp` request
 * binding. The gateway reads as itself (`app` and `sub` `mcp`, `org.role`
 * `app`), with `events:read` alone, for a subject that holds it.
 *
 * The client is authenticated first. The subject must be a gateway token
 * (`MCP_AUDIENCE`) that still resolves (`resolveAuthority`); the resource one app
 * installed in its org. An agent gets an ADR 0011 agent token for the app, a
 * person a person access token. `exp` is the subject's or 5 minutes, whichever
 * is first; no `sid`, refresh token or ID token.
 */
export function tokenExchangeGrant(
  jwtOptions: JwtOptions,
  present: Presented,
  audit: AuditLog,
): OAuthExtensionGrantHandler {
  return async ({ ctx, provider }) => {
    const { client } = await provider.authenticateClient();
    const meta = clientAppMetadata(client.metadata);
    if (client.tokenEndpointAuthMethod === "none" || !meta || meta.appId !== MCP_GATEWAY_APP || !meta.firstParty) {
      throw grantError("unauthorized_client", "only the MCP gateway may exchange tokens");
    }
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
    const subjectToken = str("subject_token");
    if (!subjectToken || str("subject_token_type") !== ACCESS_TOKEN_TYPE) {
      throw grantError("invalid_request", "send subject_token with subject_token_type access_token");
    }
    if ("actor_token" in body) throw grantError("invalid_request", "actor tokens are not accepted");
    if (str("requested_token_type") === MCP_GROUP_GRANTS_TYPE) {
      if (!delegatedSubject()) throw grantError("unauthorized_client", "grouped grants need the private gateway");
      if (body.resource !== MCP_GROUP_GRANTS_RESOURCE || "scope" in body || "audience" in body) {
        throw grantError("invalid_target", "use the exact group resource and no scope override");
      }
      let group: McpGroupGrantsRequest;
      try {
        const raw = body.admetos_mcp;
        if (typeof raw !== "string" || raw.length > MCP_GROUP_GRANTS_REQUEST_BYTES ||
            new TextEncoder().encode(raw).length > MCP_GROUP_GRANTS_REQUEST_BYTES) throw Error();
        group = McpGroupGrantsRequest.parse(parseJson(raw));
        if (raw !== canonicalJson(group)) throw Error();
      } catch {
        throw grantError("invalid_request", "invalid grouped read bindings");
      }
      return readGrantSet(ctx, jwtOptions, present, subjectToken, group, audit);
    }
    if (str("requested_token_type") === MCP_READ_RESOLUTION_TYPE) {
      // Only the named gateway binding, with client authentication above.
      // An HTTP header alone cannot establish delegatedSubject().
      if (!delegatedSubject()) throw grantError("unauthorized_client", "read resolution needs the private gateway");
      if (body.resource !== MCP_READ_RESOLUTION_RESOURCE || "scope" in body || "audience" in body) {
        throw grantError("invalid_target", "read resolution requires its own target and no scope overrides");
      }
      let selection: McpResolutionRequest;
      try {
        const raw = body.admetos_mcp;
        if (typeof raw !== "string" || raw.length > MCP_READ_RESOLUTION_REQUEST_BYTES ||
            new TextEncoder().encode(raw).length > MCP_READ_RESOLUTION_REQUEST_BYTES) throw new Error();
        selection = McpResolutionRequest.parse(parseJson(raw));
        if (raw !== canonicalJson(selection)) throw new Error(); // reject ambiguous encodings and duplicate fields
      } catch {
        throw grantError("invalid_request", "invalid MCP read selection");
      }
      return discoverySet(ctx, jwtOptions, present, subjectToken, selection, audit);
    }
    if (str("requested_token_type") === MCP_DISCOVERY_TYPE) {
      // Only the confidential gateway authenticated above reaches here.
      if (body.resource !== MCP_DISCOVERY_RESOURCE || "scope" in body || "audience" in body) {
        throw grantError("invalid_target", "discovery needs its own target and no scope overrides");
      }
      if (typeof body.admetos_mcp !== "string" || body.admetos_mcp.length > 4096) {
        throw grantError("invalid_request", "send a bounded list of discovery bindings");
      }
      let batch: McpDiscoveryRequest;
      try {
        batch = McpDiscoveryRequest.parse(JSON.parse(body.admetos_mcp));
      } catch {
        throw grantError("invalid_request", "invalid MCP discovery bindings");
      }
      return discoverySet(ctx, jwtOptions, present, subjectToken, batch, audit);
    }
    if ("requested_token_type" in body && str("requested_token_type") !== ACCESS_TOKEN_TYPE) {
      throw grantError("invalid_request", "only access tokens are issued");
    }
    const resource = body.resource;
    const graph = resource === MCP_GRAPH_AUDIENCE;
    if (typeof resource !== "string" || (!graph && !resource.startsWith(APP_AUDIENCE_PREFIX))) {
      throw grantError("invalid_target", "name one app audience or the MCP graph audience as the resource");
    }
    const issuer = jwtOptions.jwt?.issuer ?? "";
    if (graph) {
      const raw = str("admetos_mcp");
      if ("audience" in body || !raw || raw.length > 512) throw grantError("invalid_request", "one bound graph request is required");
      let permit: McpGraphPermit;
      try {
        permit = McpGraphPermit.parse(JSON.parse(raw));
        // Private gateway wire format. Only the unique, compact tuple in
        // field order v, purpose, tool, request can enter a signed grant.
        if (raw !== JSON.stringify(permit)) throw Error();
      } catch {
        throw grantError("invalid_request", "invalid MCP graph binding");
      }
      return graphToken(ctx, jwtOptions, present, issuer, subjectToken, permit,
        "scope" in body ? str("scope") : undefined, audit);
    }
    const appId = resource.slice(APP_AUDIENCE_PREFIX.length);

    let subject: Subject;
    let access: McpAccess;
    let spend: ReadSlotSpend | undefined, guard: PoolGuard | undefined;
    let reach: Awaited<ReturnType<typeof bindExchange>>;
    let claims: JWTPayload | undefined;
    try {
      const valid = Slug.safeParse(appId).success;
      const proof = await present(subjectToken, valid ? [appId] : undefined);
      claims = proof.claims;
      if (!valid) throw new Refused("invalid_target", "invalid MCP product");
      if (proof.error) throw proof.error;
      const resolved = proof.value;
      ({ subject, access, spend, guard } = resolved);
      const entry = resolved.products?.[0];
      if (!entry) throw new Refused("invalid_target", "this subject cannot reach that MCP app");
      reach = await bindExchange(entry, body);
      if (subject.kind === "agent" && subject.reads &&
          (reach.approval || !reach.permit || (reach.permit.purpose !== "list" &&
            (reach.permit.purpose !== "call" || reach.permit.effect !== "read")))) {
        throw new Refused("invalid_target", "a read grant cannot authorize this operation");
      }
      if (reach.approval && !independentApproval(reach.approval, subject, claims)) {
        throw new Refused("invalid_grant", "independent approval is unavailable");
      }
      checkInput(access, entry, reach.permit);
    } catch (err) {
      if (err instanceof Refused) {
        // A token this issuer signed but that no longer resolves (a removed member, a revoked agent) is audited in its workspace.
        if (claims) await auditExchange(audit, claims, appId, "failure", { reason: err.code });
        throw grantError(err.code, err.message);
      }
      throw err;
    }
    const { scopes, permit, approval } = reach;
    const iat = Math.floor(Date.now() / 1000);
    const exp = Math.min(subject.exp, access.expiresAt ?? Infinity, approval?.expiresAt ?? Infinity, iat + (permit && permit.purpose !== "list" ? MCP_CALL_TTL_SECONDS : EXCHANGED_TOKEN_TTL_SECONDS));
    if (exp <= iat) throw grantError("invalid_grant", "the subject token has expired");
    if (approval) {
      const admitted = permit?.purpose === "call" && permit.effect !== "read" && permit.definition &&
        access.readGrantLimit === undefined && await audit.recordApprovedChange(exchangeEntry(claims, appId, "success", {
          scopes: scopes.join(" "), purpose: "call", tool: permit.tool, authority: permit.authority,
        }), approval, exp).catch(() => {
          throw new APIError("SERVICE_UNAVAILABLE", {
            error: "temporarily_unavailable", error_description: "The live approval check could not be completed.",
          });
        });
      if (!admitted) {
        await auditExchange(audit, claims, appId, "failure", { reason: "approval_unavailable" });
        throw grantError("invalid_grant", "independent approval is unavailable");
      }
    } else if (spend && permit?.purpose !== "list") {
      if (permit?.purpose !== "call" || permit.effect !== "read" || !permit.fixedInput ||
          !(await spend(exp, [{ app: appId, tool: permit.tool, scopes: scopes.join(" "), proof: permit.fixedInput }])
            .catch(unknownSlotSpend)).has(0)) {
        await auditExchange(audit, claims, appId, "failure", { reason: subject.kind === "agent" ? "agent_read_unavailable" : "read_grant_unavailable" });
        throw grantError("invalid_grant", "the read ticket is unavailable");
      }
      reach.permit = mcpIssuedPermit(permit, true);
    } else if (access.readGrantLimit !== undefined && permit?.purpose !== "list") {
      // One debit per action credential, including each member of a group.
      // A signing error, lost response or product denial cannot refund it.
      if (subject.kind !== "person" || !subject.keyId || permit?.purpose !== "call" || permit.effect !== "read" ||
          !guard || !await audit.reserveFixedRead({
            guard,
            userId: subject.userId, organizationId: subject.org.id, keyId: subject.keyId, app: appId,
            limit: access.readGrantLimit, expiresAt: exp,
            detail: { via: MCP_GATEWAY_APP, scopes: scopes.join(" "), purpose: "call", tool: permit.tool },
          }).catch(() => {
            // An interrupted response can follow a committed debit.
            // Never retry or include the statement or credential in logs.
            throw new APIError("SERVICE_UNAVAILABLE", {
              error: "temporarily_unavailable", error_description: "Read grant status unknown. Check the key before another request.",
            });
          })) {
        await auditExchange(audit, claims, appId, "failure", { reason: "read_grant_unavailable" });
        throw grantError("invalid_grant", "the fixed key cannot grant another read");
      }
      reach.permit = mcpIssuedPermit(permit, true);
    } else {
      await auditExchange(audit, claims, appId, "success", {
        scopes: scopes.join(" "), ...(permit ? { purpose: permit.purpose } : {}),
        ...(permit && permit.purpose !== "list" ? { tool: permit.tool } : {}),
      });
    }
    const accessToken = await appToken(ctx, jwtOptions, { subject, org: subject.org, issuer, iat, exp, consentTickets: access.consentTickets }, appId, reach);
    if (Date.now() >= exp * 1000) throw grantError("invalid_grant", "the subject token has expired");
    return {
      access_token: accessToken,
      issued_token_type: ACCESS_TOKEN_TYPE,
      token_type: "Bearer",
      expires_in: exp - iat,
      expires_at: exp,
      scope: scopes.join(" "),
      refresh_token: undefined,
      id_token: undefined,
    } as Awaited<ReturnType<OAuthExtensionGrantHandler>>;
  };
}

type GrantContext = Parameters<OAuthExtensionGrantHandler>[0]["ctx"];
type Issue = { consentTickets: boolean; subject: Subject; org: OrgClaim; issuer: string; iat: number; exp: number };

/** Ordinary exchange and batched discovery issue the very same per-app
 * JWT. There is no product-verifier mode that accepts a combined token. */
async function appToken(ctx: GrantContext, jwtOptions: JwtOptions, issue: Issue, appId: string,
  { scopes, permit, selection }: Awaited<ReturnType<typeof bindExchange>>,
  resolvedKey?: NonNullable<Awaited<ReturnType<typeof resolveSigningKey>>>) {
  const { subject, org, issuer, iat, exp } = issue;
  const once = subject.kind === "agent" && subject.reads?.oncePerTool;
  if (issue.consentTickets && (subject.kind !== "person" || subject.keyId || subject.specialist ||
      (permit?.purpose !== "list" && (permit?.purpose !== "call" || !permit.singleUse || !permit.fixedInput || permit.effect !== "read")))) {
    throw grantError("invalid_grant", "an exact OAuth ticket is required");
  }
  if (once && permit?.purpose !== "list" &&
      (permit?.purpose !== "call" || !permit.singleUse || !permit.fixedInput || permit.effect !== "read")) {
    throw grantError("invalid_grant", "a single-use agent ticket is required");
  }
  const common = {
    iss: issuer, aud: appAudience(appId), iat, exp, jti: generateRandomString(32, "a-z", "A-Z", "0-9"),
    client_id: subject.clientId, org, scope: scopes.join(" "), ...(permit ? { admetos_mcp: permit } : {}),
    ...(issue.consentTickets && permit?.purpose === "call" && { admetos_oauth_ticket: true }),
    ...(subject.kind === "agent" && subject.reads?.inputs && permit?.purpose === "call" && permit.fixedInput
      ? { admetos_agent_input: once ? "once" : true } : {}),
    ...(selection ? { admetos_mcp_selection: selection } : {}),
  };
  const payload = subject.kind === "agent"
    ? { ...common, sub: `agent:${subject.agentId}`, app: subject.app, agent: { id: subject.agentId, name: subject.name } }
    : { ...common, sub: subject.userId };
  return signJWT(ctx, { options: jwtOptions, resolvedKey, header: { typ: "at+jwt" }, payload });
}

function unknownSlotSpend(): never {
  // A committed reservation can precede a lost response. Never retry,
  // refund, or expose the SQL, registration metadata or argument proof.
  throw new APIError("SERVICE_UNAVAILABLE", {
    error: "temporarily_unavailable", error_description: "Read ticket status unknown. Check the audit before another request.",
  });
}

/** Authenticate one live group and recheck every call independently.
 * No policy bypass, scope union, common product bearer or action cache.
 * The success ledger records issuance reservations, as for single calls. */
async function readGrantSet(
  ctx: GrantContext, jwtOptions: JwtOptions, present: Presented, token: string,
  input: McpGroupGrantsRequest, audit: AuditLog,
) {
  let claims: JWTPayload | undefined;
  let subject: Subject;
  let access: McpAccess;
  let products: CatalogEntry[];
  let spend: ReadSlotSpend | undefined, guard: PoolGuard | undefined;
  try {
    const proof = await present(token, [...new Set(input.calls.map(c => c.app))].sort());
    claims = proof.claims;
    if (proof.error) throw proof.error;
    ({ subject, access, spend, guard } = proof.value);
    if (input.org.id !== subject.org.id || input.org.slug !== subject.org.slug) {
      throw new Refused("invalid_grant", "the subject workspace differs");
    }
    products = proof.value.products ?? [];
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    if (claims) await auditExchange(audit, claims, MCP_GATEWAY_APP, "failure", { reason: err.code, purpose: "call" });
    throw grantError(err.code, err.message);
  }
  const verified = claims;
  const iat = Math.floor(Date.now() / 1000);
  const exp = Math.min(subject.exp, access.expiresAt ?? Infinity, iat + MCP_CALL_TTL_SECONDS);
  const fresh = () => {
    if (Date.now() >= exp * 1000) throw grantError("invalid_grant", "the subject token has expired");
  };
  fresh();
  const decisions = await Promise.all(input.calls.map(async ({ app, permit }) => {
    try {
      const entry = products.find(e => e.id === app);
      if (!entry || !currentMcpProduct(entry) || !isMcpRead(entry.tools.find(t => t.name === permit.tool))) {
        throw new Refused("invalid_target", "a current reviewed read is required");
      }
      const reach = await bindExchange(entry, { admetos_mcp: JSON.stringify(permit) });
      checkInput(access, entry, reach.permit);
      return { app, reach, detail: { via: MCP_GATEWAY_APP, scopes: reach.scopes.join(" "), purpose: "call" as const, tool: permit.tool } };
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      return { app, reason: err.code };
    }
  }));

  const limit = access.readGrantLimit;
  const reads = decisions.flatMap(d => d.detail ? [{ app: d.app, detail: d.detail }] : []);
  const { requireAllTickets } = input;
  // Never silently downgrade an unmetered credential, a stale product
  // or a failed approval to a partial reservation.
  const blocked = requireAllTickets && ((!spend && limit === undefined) || reads.length !== decisions.length);
  let count = blocked ? 0 : reads.length;
  let slots: ReadonlySet<number> | undefined;
  if (spend && count) {
    slots = await spend(exp, decisions.map(({ app, detail, reach }) => {
      const permit = reach?.permit;
      return detail && permit?.purpose === "call" && permit.effect === "read"
        ? { app, tool: permit.tool, scopes: detail.scopes, proof: permit.fixedInput } : null;
    }), requireAllTickets).catch(unknownSlotSpend);
    count = slots.size;
  } else if (limit !== undefined && count) {
    if (subject.kind !== "person" || !subject.keyId || !guard) throw grantError("invalid_grant", "expected a fixed key");
    count = await audit.reserveFixedReads({
      userId: subject.userId, organizationId: subject.org.id, keyId: subject.keyId,
      guard, limit, expiresAt: exp, reads, requireAllTickets,
    }).catch(() => {
      throw new APIError("SERVICE_UNAVAILABLE", {
        error: "temporarily_unavailable", error_description: "Read grant status unknown. Check the key before another request.",
      });
    });
  }
  if (requireAllTickets && count && count !== decisions.length) throw Error("Unconfirmed group reservation");
  let position = 0;
  const records: AuditInput[] = [];
  const selected = decisions.map(({ app, reach, detail, reason }, index) => {
    if (!reach || !detail || (slots ? !slots.has(index) : position++ >= count)) {
      records.push(exchangeEntry(verified, app, "failure", { purpose: "call", reason: reason ?? "read_grant_unavailable" }));
      return null;
    }
    // Capped grants already have an audit bound to their ordinal or input slot.
    if (limit === undefined && !slots) records.push(exchangeEntry(verified, app, "success", detail));
    else reach.permit = mcpIssuedPermit(reach.permit!, true);
    return { app, reach, scope: detail.scopes };
  });
  if (records.length) await audit.recordBatch(records);
  fresh();
  const issue = { subject, org: subject.org, issuer: jwtOptions.jwt?.issuer ?? "", iat, exp, consentTickets: access.consentTickets };
  const key = count ? await resolveSigningKey(ctx, jwtOptions) : null;
  const entries = await Promise.all(selected.map(async slot => slot && ({
    scope: slot.scope, access_token: await appToken(ctx, jwtOptions, issue, slot.app, slot.reach, key ?? undefined),
  })));
  const wire = encodeMcpGroupGrants({
    v: 1, accessVersion: MCP_ACCESS_VERSION, org: input.org, request: await mcpDigest(input), entries,
    ...(requireAllTickets && { requireAllTickets }),
  });
  fresh();
  return {
    access_token: wire, issued_token_type: MCP_GROUP_GRANTS_TYPE, token_type: "N_A",
    expires_in: exp - iat, expires_at: exp, scope: "", refresh_token: undefined, id_token: undefined,
  } as unknown as Awaited<ReturnType<OAuthExtensionGrantHandler>>;
}

/** Resolve the subject, permission levels and installation block once per
 * wave. Independently re-bind and audit each list grant. A narrowed app
 * gets no entry. An infrastructure error aborts the entire response. */
async function discoverySet(
  ctx: GrantContext, jwtOptions: JwtOptions, present: Presented,
  token: string, input: McpDiscoveryRequest | McpResolutionRequest, audit: AuditLog,
) {
  const issuer = jwtOptions.jwt?.issuer ?? "";
  const selection = Array.isArray(input) ? undefined : input;
  const batch = Array.isArray(input) ? input : input.targets;
  const request = selection && resolutionBudgetRequest(selection);
  let observed: McpReadBudget | undefined;
  let plan: McpTicketPlanDecision | undefined;
  let claims: JWTPayload | undefined;
  let subject: Subject;
  let access: McpAccess;
  let products: CatalogEntry[];
  try {
    const proof = await present(token, request ? { budget: request } : batch.map(r => r.app));
    claims = proof.claims;
    if (proof.error) throw proof.error;
    const resolved = proof.value;
    ({ subject, access, budget: observed, plan } = resolved);
    if ((request?.v === 1) !== !!observed || (request?.v === 2) !== !!plan) {
      throw new Refused("invalid_grant", "unconfirmed budget selection");
    }
    if (selection && (subject.org.id !== selection.org.id || subject.org.slug !== selection.org.slug)) {
      throw new Refused("invalid_grant", "the subject workspace differs");
    }
    products = resolved.products ?? [];
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    if (claims) await auditExchange(audit, claims, MCP_GATEWAY_APP, "failure", { reason: err.code, purpose: "list" });
    throw grantError(err.code, err.message);
  }
  const verified = claims;
  const iat = Math.floor(Date.now() / 1000);
  const exp = Math.min(subject.exp, access.expiresAt ?? Infinity, iat + EXCHANGED_TOKEN_TTL_SECONDS);
  if (exp <= iat) throw grantError("invalid_grant", "the subject token has expired");
  const issue = { subject, org: subject.org, issuer, iat, exp, consentTickets: access.consentTickets };
  const decisions = await Promise.all(batch.map(async target => {
    const { app } = target;
    try {
      const entry = products.find(e => e.id === app);
      if (!entry?.tools.length) throw new Refused("invalid_target", "app is unavailable");
      if ("reads" in target) {
        const names = resolvedReadNames(entry.tools, target.reads);
        if (!currentMcpProduct(entry) || !names.length) throw new Refused("invalid_target", "read is unavailable");
        const permit = await mcpListRequest(entry, names);
        if (permit.destination !== target.destination) throw new Refused("invalid_target", "destination differs");
        return { app, reach: await narrowExchange(entry, permit, entry.scopes), entry };
      }
      const reach = await bindExchange(entry, { admetos_mcp: JSON.stringify(target.permit) });
      return { app, reach, entry };
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      return { app, reason: err.code };
    }
  }));
  const allowed = decisions.flatMap(({ app, reach, entry }) => reach && entry ? [{ app, reach, entry }] : []);
  const records = (failed: boolean) => decisions.map(({ app, reach, reason }) =>
    reach && !failed
      ? exchangeEntry(verified, app, "success", { scopes: reach.scopes.join(" "), purpose: "list" })
      : exchangeEntry(verified, app, "failure", { reason: reason ?? "issuance_failed", purpose: "list" }));
  let wire: string;
  try {
    // One signing operation per permitted target. Better Auth resolves
    // its current key once for this request. No key or credential is
    // retained across requests, and a fully refused group needs no key.
    const resolved = allowed.length ? await resolveSigningKey(ctx, jwtOptions) : null;
    const entries = await Promise.all(allowed.map(async ({ app, reach }) => ({
      app, scope: reach.scopes.join(" "),
      access_token: await appToken(ctx, jwtOptions, issue, app, reach, resolved ?? undefined),
    })));
    if (selection) {
      const envelope = {
        accessVersion: MCP_ACCESS_VERSION, request: await mcpDigest(selection),
        org: { id: subject.org.id, slug: subject.org.slug },
        entries: entries.map(({ scope, access_token }, i) => ({ product: allowed[i]!.entry, scope, access_token })),
      };
      const listed = request && declaredMcpBudgetReads(request.reads, allowed.map(item => item.entry));
      if (selection.v === 2) {
        if (!plan || !request || !listed) throw Error("Unconfirmed ticket plan");
        wire = encodeMcpTicketResolution({ ...envelope, v: 2,
          plan: { mode: plan.mode, fits: plan.fits && listed.length === request.reads.length } });
      } else {
        wire = encodeMcpReadResolution({ ...envelope, v: 1,
          ...(listed && observed && { budget: projectMcpReadBudget(observed, listed) }) });
      }
    } else {
      wire = base64url.encode(JSON.stringify(McpDiscoveryEnvelope.parse({ v: 1, entries })));
    }
    if (Date.now() >= exp * 1000) throw grantError("invalid_grant", "the subject token has expired");
  } catch (err) {
    await audit.recordBatch(records(true));
    throw err;
  }
  await audit.recordBatch(records(false));
  // Audit storage can stall. Do not deliver expired grants after a wait.
  if (Date.now() >= exp * 1000) throw grantError("invalid_grant", "the subject token has expired");
  // RFC 8693 section 2.2.1 requires N_A for a non-access-token response.
  // The provider's current type models only Bearer and DPoP. This value
  // never enters the ordinary token path. Only the gateway consumes it.
  return {
    access_token: wire, token_type: "N_A",
    issued_token_type: selection ? MCP_READ_RESOLUTION_TYPE : MCP_DISCOVERY_TYPE, expires_in: exp - iat, expires_at: exp,
    scope: "", refresh_token: undefined, id_token: undefined,
  } as unknown as Awaited<ReturnType<OAuthExtensionGrantHandler>>;
}

/**
 * The gateway's read of the shared graph for a subject that still resolves
 * and holds `events:read`. The token speaks for the gateway, never the
 * subject. The Events verifier requires the exact request binding. No
 * unbound events grant can be requested through this exchange.
 */
async function graphToken(
  ctx: Parameters<OAuthExtensionGrantHandler>[0]["ctx"],
  jwtOptions: JwtOptions,
  present: Presented,
  issuer: string,
  subjectToken: string,
  permit: McpGraphPermit,
  asked: string | undefined,
  audit: AuditLog,
): Promise<Awaited<ReturnType<OAuthExtensionGrantHandler>>> {
  let subject: Subject;
  let claims: JWTPayload | undefined;
  let iat: number, exp: number;
  const detail = { purpose: permit.purpose, tool: permit.tool };
  try {
    const proof = await present(subjectToken, "graph");
    claims = proof.claims;
    if (proof.error) throw proof.error;
    const resolved = proof.value;
    subject = resolved.subject;
    const access = resolved.access;
    if (!access.graphTools.includes(permit.tool)) throw new Refused("invalid_scope", "this graph read is disabled");
    if (!subject.scopes.includes(GATEWAY_GRAPH_SCOPE)) throw new Refused("invalid_scope", `the subject does not hold ${GATEWAY_GRAPH_SCOPE}`);
    if (asked !== undefined && asked !== GATEWAY_GRAPH_SCOPE) {
      throw new Refused("invalid_scope", `only ${GATEWAY_GRAPH_SCOPE} is issued for the MCP graph audience`);
    }
    iat = Math.floor(Date.now() / 1000);
    exp = Math.min(subject.exp, access.expiresAt ?? Infinity, iat + MCP_GRAPH_TTL_SECONDS);
    if (exp <= iat) throw new Refused("invalid_grant", "the subject token has expired");
  } catch (err) {
    if (err instanceof Refused) {
      if (claims) await auditExchange(audit, claims, MCP_GRAPH_AUDIENCE, "failure", { ...detail, reason: err.code });
      throw grantError(err.code, err.message);
    }
    throw err;
  }
  // Record the authorization decision before issuing a credential. No
  // record id, hash, parameters, token or cursor goes into the audit row.
  await auditExchange(audit, claims, MCP_GRAPH_AUDIENCE, "success", { ...detail, scopes: GATEWAY_GRAPH_SCOPE });
  const { id, slug, name } = subject.org;
  const payload = {
    iss: issuer,
    aud: MCP_GRAPH_AUDIENCE,
    admetos_mcp: permit,
    sub: MCP_GATEWAY_APP,
    client_id: MCP_GATEWAY_APP,
    app: MCP_GATEWAY_APP,
    org: { id, slug, name, role: APP_ROLE },
    scope: GATEWAY_GRAPH_SCOPE,
    iat,
    exp,
    jti: generateRandomString(32, "a-z", "A-Z", "0-9"),
  };
  const accessToken = await signJWT(ctx, { options: jwtOptions, header: { typ: "at+jwt" }, payload });
  return {
    access_token: accessToken,
    issued_token_type: ACCESS_TOKEN_TYPE,
    token_type: "Bearer",
    expires_in: exp - iat,
    expires_at: exp,
    scope: GATEWAY_GRAPH_SCOPE,
    refresh_token: undefined,
    id_token: undefined,
  } as Awaited<ReturnType<OAuthExtensionGrantHandler>>;
}

function grantError(error: string, description: string): APIError {
  return new APIError("BAD_REQUEST", { error, error_description: description });
}

/**
 * The workspace is the first segment after the gateway's configured mount.
 * A shared-host gateway must never treat another application on the
 * Accounts origin as its own resource (RFC 9728/8707).
 */
export function gatewayResource(resource: string, mcpOrigin: string): { slug?: string } | undefined {
  let url: URL;
  try {
    url = new URL(resource);
  } catch {
    return undefined;
  }
  const mount = mcpMount(mcpOrigin);
  if (url.origin !== mount.origin || url.username || url.password || url.hash) return undefined;
  if (!url.pathname.startsWith(mount.path + "/")) return undefined;
  const path = url.pathname.slice(mount.path.length + 1);
  // Retain origin-only addresses on a dedicated gateway host.
  if (!mount.path && !path) return {};
  const target = /^([^/]+)(?:\/all)?\/?$/.exec(path);
  if (!target || !Slug.safeParse(target[1]).success) return undefined;
  return { slug: target[1]! };
}

/** A client an MCP client registered for itself: no app behind it, linked to the gateway's audience. */
export async function isMcpClient(db: Db, clientId: string): Promise<boolean> {
  const client = await db.findOne<{ metadata?: unknown; disabled?: boolean | null }>({ model: "oauthClient", where: [{ field: "clientId", value: clientId }] });
  if (!client || client.disabled || clientAppMetadata(client.metadata)) return false;
  return Boolean(
    await db.findOne({
      model: "oauthClientResource",
      where: [
        { field: "clientId", value: clientId },
        { field: "resourceId", value: MCP_AUDIENCE },
      ],
    }),
  );
}

/** Better Auth serializes SQLite dates using Date.toISOString(). Only an
 * exact UTC instant is acceptable when capping a specialist grant. */
function dockExpiry(value?: string | null) {
  if (typeof value !== "string") return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? Math.floor(ms / 1000) : 0;
}

const MAX_REDIRECTS = 10;
const UNNAMED_CLIENT = "MCP client";

/** A name folded for comparison: compatibility forms, case, and everything but letters and digits dropped. */
function folded(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * What the consent page calls a client that named itself: its own name, unless that name claims to be an app on
 * Admetos (or Admetos itself), which a self-registered client never is. Then it is "MCP client", and the page's
 * "Returns to <host>" says who it is.
 */
export function selfChosenName(name: string | null | undefined, reserved: readonly string[]): string {
  const own = folded(name ?? "");
  if (!own) return UNNAMED_CLIENT;
  const claims = reserved.map(folded).some((r) => r && (r.length >= 4 ? own.includes(r) : own === r));
  return claims ? UNNAMED_CLIENT : (name ?? "").trim();
}

/**
 * An RFC 7591 registration body reduced to what an MCP client may choose: its
 * name, redirect URIs and a requirement for sender proofs. Everything else is fixed: a public client, the code
 * and refresh grants, PKCE. Scopes and the one resource (`MCP_AUDIENCE`) come
 * from the provider's registration defaults, whatever the body says.
 */
export function registrationBody(raw: unknown): Record<string, unknown> | string {
  if (!raw || typeof raw !== "object") return "send a JSON object";
  const body = raw as Record<string, unknown>;
  if ("dpop_bound_access_tokens" in body && typeof body.dpop_bound_access_tokens !== "boolean") {
    return "dpop_bound_access_tokens must be a boolean";
  }
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > MAX_REDIRECTS || !uris.every((u) => typeof u === "string" && u.length <= 2048)) {
    return "redirect_uris must list 1 to 10 URIs";
  }
  const name = typeof body.client_name === "string" ? body.client_name.trim().slice(0, 100) : "";
  // Loopback and custom-scheme redirects are a native client's; https-only is a web client's (still public).
  const native = (uris as string[]).some((u) => !u.startsWith("https://"));
  return {
    client_name: name || UNNAMED_CLIENT,
    ...(body.dpop_bound_access_tokens === true ? { dpop_bound_access_tokens: true } : {}),
    redirect_uris: uris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    application_type: native ? "native" : "web",
  };
}

/** The gateway exchanged (or was refused) a token for one app: an audit row in the subject's workspace. */
async function auditExchange(
  audit: AuditLog,
  claims: JWTPayload,
  appId: string,
  outcome: "success" | "failure",
  detail: Record<string, string>,
): Promise<void> {
  await audit.record(exchangeEntry(claims, appId, outcome, detail));
}

function exchangeEntry(
  claims: JWTPayload, appId: string, outcome: "success" | "failure", detail: Record<string, string>,
): AuditInput {
  const org = OrgClaim.safeParse(claims.org);
  const agent = isAgentToken(claims as { sub?: unknown; org?: { role?: unknown } });
  const sub = typeof claims.sub === "string" ? claims.sub : "unknown";
  return {
    action: outcome === "success" ? "token.exchanged" : "token.exchange_refused",
    actorType: agent ? "agent" : "user",
    actorId: agent ? (agentIdFromSubject(sub) ?? sub) : sub,
    organizationId: org.success ? org.data.id : null,
    userId: agent ? null : sub,
    target: appId,
    outcome,
    detail: { via: MCP_GATEWAY_APP, ...detail },
  };
}
