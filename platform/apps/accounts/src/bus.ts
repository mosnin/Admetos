import {
  ACCOUNTS_AUDIENCE,
  AGENT_LAYER_APP,
  AGENT_TOKEN_GRANT,
  AGENTS_AUDIENCE,
  AGENTS_GATEWAY_SCOPE,
  BILLING_AUDIENCE,
  EVENTS_AUDIENCE,
  DRIVE_APP_SCOPE,
  DRIVE_AUDIENCE,
  MCP_AUDIENCE,
  MESSAGING_AUDIENCE,
  MCP_GATEWAY_APP,
  MCP_ORIGIN,
  POLICY_AUDIENCE,
  POLICY_SCOPE,
  SPECIALISTS_AUDIENCE,
  SPECIALISTS_SCOPE,
  TOKEN_EXCHANGE_GRANT,
  MCP_ACCESS_KEY_GRANT,
  MEMBER_ROLE_READERS,
  WEB_APP,
  parseScopes,
} from "@admetos/contracts";
import { appAudience } from "./apps.js";
import { storedTokenHash, type Auth } from "./auth.js";
import { SHARED_AUDIENCES, appForClient, sharedAudienceName, sharedAudienceScopes } from "./clients.js";
import { PLATFORM_METER_SCOPES, PLATFORM_PUBLISHER_SCOPES, activeInstallation, findOrg, isPlatformMeterApp, isPlatformPublisherApp, list } from "./installations.js";
import { gatewayResource, isMcpClient } from "./mcp.js";

/**
 * The token endpoint, in front of the provider, for two audience rules and
 * the machine grant (client credentials, `machineGrant` below).
 *
 * Audiences stay apart. A request without `resource` gets the app's own
 * audience, never every resource its grant was bound to, and the event bus's
 * audience (`EVENTS_AUDIENCE`) is only ever requested alone, so no token
 * verifies at both an app and the bus.
 *
 * The bus audience comes from a refresh token (RFC 8707 `resource` on the
 * `refresh_token` grant), never from a code or a device code: those grants
 * also issue the refresh token, and the provider would store the narrowed bus
 * scopes on it. The provider already refuses a resource the client is not
 * linked to, a resource the refresh token was not bound to, and scopes the bus
 * resource does not allow. Two things it does not do are done in busRefresh:
 *
 * 1. Bind the bus. A refresh token is bound to the resources of its
 *    authorization request, which named only the app. When the client is
 *    linked to the bus and the consented scopes include a bus scope, the bus
 *    audience is added to the token's row before the provider sees it. The
 *    consent was for those scopes, and the bus is where they are used, so an
 *    app that already holds a refresh token needs no new sign-in.
 * 2. Keep the refresh token whole. The provider stores the issued (narrowed)
 *    scopes on the rotated refresh token, so one bus token would cost the app
 *    its own scopes. The new row gets back the scopes of the one it replaced.
 *
 * `org`, `sub`, `sid` and `act` come from the same refresh token and the same
 * claim hooks as the app's token. A revoked refresh token goes to the provider
 * without `resource`, so reuse still ends the family.
 *
 * The billing service's audience (`BILLING_AUDIENCE`) follows the same rules
 * as the bus's, with `BILLING_SCOPES` in place of `EVENTS_SCOPES`: alone, from
 * a refresh token or client credentials, and only for a client linked to it
 * (a manifest that requests a wallet scope, clients.ts). The research
 * audience (ADR 0033) and the connections audience (`CONNECTIONS_AUDIENCE`,
 * ADR 0035, with `CONNECTIONS_SCOPES`) follow them, for a manifest that
 * requests one of their scopes.
 */
