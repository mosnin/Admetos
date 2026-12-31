import { APIError } from "better-auth/api";
import { generateRandomString } from "better-auth/crypto";
import { signJWT, type JwtOptions } from "better-auth/plugins";
import type { OAuthExtensionGrantHandler } from "@better-auth/oauth-provider";
import { jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import {
  ACCESS_TOKEN_TYPE,
  AGENT_AUTHORITY_APP,
  AGENT_LAYER_APP,
  AGENTS_GATEWAY_SCOPE,
  APP_ROLE,
  EVENTS_AUDIENCE,
  AGENT_ROLE,
  AgentTokenClaims,
  EXCHANGED_TOKEN_TTL_SECONDS,
  InstallationLifetime,
  argumentsHash,
  MCP_ACCESS_KEY_CLIENT,
  MCP_AUDIENCE,
  MCP_GATEWAY_APP,
  MemberRole,
  OrgClaim,
  Slug,
  agentIdFromSubject,
  isAgentToken,
  parseScopes,
  type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { AGENT_AUTHORITY_SCOPE, AGENT_STATUS, agentScopesInOrg, type AgentPrincipal } from "./agents.js";
import { appAudience, clientAppMetadata } from "./apps.js";
import { activeInstallation, findApp, installedProducts, installedTools, list, type Installation } from "./installations.js";
import { findOrgClaim, type Db } from "./org.js";
import type { AuditLog } from "./audit.js";
import type { AccessKeyCheck } from "./access-keys.js";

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

/** Stable only through renewal of the same live authority. Stays in Accounts. */
export type GatewayAuthority =
  | { kind: "consent" | "access-key" | "dock"; id: string }
  | { kind: "agent"; id: string; installation: { id: string; generation: number } };

export type Subject = { authority: GatewayAuthority } & (
  | { kind: "person"; userId: string; org: OrgClaim; scopes: string[]; clientId: string; exp: number }
  | { kind: "agent"; agentId: string; name: string; org: OrgClaim; scopes: string[]; clientId: string; app: string; exp: number }
);

export class Refused extends Error {
  constructor(
    readonly code: string,
    description: string,
  ) {
    super(description);
  }
}

/** Signature, issuer, `typ`, expiry, and the gateway's audience. Anything else is not a gateway token. */
export async function verifyGatewayToken(token: string, jwks: JWTVerifyGetKey, issuer: string): Promise<JWTPayload> {
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer, audience: MCP_AUDIENCE, typ: "at+jwt", algorithms: ["ES256"] });
    return payload;
  } catch {
    throw new Refused("invalid_grant", "the subject token is not a valid gateway token");
  }
}

/**
 * Who the token speaks for, checked against today's state: a person still a
 * member with a verified address, through an MCP client still enabled and
 * still consented to for that org, or an agent still bound to the org, not
 * revoked, with Govern still installed there with `agents:act`.
 */