export async function tokenGrant(auth: Auth, req: Request, params: URLSearchParams, clientId: string, mcpOrigin = MCP_ORIGIN, personalResource?: string): Promise<Response> {
  if (params.get("grant_type") === "client_credentials") return machineGrant(auth, req, params, clientId);
  // Agent tokens, token exchange and access keys name their audience and are checked whole by their grants (agents.ts, mcp.ts, access-keys.ts).
  const grant = params.get("grant_type");
  if (grant === AGENT_TOKEN_GRANT || grant === TOKEN_EXCHANGE_GRANT || grant === MCP_ACCESS_KEY_GRANT) return auth.handler(req);
  // An MCP client names the gateway address it connects to; that is the gateway's one audience (ADR 0012).
  const resources = params.getAll("resource").map((r) => ((r === personalResource || gatewayResource(r, mcpOrigin)) ? MCP_AUDIENCE : r));
  params.delete("resource");
  for (const r of resources) params.append("resource", r);
  if (resources.includes(DRIVE_AUDIENCE)) {
    const client = await appForClient(auth, clientId);
    if (resources.length !== 1 || !client || appAudience(client.metadata.appId) !== DRIVE_AUDIENCE) {
      return tokenError("invalid_target", "an installed product uses its own credentials for Files");
    }
  }
  if (resources.includes(MCP_AUDIENCE) && (await isAgentLayerClient(auth, clientId))) return agentsGatewayRefresh(auth, req, params, clientId, resources);
  if (resources.includes(AGENTS_AUDIENCE)) return agentsAudience(auth, req, params, clientId, resources);
  const shared = SHARED_AUDIENCES.find((a) => resources.includes(a));
  if (shared) {
    const name = sharedAudienceName(shared);
    if (resources.length !== 1) return tokenError("invalid_target", `request the ${name} audience on its own`);
    if (params.get("grant_type") !== "refresh_token") return tokenError("invalid_target", `the ${name} audience is issued for a refresh token`);
    // A person's token at Accounts is the Admetos app's alone (ADR 0051); the agent layer is linked there only for its machine token.
    if (shared === ACCOUNTS_AUDIENCE && (await appForClient(auth, clientId))?.metadata.appId !== WEB_APP) return tokenError("invalid_target", `this client may not request the ${name} audience`);
    return sharedRefresh(auth, req, params, clientId, shared);
  }
  if (resources.length) return forward(auth, req, params);
  const app = await appForClient(auth, clientId);
  if (app) {
    params.set("resource", appAudience(app.metadata.appId));
    return forward(auth, req, params);
  }
  // A registered MCP client has one audience, so it never needs to name it.
  if (await isMcpClient((await auth.$context).adapter, clientId)) {
    params.set("resource", MCP_AUDIENCE);
    return forward(auth, req, params);
  }
  return auth.handler(req);
}

/**
 * A person's token at the agent layer (ADR 0027, A3): `AGENTS_AUDIENCE`,
 * requested alone, by the agent layer's own first-party web client, from a
 * code exchange or a refresh token. It is an ordinary person access token
 * (one org, `sub` the person, `sid`), narrowed to `AGENTS_SCOPES` and to the
 * audience's own lifetime (`AGENTS_TOKEN_TTL_SECONDS`). The provider already
 * refuses a client the audience is not linked to; the app check here is the
 * same rule said twice, so a hand-made link changes nothing.
 *
 * Never from client credentials (machineGrant refuses any audience but the
 * app's own, the bus's, billing's and the two service audiences), the device
 * grant, the agent grant or a token exchange: a token here always names a
 * person who signed in.
 */
async function agentsAudience(auth: Auth, req: Request, params: URLSearchParams, clientId: string, resources: string[]): Promise<Response> {
  if (resources.length !== 1) return tokenError("invalid_target", "request the agents audience on its own");
  const grant = params.get("grant_type");
  if (grant !== "authorization_code" && grant !== "refresh_token") return tokenError("invalid_target", "the agents audience is issued for a person's sign-in or refresh token");
  const app = await appForClient(auth, clientId);
  if (!app || app.metadata.appId !== AGENT_LAYER_APP || !app.metadata.firstParty) return tokenError("invalid_target", "only the agent layer asks for the agents audience");
  const db = (await auth.$context).adapter;
  // The provider stores the narrowed scopes (`AGENTS_SCOPES`) on the refresh token it issues. The dock
  // session also keeps `AGENTS_GATEWAY_SCOPE` when the person granted it, for A4 (agentsGatewayRefresh).
  let keep: string[] = [];
  if (grant === "authorization_code") {
    const code = params.get("code");
    const verification = code ? await (await auth.$context).internalAdapter.findVerificationValue(await storedTokenHash(code)) : null;
    if (codeScopes(verification?.value).includes(AGENTS_GATEWAY_SCOPE)) keep = [AGENTS_GATEWAY_SCOPE];
  } else {
    const presented = params.get("refresh_token");
    const row = presented ? await db.findOne<RefreshRow>({ model: "oauthRefreshToken", where: [{ field: "token", value: await storedTokenHash(presented) }] }) : null;
    if (row && row.clientId === clientId && !row.revoked) keep = list(row.scopes);
  }
  const res = await forward(auth, req, params);
  if (res.status !== 200 || !keep.length) return res;
  const body = (await res.clone().json()) as { refresh_token?: unknown };
  if (typeof body.refresh_token === "string") {
    const where = [{ field: "token", value: await storedTokenHash(body.refresh_token) }];
    const issued = await db.findOne<RefreshRow>({ model: "oauthRefreshToken", where });
    const scopes = [...new Set([...list(issued?.scopes), ...keep])];
    if (issued && scopes.length !== list(issued.scopes).length) await db.update({ model: "oauthRefreshToken", where, update: { scopes } });
  }
  return res;
}

/** The scopes an authorization code was granted for, from the provider's stored request. */
function codeScopes(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as { query?: { scope?: unknown } };
    return typeof parsed.query?.scope === "string" ? parsed.query.scope.split(" ").filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** The agent layer's first-party client: the dock's (ADR 0027). */
async function isAgentLayerClient(auth: Auth, clientId: string): Promise<boolean> {
  const app = await appForClient(auth, clientId);
  return Boolean(app && app.metadata.appId === AGENT_LAYER_APP && app.metadata.firstParty);
}

/**
 * The gateway's audience for the agent layer (ADR 0027, A4): a specialist a
 * person summoned reads a product as that person. The agent layer's own client
 * refreshes that person's dock session for `MCP_AUDIENCE`, requested alone,
 * from the refresh grant only, with `AGENTS_GATEWAY_SCOPE` and nothing wider.
 * Everything else is refused: a code, client credentials, another audience
 * beside it, another scope, or a dock session that never consented to the
 * scope. Other clients never reach here; the provider refuses the audience to
 * any client not linked to it, and only MCP clients and the agent layer are.
 *
 * The token comes from the dock session's own refresh token, so `sub`, `org`
 * and `sid` are that session's, by the same claim hooks as every person token.
 * Whatever ends the dock session ends this too: its revocation, the person
 * leaving the org (`revokeOrgAccess`), erasure, and a retired signing key all
 * revoke the refresh token, and the gateway re-checks a live one at every
 * exchange (mcp.ts `resolveSubject`). As for the bus, the rotated refresh
 * token gets back the scopes the narrowed one replaced.
 */
async function agentsGatewayRefresh(auth: Auth, req: Request, params: URLSearchParams, clientId: string, resources: string[]): Promise<Response> {
  if (resources.length !== 1) return tokenError("invalid_target", "request the gateway audience on its own");
  if (params.get("grant_type") !== "refresh_token") return tokenError("invalid_target", "the agent layer gets the gateway audience from a dock session's refresh token");
  const asked = params.has("scope") ? (params.get("scope") ?? "").split(" ").filter(Boolean) : [AGENTS_GATEWAY_SCOPE];
  if (asked.length !== 1 || asked[0] !== AGENTS_GATEWAY_SCOPE) return tokenError("invalid_scope", `the agent layer carries ${AGENTS_GATEWAY_SCOPE} alone at the gateway`);

  const db = (await auth.$context).adapter;
  const presented = params.get("refresh_token");
  const row = presented
    ? await db.findOne<RefreshRow>({ model: "oauthRefreshToken", where: [{ field: "token", value: await storedTokenHash(presented) }] })
    : null;
  if (!row || row.clientId !== clientId || row.revoked) {
    // Let the provider answer: unknown, foreign, or replayed (which revokes the family).
    params.delete("resource");
    params.delete("scope");
    return forward(auth, req, params);
  }
  const consented = list(row.scopes);
  if (!consented.includes(AGENTS_GATEWAY_SCOPE)) return tokenError("invalid_scope", `this dock session was not granted ${AGENTS_GATEWAY_SCOPE}`);
  params.set("scope", AGENTS_GATEWAY_SCOPE);

  const bound = list(row.resources);
  if (!bound.includes(MCP_AUDIENCE)) {
    await db.update({ model: "oauthRefreshToken", where: [{ field: "id", value: row.id }], update: { resources: [...bound, MCP_AUDIENCE] } });
  }
  const res = await forward(auth, req, params);
  if (res.status !== 200) return res;
  const body = (await res.clone().json()) as { refresh_token?: unknown };
  if (typeof body.refresh_token === "string") {
    await db.update({
      model: "oauthRefreshToken",
      where: [{ field: "token", value: await storedTokenHash(body.refresh_token) }],
      update: { scopes: consented },
    });
  }
  return res;
}

async function sharedRefresh(auth: Auth, req: Request, params: URLSearchParams, clientId: string, audience: string): Promise<Response> {
  const db = (await auth.$context).adapter;
  const name = sharedAudienceName(audience);
  const link = await db.findOne({
    model: "oauthClientResource",
    where: [
      { field: "clientId", value: clientId },
      { field: "resourceId", value: audience },
    ],
  });
  if (!link) return tokenError("invalid_target", `this client may not request the ${name} audience`);

  const presented = params.get("refresh_token");
  const row = presented
    ? await db.findOne<RefreshRow>({ model: "oauthRefreshToken", where: [{ field: "token", value: await storedTokenHash(presented) }] })
    : null;
  if (!row || row.clientId !== clientId || row.revoked) {
    // Let the provider answer: unknown, foreign, or replayed (which revokes the family).
    params.delete("resource");
    params.delete("scope");
    return forward(auth, req, params);
  }

  const consented = list(row.scopes);
  const asked = params.has("scope") ? parseScopes(params.get("scope")) : consented;
  const scopes = sharedAudienceScopes(audience).filter((s) => consented.includes(s) && asked.includes(s));
  if (!scopes.length) return tokenError("invalid_scope", `no consented scope applies to the ${name} audience`);
  params.set("scope", scopes.join(" "));

  const bound = list(row.resources);
  if (!bound.includes(audience)) {
    await db.update({ model: "oauthRefreshToken", where: [{ field: "id", value: row.id }], update: { resources: [...bound, audience] } });
  }

  const res = await forward(auth, req, params);
  if (res.status !== 200) return res;
  const body = (await res.clone().json()) as { refresh_token?: unknown };
  if (typeof body.refresh_token === "string") {
    await db.update({
      model: "oauthRefreshToken",
      where: [{ field: "token", value: await storedTokenHash(body.refresh_token) }],
      update: { scopes: consented },
    });
  }
  return res;
}

/**
 * Client credentials: a machine token for an app's backend (crons, queue
 * consumers, webhook handlers), in one org that installed the app.
 *
 * The provider authenticates the client (confidential only), checks the
 * resource link and the client's client-credentials ceiling, and signs the
 * token: `sub` is the client id (RFC 9068 2.2), no refresh token, no ID token,
 * MACHINE_TOKEN_TTL_SECONDS. The `org` and `app` claims come from the claim
 * hook (installations.ts `machineOrgClaim`), which refuses unless the org
 * named by `org` (id or slug) has an active installation of the app and every
 * scope is one it granted. That check runs after client authentication, so an
 * unauthenticated caller learns nothing about installations.
 *
 * Here: the resource is the app's own audience (the default), the bus's or
 * billing's, alone; and when the installation is found, the scopes are
 * narrowed to requested ∩ granted (∩ `EVENTS_SCOPES` for the bus,
 * `BILLING_SCOPES` for billing). When they are not, the request goes on
 * unchanged for the provider and the hook to refuse.
 *
 * A platform publisher (first-party billing, specs/events.md "Platform
 * publishers") gets a bus token with `events:publish` in any workspace without
 * an installation, and nothing else that way. A platform meter (first-party
 * research, ADR 0033) gets a billing token with `wallet:charge` the same way.
 */
async function machineGrant(auth: Auth, req: Request, params: URLSearchParams, clientId: string): Promise<Response> {
  const db = (await auth.$context).adapter;
  const client = await db.findOne<{ tokenEndpointAuthMethod?: string | null }>({ model: "oauthClient", where: [{ field: "clientId", value: clientId }] });
  const app = await appForClient(auth, clientId);
  if (!client || !app) return tokenError("unauthorized_client", "this client belongs to no app");
  if (client.tokenEndpointAuthMethod === "none") return tokenError("unauthorized_client", "public clients cannot use client credentials");

  const own = appAudience(app.metadata.appId);
  const resources = params.getAll("resource");
  // The gateway's service token at the policy decision point (ADR 0026): its first-party client only, one scope, no org.
  if (resources.includes(POLICY_AUDIENCE)) {
    if (resources.length !== 1) return tokenError("invalid_target", "request the policy audience on its own");
    if (app.metadata.appId !== MCP_GATEWAY_APP || !app.metadata.firstParty) return tokenError("invalid_target", "only the MCP gateway asks the policy decision point");
    if (params.has("scope") && params.get("scope") !== POLICY_SCOPE) return tokenError("invalid_scope", `the policy audience carries ${POLICY_SCOPE} alone`);
    params.set("scope", POLICY_SCOPE);
    params.delete("org");
    return forward(auth, req, params);
  }
  // The agent layer's service token at Govern (ADR 0027, A1 and A2): its first-party client only, one scope, no org.
  if (resources.includes(SPECIALISTS_AUDIENCE)) {
    if (resources.length !== 1) return tokenError("invalid_target", "request the specialists audience on its own");
    if (app.metadata.appId !== AGENT_LAYER_APP || !app.metadata.firstParty) return tokenError("invalid_target", "only the agent layer manages specialists");
    if (params.has("scope") && params.get("scope") !== SPECIALISTS_SCOPE) return tokenError("invalid_scope", `the specialists audience carries ${SPECIALISTS_SCOPE} alone`);
    params.set("scope", SPECIALISTS_SCOPE);
    params.delete("org");
    return forward(auth, req, params);
  }
  // A member's role, read by the agent layer (ADR 0076 decision 14): Accounts' own audience, `org:read` alone,
  // only for a reader app with a live installation in the named workspace (machineOrgClaim checks it).
  if (resources.includes(ACCOUNTS_AUDIENCE)) {
    if (resources.length !== 1) return tokenError("invalid_target", "request the accounts audience on its own");
    if (!(MEMBER_ROLE_READERS as readonly string[]).includes(app.metadata.appId) || !app.metadata.firstParty) return tokenError("invalid_target", "this app does not read members' roles");
    if (params.has("scope") && params.get("scope") !== "org:read") return tokenError("invalid_scope", "the accounts audience carries org:read alone");
    params.set("scope", "org:read");
    return forward(auth, req, params);
  }
  // ADR 0053. This product audience is distinct from the shared refresh grants above.
  // The provider still checks the link and client ceiling. The claim hook separately
  // checks the requested audience, exact scope and current installation after authentication.
  if (own !== DRIVE_AUDIENCE && resources.includes(DRIVE_AUDIENCE)) {
    if (resources.length !== 1) return tokenError("invalid_target", "request the Drive audience on its own");
    if (params.has("scope") && params.get("scope") !== DRIVE_APP_SCOPE) {
      return tokenError("invalid_scope", "the attachment grant carries drive:app alone");
    }
    params.set("scope", DRIVE_APP_SCOPE);
    return forward(auth, req, params);
  }
  const shared = SHARED_AUDIENCES.find((a) => a === resources[0]);
  if (resources.length > 1 || (resources.length === 1 && resources[0] !== own && !shared)) {
    return tokenError("invalid_target", "request the app's own audience, the events, billing, research, connections or messaging audience, alone");
  }
  // Without a resource the provider would issue an opaque token, which skips the installation check.
  params.set("resource", shared ?? own);

  const org = await findOrg(db, params.get("org") ?? "");
  const installation = org ? await activeInstallation(db, org.id, app.metadata.appId) : undefined;
  if (installation) {
    const granted: string[] = installation.scopes;
    const asked = params.has("scope") ? parseScopes(params.get("scope")) : granted;
    const ceiling = shared ? sharedAudienceScopes(shared) : undefined;
    const scopes = asked.filter((s) => granted.includes(s) && (!ceiling || ceiling.includes(s)));
    if (scopes.length) params.set("scope", scopes.join(" "));
  } else if (org && shared === BILLING_AUDIENCE && (await isPlatformMeterApp(db, app.metadata.appId))) {
    // A platform meter (first-party research, ADR 0033) charges the wallet in any workspace without an installation, and nothing else that way.
    const asked = params.has("scope") ? parseScopes(params.get("scope")) : [...PLATFORM_METER_SCOPES];
    if (!asked.length || asked.some((s) => !(PLATFORM_METER_SCOPES as readonly string[]).includes(s))) {
      return tokenError("invalid_scope", "without an installation, only wallet:charge");
    }
    params.set("scope", asked.join(" "));
  } else if (org && (await isPlatformPublisherApp(db, app.metadata.appId))) {
    if (shared !== EVENTS_AUDIENCE) return tokenError("invalid_target", "without an installation, request the events audience");
    const asked = params.has("scope") ? parseScopes(params.get("scope")) : [...PLATFORM_PUBLISHER_SCOPES];
    if (!asked.length || asked.some((s) => !(PLATFORM_PUBLISHER_SCOPES as readonly string[]).includes(s))) {
      return tokenError("invalid_scope", "without an installation, only events:publish");
    }
    params.set("scope", asked.join(" "));
  }
  return forward(auth, req, params);
}

interface RefreshRow {
  id: string;
  clientId: string;
  revoked?: Date | null;
  scopes?: unknown;
  resources?: unknown;
}

function forward(auth: Auth, req: Request, params: URLSearchParams): Promise<Response> {
  const headers = new Headers(req.headers);
  headers.delete("content-length");
  return auth.handler(new Request(req.url, { method: "POST", headers, body: params.toString() }));
}

function tokenError(error: string, description: string): Response {
  return Response.json({ error, error_description: description }, { status: 400, headers: { "cache-control": "no-store" } });
}