export async function resolveSubject(db: Db, payload: JWTPayload, accessKeys?: AccessKeyCheck, membershipVersionOf?: MembershipVersionOf): Promise<Subject> {
  const claimed = OrgClaim.safeParse(payload.org);
  if (!claimed.success) throw new Refused("invalid_grant", "the subject token names no organization");
  const scopes = parseScopes(typeof payload.scope === "string" ? payload.scope : "");
  const exp = typeof payload.exp === "number" ? payload.exp : 0;
  const clientId = typeof payload.client_id === "string" ? payload.client_id : "";
  if (!clientId) throw new Refused("invalid_grant", "the subject token names no client");

  if (isAgentToken(payload as { sub?: unknown; org?: { role?: unknown } })) {
    const agent = AgentTokenClaims.safeParse(payload);
    if (!agent.success) throw new Refused("invalid_grant", "malformed agent token");
    const org = agent.data.org;
    const principal = await db.findOne<AgentPrincipal>({ model: "agentPrincipal", where: [{ field: "agentId", value: agent.data.agent.id }] });
    if (!principal || principal.organizationId !== org.id || principal.status !== AGENT_STATUS.active) {
      throw new Refused("invalid_grant", "the agent is not active in that organization");
    }
    const authority = await activeInstallation(db, org.id, AGENT_AUTHORITY_APP);
    if (!authority || !(authority.scopes as string[]).includes(AGENT_AUTHORITY_SCOPE)) {
      throw new Refused("invalid_grant", `${AGENT_AUTHORITY_APP} is no longer installed with ${AGENT_AUTHORITY_SCOPE} in that organization`);
    }
    const current = await db.findOne<{ id: string; slug: string; name: string }>({ model: "organization", where: [{ field: "id", value: org.id }] });
    if (!current || current.slug !== org.slug) throw new Refused("invalid_grant", "unknown organization");
    return {
      kind: "agent",
      authority: { kind: "agent", id: principal.id, installation: InstallationLifetime.parse({ id: authority.id, generation: authority.generation }) },
      agentId: principal.agentId,
      name: principal.name,
      org: OrgClaim.parse({ id: current.id, slug: current.slug, name: current.name, role: AGENT_ROLE }),
      scopes,
      clientId,
      app: agent.data.app,
      exp,
    };
  }

  // A person, positively: a machine token (role `app`) never reaches the gateway.
  if (!MemberRole.safeParse(claimed.data.role).success || typeof payload.sub !== "string") {
    throw new Refused("invalid_grant", "the subject token is neither a person's nor an agent's");
  }
  const user = await db.findOne<{ id: string; emailVerified?: boolean | number | null }>({ model: "user", where: [{ field: "id", value: payload.sub }] });
  if (!user || !user.emailVerified) throw new Refused("invalid_grant", "unknown user or unverified email address");
  const member = await findOrgClaim(db, claimed.data.id, user.id);
  if (!member) throw new Refused("invalid_grant", "not a member of the organization");
  // Gateway policy was evaluated with the signed membership. Do not combine
  // its role or teams with the current downstream grant after a change.
  const org = await stampVersion(member, user.id, membershipVersionOf);
  const teams = (claim: OrgClaim) => JSON.stringify([...new Set(claim.teams)].sort());
  if (org.slug !== claimed.data.slug || org.role !== claimed.data.role || (membershipVersionOf &&
      (org.membershipVersion !== claimed.data.membershipVersion || teams(org) !== teams(claimed.data)))) {
    throw new Refused("invalid_grant", "membership changed, obtain a current gateway token");
  }
  // A key the person minted for a client that cannot sign in (ADR 0059): the key must still be usable now.
  if (clientId === MCP_ACCESS_KEY_CLIENT) {
    const keyId = typeof payload.key === "string" ? payload.key : "";
    const why = accessKeys && keyId ? await accessKeys(keyId, user.id, org.id) : "access keys are not accepted here";
    if (why) throw new Refused("invalid_grant", why);
    return { kind: "person", userId: user.id, org, scopes, clientId, exp, authority: { kind: "access-key", id: keyId } };
  }
  // The agent layer, reading as the person who summoned a specialist (ADR 0027, A4): its dock session must still be live.
  if (await isAgentLayerClient(db, clientId)) {
    if (scopes.length !== 1 || scopes[0] !== AGENTS_GATEWAY_SCOPE) throw new Refused("invalid_grant", `the agent layer carries ${AGENTS_GATEWAY_SCOPE} alone`);
    const sid = typeof payload.sid === "string" ? payload.sid : undefined;
    if (!sid || !(await liveDockSession(db, clientId, user.id, org.id, sid))) throw new Refused("invalid_grant", "the dock session has ended");
    return { kind: "person", userId: user.id, org, scopes, clientId, exp, authority: { kind: "dock", id: sid } };
  }
  // The MCP client the person signed in through: still registered and enabled,
  // and still holding their consent for this org (consent is per user, client and org).
  if (!(await isMcpClient(db, clientId))) throw new Refused("invalid_grant", "the client is unknown or disabled");
  const consent = await db.findOne<{ id: string; scopes: unknown }>({
    model: "oauthConsent",
    where: [
      { field: "userId", value: user.id },
      { field: "clientId", value: clientId },
      { field: "referenceId", value: org.id },
    ],
  });
  if (!consent?.id) throw new Refused("invalid_grant", "consent for the client was revoked");
  // A narrower consent invalidates the earlier token. The gateway must
  // never evaluate policy with a wider scope set than the live grant.
  const granted = new Set(list(consent.scopes));
  if (scopes.some(scope => !granted.has(scope))) throw new Refused("invalid_grant", "consent changed, obtain a current gateway token");
  return { kind: "person", userId: user.id, org, scopes, clientId, exp, authority: { kind: "consent", id: consent.id } };
}

/**
 * What the subject may carry at one app: its own scopes ∩ what the app's
 * installation in the org granted, and for an agent ∩ the app's agent scopes
 * (the ADR 0011 rule, applied again per app).
 */
export async function downstreamScopes(
  db: Db,
  subject: Subject,
  appId: string,
): Promise<{ name: string; mcpUrl?: string; mcpTools?: ToolPolicyDeclaration[]; scopes: string[]; catalogBinding?: string; installationBinding?: string }> {
  const app = await findApp(db, appId);
  if (!app) throw new Refused("invalid_target", "unknown app");
  const installed = await activeInstallation(db, subject.org.id, appId);
  if (!installed) throw new Refused("invalid_target", "that app is not installed in the organization");
  return grantedScopes(subject, app, installed);
}

async function grantedScopes(subject: Subject, app: NonNullable<Awaited<ReturnType<typeof findApp>>>, installed: Installation) {
  let ceiling: string[] = installed.scopes;
  if (subject.kind === "agent") {
    if (!app.agentScopes?.length) throw new Refused("invalid_target", "that app accepts no agent tokens");
    ceiling = ceiling.filter((s) => (app.agentScopes as string[]).includes(s));
  }
  // The declarations the org pinned at install, never looser than the app's current ones (ADR 0026).
  const { effective } = await installedTools(installed, app.mcpTools ?? []);
  const scopes = subject.scopes.filter((s) => ceiling.includes(s));
  // An equality precondition for the gateway, issued by Accounts. No
  // installation identifier need leave Accounts. Scope and declaration
  // order are immaterial. No bearer, clock or nonce belongs in the binding.
  const installationBinding = app.mcpUrl && scopes.length ? await argumentsHash({
    version: "admetos.mcp.installation-binding.v1",
    org: subject.org.id, app: installed.appId, endpoint: app.mcpUrl,
    installation: InstallationLifetime.parse({ id: installed.id, generation: installed.generation }),
    tools: [...effective].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  }) : undefined;
  const catalogBinding = installationBinding ? await argumentsHash({
    version: "admetos.mcp.catalog-binding.v1", installationBinding, authority: subject.authority,
    role: subject.org.role, membershipVersion: subject.org.membershipVersion,
    teams: [...new Set(subject.org.teams)].sort(), client: subject.clientId, kind: subject.kind,
    principal: subject.kind === "person" ? subject.userId : subject.agentId,
    scopes: [...new Set(scopes)].sort(),
  }) : undefined;
  return {
    name: app.name,
    ...(app.mcpUrl ? { mcpUrl: app.mcpUrl } : {}),
    mcpTools: effective,
    scopes, catalogBinding, installationBinding,
  };
}

export interface CatalogEntry {
  /** The app's manifest id; its tools are named `<id>_<tool>`. */
  id: string;
  name: string;
  /** The app's MCP endpoint, from its manifest. */
  mcp: string;
  /** Opaque equality precondition for exchange. Never an access credential. */
  catalogBinding: string;
  /** The lifetime, endpoint and tool pin, independent of who may take a call back. */
  installationBinding: string;
  /** The scopes an exchanged token would carry there now. */
  scopes: string[];
  /**
   * What each tool does, as the org pinned it at install (ADR 0025, 0026):
   * never looser than the app declares now. A tool not listed (one the app
   * added since, until an org admin approves it) is undeclared.
   */
  tools: ToolPolicyDeclaration[];
}

/** The org's installed apps that declare an MCP endpoint and that this subject could reach with at least one scope. */
export async function mcpCatalog(db: Db, subject: Subject, only?: string): Promise<CatalogEntry[]> {
  const out: CatalogEntry[] = [];
  async function include(id: string, lookup: ReturnType<typeof downstreamScopes>) {
    const reach = await lookup.catch((err) => {
      if (err instanceof Refused) return undefined;
      throw err;
    });
    if (reach?.mcpUrl && reach.scopes.length && reach.catalogBinding && reach.installationBinding) {
      out.push({ id, name: reach.name, mcp: reach.mcpUrl, scopes: reach.scopes, tools: reach.mcpTools ?? [],
        catalogBinding: reach.catalogBinding, installationBinding: reach.installationBinding });
    }
  }
  if (only !== undefined) {
    await include(only, downstreamScopes(db, subject, only));
  } else {
    for await (const { installation, app } of installedProducts(db, subject.org.id)) {
      await include(installation.appId, grantedScopes(subject, app, installation));
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const APP_AUDIENCE_PREFIX = appAudience("");

/**
 * What the gateway may read at the event bus for a subject: the workspace's
 * shared graph (cards and links), and nothing else. Only for a subject that
 * itself holds `events:read`.
 */
export const GATEWAY_GRAPH_SCOPE = "events:read";

/**
 * RFC 8693 token exchange, for the gateway's first-party client only:
 *
 *   grant_type=urn:ietf:params:oauth:grant-type:token-exchange
 *   subject_token=<gateway token>&subject_token_type=urn:ietf:params:oauth:token-type:access_token
 *   resource=urn:admetos:app:<id>[&scope=…][&requested_token_type=…access_token]
 *
 * or `resource=urn:admetos:events` for a graph token: the gateway reading the
 * bus as itself (`app` and `sub` `mcp`, `org.role` `app`, like the console's
 * bus token), with `events:read` alone, for a subject that holds it.
 *
 * The client is authenticated first. The subject must be a gateway token
 * (`MCP_AUDIENCE`) that still resolves (`resolveSubject`); the resource one app
 * installed in its org. An agent gets an ADR 0011 agent token for the app, a
 * person a person access token. `exp` is the subject's or 5 minutes, whichever
 * is first; no `sid`, refresh token or ID token.
 */
/**
 * Reads a membership's footing as it stands now: its version (`currentMembershipVersion`) and,
 * read after it, the person's teams (ADR 0042), so an exchanged person token carries them as every
 * other person token does.
 */
export type MembershipVersionOf = (orgId: string, userId: string) => Promise<{ membershipVersion?: number; teams?: string[] }>;

export function tokenExchangeGrant(
  jwtOptions: JwtOptions,
  jwks: () => Promise<JWTVerifyGetKey>,
  audit?: AuditLog,
  membershipVersionOf?: MembershipVersionOf,
  accessKeys?: AccessKeyCheck,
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
    if ("requested_token_type" in body && str("requested_token_type") !== ACCESS_TOKEN_TYPE) {
      throw grantError("invalid_request", "only access tokens are issued");
    }
    const resource = body.resource;
    const graph = resource === EVENTS_AUDIENCE;
    if (typeof resource !== "string" || (!graph && !resource.startsWith(APP_AUDIENCE_PREFIX))) {
      throw grantError("invalid_target", "name one app audience, or the events audience, as the resource");
    }
    const db = ctx.context.adapter;
    const issuer = jwtOptions.jwt?.issuer ?? "";
    if (graph) return graphToken(ctx, jwtOptions, await jwks(), issuer, subjectToken, "scope" in body ? str("scope") : undefined, accessKeys, membershipVersionOf);
    const appId = resource.slice(APP_AUDIENCE_PREFIX.length);

    let subject: Subject;
    let reach: Awaited<ReturnType<typeof downstreamScopes>>;
    let claims: JWTPayload | undefined;
    try {
      claims = await verifyGatewayToken(subjectToken, await jwks(), issuer);
      subject = await resolveSubject(db, claims, accessKeys, membershipVersionOf);
      reach = await downstreamScopes(db, subject, appId);
      if ("admetos_catalog_binding" in body && (!reach.catalogBinding || body.admetos_catalog_binding !== reach.catalogBinding)) {
        throw new Refused("invalid_target", "the catalog entry has changed");
      }
    } catch (err) {
      if (err instanceof Refused) {
        // A token this issuer signed but that no longer resolves (a removed member, a revoked agent) is audited in its workspace.
        if (claims) await auditExchange(audit, claims, appId, "failure", { reason: err.code });
        throw grantError(err.code, err.message);
      }
      throw err;
    }
    const asked = "scope" in body ? parseScopes(str("scope")) : reach.scopes;
    const scopes = reach.scopes.filter((s) => (asked as string[]).includes(s));
    if (!scopes.length) throw grantError("invalid_scope", "nothing the subject holds is granted at that app");
    await auditExchange(audit, claims, appId, "success", { scopes: scopes.join(" ") });

    const iat = Math.floor(Date.now() / 1000);
    const exp = Math.min(subject.exp, iat + EXCHANGED_TOKEN_TTL_SECONDS);
    if (exp <= iat) throw grantError("invalid_grant", "the subject token has expired");
    const common = { iss: issuer, aud: resource, iat, exp, jti: generateRandomString(32, "a-z", "A-Z", "0-9"), scope: scopes.join(" ") };
    // An agent's is shaped exactly as ADR 0011 mints it, so apps verify it as they already do.
    const payload =
      subject.kind === "agent"
        ? { ...common, sub: `agent:${subject.agentId}`, client_id: subject.clientId, app: subject.app, org: subject.org, agent: { id: subject.agentId, name: subject.name } }
        : { ...common, sub: subject.userId, client_id: subject.clientId, org: subject.org };
    const accessToken = await signJWT(ctx, { options: jwtOptions, header: { typ: "at+jwt" }, payload });
    return {
      access_token: accessToken,
      issued_token_type: ACCESS_TOKEN_TYPE,
      token_type: "Bearer",
      expires_in: exp - iat,
      expires_at: exp,
      scope: scopes.join(" "),
      ...("admetos_catalog_binding" in body ? { admetos_catalog_binding: reach.catalogBinding } : {}),
      refresh_token: undefined,
      id_token: undefined,
    } as Awaited<ReturnType<OAuthExtensionGrantHandler>>;
  };
}

/**
 * The gateway's read of the shared graph for a subject that still resolves
 * and holds `events:read`. The token speaks for the gateway, never the
 * subject: the bus serves reads per org and scope, and this one can do
 * nothing but read.
 */
async function graphToken(
  ctx: Parameters<OAuthExtensionGrantHandler>[0]["ctx"],
  jwtOptions: JwtOptions,
  jwks: JWTVerifyGetKey,
  issuer: string,
  subjectToken: string,
  asked: string | undefined,
  accessKeys?: AccessKeyCheck,
  membershipVersionOf?: MembershipVersionOf,
): Promise<Awaited<ReturnType<OAuthExtensionGrantHandler>>> {
  let subject: Subject;
  try {
    subject = await resolveSubject(ctx.context.adapter, await verifyGatewayToken(subjectToken, jwks, issuer), accessKeys, membershipVersionOf);
  } catch (err) {
    if (err instanceof Refused) throw grantError(err.code, err.message);
    throw err;
  }
  // A gateway credential can outlive the last installation granting an
  // agent this read. Graph has no per-product exchange to check it later.
  if (!subject.scopes.includes(GATEWAY_GRAPH_SCOPE) ||
      (subject.kind === "agent" && !(await agentScopesInOrg(ctx.context.adapter, subject.org.id, GATEWAY_GRAPH_SCOPE)).length)) {
    throw grantError("invalid_scope", `the subject does not hold ${GATEWAY_GRAPH_SCOPE}`);
  }
  if (asked !== undefined && !(parseScopes(asked) as string[]).includes(GATEWAY_GRAPH_SCOPE)) {
    throw grantError("invalid_scope", `only ${GATEWAY_GRAPH_SCOPE} is issued for the events audience`);
  }
  const iat = Math.floor(Date.now() / 1000);
  const exp = Math.min(subject.exp, iat + EXCHANGED_TOKEN_TTL_SECONDS);
  if (exp <= iat) throw grantError("invalid_grant", "the subject token has expired");
  const { id, slug, name } = subject.org;
  const payload = {
    iss: issuer,
    aud: EVENTS_AUDIENCE,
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
 * A `resource` on the gateway's origin (an MCP client sends the address it
 * connects to, RFC 9728/8707) stands for `MCP_AUDIENCE`; the path's first
 * segment, when it is a slug, names the org.
 */
export function gatewayResource(resource: string, mcpOrigin: string): { slug?: string } | undefined {
  let url: URL;
  try {
    url = new URL(resource);
  } catch {
    return undefined;
  }
  if (url.origin !== new URL(mcpOrigin).origin) return undefined;
  const first = url.pathname.split("/")[1] ?? "";
  return Slug.safeParse(first).success ? { slug: first } : {};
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

/** The agent layer's first-party client, enabled (ADR 0027). */
async function isAgentLayerClient(db: Db, clientId: string): Promise<boolean> {
  const client = await db.findOne<{ metadata?: unknown; disabled?: boolean | null }>({ model: "oauthClient", where: [{ field: "clientId", value: clientId }] });
  const app = client && !client.disabled ? clientAppMetadata(client.metadata) : undefined;
  return Boolean(app && app.appId === AGENT_LAYER_APP && app.firstParty);
}

/**
 * A dock session the gateway token can stand on: the Accounts session the
 * token names (`sid`) still exists, and the agent layer's refresh token for
 * this person in this org, of that session, is not revoked and is bound to the
 * gateway's audience (bus.ts agentsGatewayRefresh). Signing out, revoking the
 * dock session, removal from the org, erasure and a retired signing key each
 * end the session or revoke the refresh token, so a gateway token already
 * issued stops at its next exchange, not when it expires.
 */
async function liveDockSession(db: Db, clientId: string, userId: string, orgId: string, sid: string | undefined): Promise<boolean> {
  if (!sid) return false;
  const session = await db.findOne<{ userId: string; expiresAt: Date | string }>({ model: "session", where: [{ field: "id", value: sid }] });
  const now = Date.now();
  if (!session || session.userId !== userId || new Date(session.expiresAt).getTime() <= now) return false;
  const rows = await db.findMany<{ revoked?: Date | null; resources?: unknown; sessionId?: string | null; expiresAt?: Date | string | null }>({
    model: "oauthRefreshToken",
    where: [
      { field: "clientId", value: clientId },
      { field: "userId", value: userId },
      { field: "referenceId", value: orgId },
      { field: "sessionId", value: sid },
      { field: "revoked", value: null },
    ],
  });
  return rows.some((r) => !r.revoked && (!r.expiresAt || new Date(r.expiresAt).getTime() > now) && list(r.resources).includes(MCP_AUDIENCE));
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
 * name and redirect URIs. Everything else is fixed: a public client, the code
 * and refresh grants, PKCE. Scopes and the one resource (`MCP_AUDIENCE`) come
 * from the provider's registration defaults, whatever the body says.
 */
export function registrationBody(raw: unknown): Record<string, unknown> | string {
  if (!raw || typeof raw !== "object") return "send a JSON object";
  const body = raw as Record<string, unknown>;
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > MAX_REDIRECTS || !uris.every((u) => typeof u === "string" && u.length <= 2048)) {
    return "redirect_uris must list 1 to 10 URIs";
  }
  const name = typeof body.client_name === "string" ? body.client_name.trim().slice(0, 100) : "";
  // Loopback and custom-scheme redirects are a native client's; https-only is a web client's (still public).
  const native = (uris as string[]).some((u) => !u.startsWith("https://"));
  return {
    client_name: name || UNNAMED_CLIENT,
    redirect_uris: uris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    application_type: native ? "native" : "web",
  };
}

/** The gateway exchanged (or was refused) a token for one app: an audit row in the subject's workspace. */
async function auditExchange(
  audit: AuditLog | undefined,
  claims: JWTPayload,
  appId: string,
  outcome: "success" | "failure",
  detail: Record<string, string>,
): Promise<void> {
  if (!audit) return;
  const org = OrgClaim.safeParse(claims.org);
  const agent = isAgentToken(claims as { sub?: unknown; org?: { role?: unknown } });
  const sub = typeof claims.sub === "string" ? claims.sub : "unknown";
  await audit.record({
    action: outcome === "success" ? "token.exchanged" : "token.exchange_refused",
    actorType: agent ? "agent" : "user",
    actorId: agent ? (agentIdFromSubject(sub) ?? sub) : sub,
    organizationId: org.success ? org.data.id : null,
    userId: agent ? null : sub,
    target: appId,
    outcome,
    detail: { via: MCP_GATEWAY_APP, ...detail },
  });
}

/** The person's org claim with the membership's version and teams as they stand now, which is what an app compares with the newest change it applied. */
async function stampVersion(org: OrgClaim, userId: string, membershipVersionOf?: MembershipVersionOf): Promise<OrgClaim> {
  const { teams: _teams, membershipVersion: _version, ...rest } = org;
  const footing = membershipVersionOf ? await membershipVersionOf(org.id, userId) : {};
  return { ...rest, ...(footing.membershipVersion === undefined ? {} : { membershipVersion: footing.membershipVersion }), ...(footing.teams?.length ? { teams: footing.teams } : {}) };
}
