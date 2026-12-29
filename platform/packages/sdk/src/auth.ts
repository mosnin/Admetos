import { authorizeMcpRequest } from "./mcp-authorization.js";
import { readJson, record } from "./mcp-wire.js";
import { jwtVerify, type JWTVerifyGetKey } from "jose";
import {
  ACCESS_TOKEN_TYPE,
  ADMETOS_ISSUER,
  AGENT_TOKEN_GRANT,
  AGENT_TOKEN_TTL_SECONDS,
  AgentId,
  MCP_AGENT_READ_AUDIENCE, MCP_AGENT_READ_TOKEN_BYTES, type McpReadList, type McpAgentReadGrant,
  mcpAgentReadClaims, mcpAgentReadDigest, mcpAgentReadPlan, mcpFixedReadInputs,
  formatMcpReadList, packMcpAgentReads, canonicalJson,
  AccessTokenClaims,
  AgentTokenClaims,
  EVENTS_AUDIENCE,
  MCP_GRAPH_AUDIENCE,
  mcpGraphAuthority,
  mcpGraphAllows,
  LogoutTokenClaims,
  TOKEN_EXCHANGE_GRANT,
  hasScope,
  isAgentToken,
  type McpExchangePermit,
  type Scope,
} from "@admetos/contracts";
import { issuerKeys, sharedIssuerKeys } from "./jwks.js";

export { EVENTS_AUDIENCE };
export { forgetRetiredKey, issuerKeys, JWKS_CACHE_MAX_AGE_MS, JWKS_COOLDOWN_MS, type IssuerKeys } from "./jwks.js";

/**
 * Relying-party helpers for "Sign in with Admetos". Standard OIDC: any app
 * that speaks OIDC can use Admetos without this SDK, and an app pointed at a
 * different issuer keeps working. These helpers only remove boilerplate.
 */

export interface AdmetosAuthOptions {
  issuer?: string;
  /**
   * The access-token audience this resource server accepts:
   * `appAudience(<manifest id>)`, i.e. `urn:admetos:app:<id>`. A bare
   * manifest id (`"operate"`) is read as `appAudience("operate")`, because
   * Accounts never issues an access token addressed to a bare id and a
   * verifier set up that way would otherwise refuse every real token.
   */
  audience: string | string[];
  /**
   * The app's OAuth client id. Back-channel logout tokens are addressed to it
   * (OIDC: `aud` = client id), not to the app's audience. Defaults to
   * `audience` exactly as given.
   */
  clientId?: string;
  /**
   * Injected key set, for tests and offline verification. Without one the
   * verifier uses the issuer's JWKS, cached for two minutes and shared with
   * every other verifier for the same issuer, which `forgetRetiredKey` reaches.
   */
  jwks?: JWTVerifyGetKey;
}

/** A bare manifest id becomes its app audience; anything else (a URN, a URL) is kept as given. */
const BARE_APP_ID = /^[a-z][a-z0-9-]*[a-z0-9]$/;
function accessAudience(audience: string): string;
function accessAudience(audience: string | string[]): string | string[];
function accessAudience(audience: string | string[]): string | string[] {
  const one = (a: string) => (BARE_APP_ID.test(a) ? appAudience(a) : a);
  return Array.isArray(audience) ? audience.map(one) : one(audience);
}

export function admetosVerifier(opts: AdmetosAuthOptions) {
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const jwks = opts.jwks ?? sharedIssuerKeys(issuer);
  const audience = accessAudience(opts.audience);
  const logoutAudience = opts.clientId ?? opts.audience;

  return {
    /**
     * Refuse a retired signing key's kid at once (`forgetRetiredKey(event, verifier)`
     * does this for `signing_key.retired`). A no-op for an injected key set without `forget`.
     */
    forget(kid: string): void {
      if ("forget" in jwks && typeof jwks.forget === "function") (jwks as { forget(kid: string): void }).forget(kid);
    },
    /**
     * Verify an access token offline against the issuer's JWKS: a person's
     * token or an app's machine token. Agent tokens are refused here; a route
     * agents may call verifies them with `verifyAgentToken`.
     */
    async verifyAccessToken(token: string, needs: Scope[] = [], mcpRequest?: Request): Promise<AccessTokenClaims> {
      const { payload } = await jwtVerify(token, jwks, {
        issuer,
        audience,
        algorithms: ["EdDSA", "ES256", "RS256"],
        clockTolerance: 30,
        // RFC 9068: an access token says so. A JWT without a typ (or with any other) is not one.
        typ: "at+jwt",
      });
      // A Bearer check has no proof of possession. Never strip a
      // confirmation while decoding a general resource-server claim.
      if ("cnf" in payload) throw new Error("sender-bound token requires request proof");
      if (isAgentToken(payload as { sub?: unknown; org?: { role?: unknown } })) throw new Error("agent token where a person or app is required");
      if ("admetos_agent_input" in payload || "admetos_agent_reads" in payload) throw Error("Unexpected agent read claim");
      if ("admetos_oauth_ticket" in payload && (payload.admetos_oauth_ticket !== true || !payload.admetos_mcp ||
          "mcpGrant" in payload || "key" in payload || "app" in payload || "agent" in payload || "sid" in payload ||
          "admetos_key_once" in payload || "admetos_read_inputs" in payload || "admetos_metered_read" in payload)) {
        throw Error("Unexpected OAuth ticket");
      }
      const claims = AccessTokenClaims.parse(payload);
      if (claims.aud === MCP_GRAPH_AUDIENCE || Array.isArray(claims.aud) && claims.aud.includes(MCP_GRAPH_AUDIENCE)) {
        // A graph exchange never buys a general Events bearer. Reject
        // missing, multi-audience, ordinary user and unbound credentials.
        const permit = mcpGraphAuthority(claims, payload.admetos_mcp);
        if (!permit || "admetos_oauth_ticket" in payload || "admetos_mcp_selection" in payload || !mcpRequest || !await mcpGraphAllows(permit, mcpRequest)) {
          throw new Error("invalid MCP graph request");
        }
      } else if (payload.admetos_mcp !== undefined || "admetos_mcp_selection" in payload) {
        await authorizeMcpRequest(payload.admetos_mcp, mcpRequest, claims, payload.admetos_mcp_selection, undefined, payload.admetos_oauth_ticket);
      }
      for (const s of needs) if (!hasScope(claims.scope, s)) throw new Error(`missing scope ${s}`);
      return claims;
    },
    /** Verify an OIDC back-channel logout token. Returns the sid/sub to end. */
    async verifyLogoutToken(token: string): Promise<LogoutTokenClaims> {
      const { payload } = await jwtVerify(token, jwks, {
        issuer,
        audience: logoutAudience,
        algorithms: ["EdDSA", "ES256", "RS256"],
        clockTolerance: 30,
        maxTokenAge: "5m",
        typ: "logout+jwt",
      });
      if ("nonce" in payload) throw new Error("logout token must not carry a nonce");
      return LogoutTokenClaims.parse(payload);
    },
  };
}

/**
 * Verify an agent token offline (ADR 0011): signed by the issuer's JWKS,
 * `typ: at+jwt`, this app's audience alone, unexpired, no longer-lived than
 * agent tokens are issued for, and shaped as an agent's (`sub` = `agent:<id>`,
 * `org.role` = `agent`). Anything else, a person's token included, is refused.
 * Filter every query by `claims.org.id`, and key agent profiles by
 * `claims.agent.id`.
 */
export async function verifyAgentToken(
  token: string,
  opts: {
    issuer?: string;
    /** `appAudience(<manifest id>)`; a bare manifest id is read the same way, as in `admetosVerifier`. */
    audience: string;
    jwks?: JWTVerifyGetKey;
    needs?: Scope[];
    /** Only the matching product MCP endpoint passes a request here. */
    mcpRequest?: Request;
  },
): Promise<AgentTokenClaims> {
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const jwks = opts.jwks ?? sharedIssuerKeys(issuer);
  const { payload, protectedHeader } = await jwtVerify(token, jwks, {
    issuer,
    audience: accessAudience(opts.audience),
    algorithms: ["EdDSA", "ES256", "RS256"],
    clockTolerance: 30,
    typ: "at+jwt",
  });
  if ("cnf" in payload) throw new Error("sender-bound token requires request proof");
  if (typeof payload.exp !== "number" || typeof payload.iat !== "number" || payload.exp - payload.iat > AGENT_TOKEN_TTL_SECONDS) {
    throw new Error("agent token lifetime out of bounds");
  }
  if ("admetos_oauth_ticket" in payload) throw Error("Unexpected OAuth ticket");
  if ("admetos_agent_reads" in payload || payload.aud === MCP_AGENT_READ_AUDIENCE ||
      (Array.isArray(payload.aud) && payload.aud.includes(MCP_AGENT_READ_AUDIENCE))) {
    throw new Error("agent read tokens require private gateway verification");
  }
  if (protectedHeader.typ?.toLowerCase() !== "at+jwt") throw new Error("not an access token");
  const parsed = AgentTokenClaims.safeParse(payload);
  if (!parsed.success) throw new Error("not an agent token");
  const claims = parsed.data;
  if (payload.admetos_mcp !== undefined || "admetos_mcp_selection" in payload || "admetos_agent_input" in payload) {
    await authorizeMcpRequest(payload.admetos_mcp, opts.mcpRequest, claims, payload.admetos_mcp_selection, payload.admetos_agent_input);
  }
  for (const s of opts.needs ?? []) if (!hasScope(claims.scope, s)) throw new Error(`missing scope ${s}`);
  return claims;
}

export interface AgentTokens {
  /** The agent token: `sub` = `agent:<id>`, `org.role` = `agent`, the one audience asked for. */
  access_token: string;
  token_type: string;
  /** Seconds; short (5 minutes). Mint one per call to the app rather than caching it long. */
  expires_in: number;
  scope: string;
}

export type AgentReadClaims = AgentTokenClaims & {
  aud: typeof MCP_AGENT_READ_AUDIENCE;
  admetos_agent_reads: McpAgentReadGrant;
};

/** Signature and strict private profile. The gateway still needs current
 * Accounts authority, exact product declarations and a fresh call permit. */
export async function verifyAgentReadToken(
  token: string, opts: { issuer?: string; jwks?: JWTVerifyGetKey } = {},
): Promise<AgentReadClaims> {
  if (typeof token !== "string" || !token || token.length > MCP_AGENT_READ_TOKEN_BYTES) {
    throw Error("Invalid agent read credential");
  }
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const { payload, protectedHeader } = await jwtVerify(token, opts.jwks ?? sharedIssuerKeys(issuer), {
    issuer, audience: MCP_AGENT_READ_AUDIENCE, algorithms: ["ES256"], typ: "at+jwt",
  });
  const claims = mcpAgentReadClaims(payload);
  if (!claims || protectedHeader.typ !== "at+jwt") throw Error("Invalid agent read profile");
  return { ...claims, aud: MCP_AGENT_READ_AUDIENCE };
}

export interface AgentReadOptions {
  issuer?: string;
  clientId: string;
  clientSecret: string;
  /** Stable workspace id. The response must contain this exact id. */
  orgId: string;
  agent: { id: string; name: string };
  /** Canonical admetos.read-list/v1 agent text or reviewed rows. */
  readList: string | McpReadList;
  /** Optional JSON object with exact input objects keyed by federated name. */
  readInputs?: string;
  /** Requires readInputs. Even a lost response can spend a tool's only ticket. */
  oncePerTool?: true;
  /** Require the exact two or three one-time tickets in one debit. */
  issueTogether?: true;
  ttlSeconds?: number;
  jwks?: JWTVerifyGetKey;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

const agentReadFields = new Set<keyof AgentReadOptions>([
  "issuer", "clientId", "clientSecret", "orgId", "agent", "readList", "readInputs", "oncePerTool", "issueTogether", "ttlSeconds", "jwks", "fetch", "signal",
]);

/** Govern backend only. Confirm the agent is active and the full request
 * approved before calling. Never retry as a general agent on failure. */
export async function mintAgentReadToken(options: AgentReadOptions): Promise<AgentTokens> {
  const invalid = () => new TokenRequestError("invalid_request", "invalid agent read request");
  if (Object.keys(options).some(k => !agentReadFields.has(k as keyof AgentReadOptions))) throw invalid();
  // Capture the whole decision before hashing inputs or awaiting a service.
  const { issuer = ADMETOS_ISSUER, clientId, clientSecret, orgId, agent: { id, name }, readList,
    readInputs, oncePerTool, issueTogether, ttlSeconds = AGENT_TOKEN_TTL_SECONDS, fetch, jwks, signal } = options;
  const url = new URL(issuer);
  if (url.origin !== issuer || (url.protocol !== "https:" && !(url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) ||
      !clientId || !clientSecret || typeof orgId !== "string" || !orgId || orgId.length > 200 ||
      !AgentId.safeParse(id).success || typeof name !== "string" || !name || name.trim() !== name || name.length > 200 ||
      !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > AGENT_TOKEN_TTL_SECONDS) throw invalid();
  const text = typeof readList === "string" ? readList : formatMcpReadList(readList);
  const plan = mcpAgentReadPlan(text);
  if (!plan) throw invalid();
  if (issueTogether !== undefined && (issueTogether !== true || oncePerTool !== true)) throw invalid();
  const wire = packMcpAgentReads(text);
  const inputs = readInputs === undefined ? undefined
    : await mcpFixedReadInputs(readInputs, plan.rows.map(row => row.name), crypto.randomUUID(), issueTogether);
  if ((readInputs !== undefined && !inputs) || (oncePerTool !== undefined && (oncePerTool !== true || !inputs))) throw invalid();
  const body = new URLSearchParams({
    grant_type: AGENT_TOKEN_GRANT, org: orgId, agent_id: id, agent_name: name, resource: MCP_AGENT_READ_AUDIENCE,
    admetos_reads: wire, admetos_ttl: String(ttlSeconds), ...(inputs && { admetos_inputs: JSON.stringify(inputs) }),
    ...(oncePerTool && { admetos_once_per_tool: "1" }),
  });
  if (body.toString().length > 16 * 1024) throw invalid();
  const reply = await tokenEndpoint<AgentTokens & { refresh_token?: unknown; id_token?: unknown }>({ issuer, fetch, signal }, {
    "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basicAuth(clientId, clientSecret),
  }, body);
  signal?.throwIfAborted();
  const claims = await verifyAgentReadToken(reply.access_token, {
    issuer, jwks: jwks ?? (fetch ? issuerKeys(issuer, { fetch }) : undefined),
  });
  const grant = claims.admetos_agent_reads;
  const lifetime = claims.exp - claims.iat;
  if (claims.client_id !== clientId || claims.org.id !== orgId || claims.agent.id !== id || claims.agent.name !== name ||
      lifetime > ttlSeconds || claims.scope !== plan.scopes.join(" ") || reply.scope !== claims.scope ||
      reply.token_type !== "Bearer" || reply.expires_in !== lifetime || "refresh_token" in reply || "id_token" in reply ||
      grant.oncePerTool !== oncePerTool || canonicalJson(grant.inputs ?? null) !== canonicalJson(inputs ?? null) ||
      grant.apps.length !== plan.groups.length ||
      grant.apps.some(({ app, slots }, i) => plan.groups[i]!.app !== app || plan.groups[i]!.tools.length !== slots.length) ||
      grant.digest !== await mcpAgentReadDigest(text, grant) || claims.exp <= Math.floor(Date.now() / 1000)) {
    throw new TokenRequestError("invalid_grant", "the issued credential differs from the approved agent reads");
  }
  signal?.throwIfAborted();
  return { access_token: reply.access_token, token_type: "Bearer", expires_in: lifetime, scope: claims.scope };
}

/**
 * Govern's side of agent tokens (ADR 0011): ask Accounts to mint a token for
 * an agent Govern vouches for, for one app. Authenticates as Govern's web
 * (confidential) client. Accounts refuses unless Govern is installed in `org`
 * with `agents:act`, the app is installed there and declares agent scopes, and
 * the agent id is not bound to another org or revoked. Scopes are the app's
 * agent scopes ∩ what its installation granted, narrowed by `scopes`.
 *
 * Only call this for an agent that is active in Govern now: Accounts trusts
 * the ask, and a suspended agent must not get a token.
 */
export async function mintAgentToken(opts: {
  issuer?: string;
  clientId: string;
  clientSecret: string;
  /** The org, by id or slug. */
  org: string;
  agent: { id: string; name: string };
  /** The app the agent will call, by manifest id. */
  appId?: string;
  /** Instead of `appId`: another audience, such as the org's MCP gateway (`MCP_AUDIENCE`, ADR 0012). */
  resource?: string;
  scopes?: Scope[];
  fetch?: typeof fetch;
  signal?: AbortSignal;
}): Promise<AgentTokens> {
  const resource = opts.resource ?? (opts.appId ? appAudience(opts.appId) : undefined);
  if (!resource) throw new TokenRequestError("invalid_request", "name the app (appId) or the resource");
  if (resource === MCP_AGENT_READ_AUDIENCE || "readList" in opts || "readInputs" in opts) {
    throw new TokenRequestError("invalid_request", "use mintAgentReadToken for an exact read selection");
  }
  const body = new URLSearchParams({
    grant_type: AGENT_TOKEN_GRANT,
    org: opts.org,
    agent_id: opts.agent.id,
    agent_name: opts.agent.name,
    resource,
  });
  if (opts.scopes?.length) body.set("scope", opts.scopes.join(" "));
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
    authorization: basicAuth(opts.clientId, opts.clientSecret),
  };
  return tokenEndpoint<AgentTokens>(opts, headers, body);
}

/** An app's access-token audience (RFC 8707 resource). Tokens for one app never verify at another. */
export function appAudience(appId: string): string {
  return `urn:admetos:app:${appId}`;
}

/** PKCE (S256) pair for the authorization code flow. */
export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64url(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: base64url(digest) };
}

export function authorizeUrl(opts: {
  issuer?: string;
  clientId: string;
  redirectUri: string;
  scopes: Scope[];
  state: string;
  nonce: string;
  codeChallenge: string;
  /** "none" for silent re-auth across brand domains. */
  prompt?: "none" | "login" | "consent" | "select_account";
  orgHint?: string;
  /** The app's manifest id; requests an access token bound to `appAudience(appId)`. */
  appId?: string;
}): string {
  const url = new URL(`${opts.issuer ?? ADMETOS_ISSUER}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    scope: opts.scopes.join(" "),
    state: opts.state,
    nonce: opts.nonce,
    code_challenge: opts.codeChallenge,
    code_challenge_method: "S256",
    ...(opts.prompt ? { prompt: opts.prompt } : {}),
    ...(opts.orgHint ? { org_hint: opts.orgHint } : {}),
    ...(opts.appId ? { resource: appAudience(opts.appId) } : {}),
  }).toString();
  return url.toString();
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/** What to show the person: open `verificationUri` and enter `userCode`, or open `verificationUriComplete`. */
export interface DeviceCodePrompt {
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresIn: number;
}

export interface DeviceTokens {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope?: string;
  id_token?: string;
  refresh_token?: string;
}

export class DeviceLoginError extends Error {
  constructor(
    readonly code: string,
    description?: string,
  ) {
    super(description ? `${code}: ${description}` : code);
  }
}

/**
 * Sign a CLI or agent in with the device authorization grant (RFC 8628): no
 * browser redirect back to the caller. Asks the issuer for a code, hands it to
 * `prompt`, then polls the token endpoint at the issuer's interval, backing
 * off 5 seconds on each `slow_down`, until the person approves, denies, or the
 * code expires. `clientId` is the app's public (native) client.
 */
export async function deviceLogin(opts: {
  issuer?: string;
  clientId: string;
  scopes: Scope[];
  /** Requests an access token bound to `appAudience(appId)`. The issuer defaults to the client's own app. */
  appId?: string;
  prompt: (p: DeviceCodePrompt) => void | Promise<void>;
  fetch?: typeof fetch;
  /** Injected for tests; defaults to setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}): Promise<DeviceTokens> {
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const discovery = await doFetch(`${issuer}/.well-known/openid-configuration`, { signal: opts.signal });
  if (!discovery.ok) throw new DeviceLoginError("discovery_failed", `HTTP ${discovery.status}`);
  const meta = (await discovery.json()) as { device_authorization_endpoint?: string; token_endpoint?: string };
  if (!meta.device_authorization_endpoint || !meta.token_endpoint) throw new DeviceLoginError("unsupported", "issuer does not offer the device grant");

  const form = (fields: Record<string, string>) => ({
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
    signal: opts.signal,
  });

  const start = await doFetch(meta.device_authorization_endpoint, form({
    client_id: opts.clientId,
    scope: opts.scopes.join(" "),
    ...(opts.appId ? { resource: appAudience(opts.appId) } : {}),
  }));
  const code = (await start.json().catch(() => ({}))) as Record<string, unknown>;
  if (!start.ok || typeof code.device_code !== "string" || typeof code.user_code !== "string" || typeof code.verification_uri !== "string") {
    throw new DeviceLoginError(typeof code.error === "string" ? code.error : "invalid_response", typeof code.error_description === "string" ? code.error_description : undefined);
  }
  const expiresIn = typeof code.expires_in === "number" ? code.expires_in : 600;
  await opts.prompt({
    userCode: code.user_code,
    verificationUri: code.verification_uri,
    ...(typeof code.verification_uri_complete === "string" ? { verificationUriComplete: code.verification_uri_complete } : {}),
    expiresIn,
  });

  let interval = (typeof code.interval === "number" ? code.interval : 5) * 1000;
  const deadline = Date.now() + expiresIn * 1000;
  while (Date.now() < deadline) {
    await sleep(interval);
    const res = await doFetch(meta.token_endpoint, form({ grant_type: DEVICE_CODE_GRANT_TYPE, device_code: code.device_code, client_id: opts.clientId }));
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok && typeof body.access_token === "string") return body as unknown as DeviceTokens;
    const error = typeof body.error === "string" ? body.error : `http_${res.status}`;
    if (error === "authorization_pending") continue;
    if (error === "slow_down") {
      interval += 5000;
      continue;
    }
    throw new DeviceLoginError(error, typeof body.error_description === "string" ? body.error_description : undefined);
  }
  throw new DeviceLoginError("expired_token", "the device code expired before it was approved");
}

export interface BusTokens {
  /** Access token for the event bus: audience `EVENTS_AUDIENCE`, bus scopes only. */
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
  /** The rotated refresh token. Store it: the one sent is spent, and presenting it again ends the whole family. */
  refresh_token?: string;
}

export class TokenRequestError extends Error {
  constructor(
    readonly code: string,
    description?: string,
  ) {
    super(description ? `${code}: ${description}` : code);
  }
}

/**
 * Exchange a refresh token for an event-bus access token (RFC 8707 `resource`
 * on the refresh grant), with no browser round trip. The app's manifest must
 * request `events:publish`, `events:subscribe` or `realtime:subscribe`, and the
 * refresh token must come from a consent that included them. The token keeps
 * the org, user and session of the refresh token and carries only the bus
 * scopes among those consented (narrow further with `scopes`); it does not
 * verify at the app's own audience.
 *
 * Refresh tokens rotate: persist `refresh_token` from the result before using
 * the access token. A web client passes its `clientSecret`; a native client
 * passes none.
 */
export async function busToken(opts: {
  issuer?: string;
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  scopes?: Scope[];
  fetch?: typeof fetch;
  signal?: AbortSignal;
}): Promise<BusTokens> {
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: opts.refreshToken, resource: EVENTS_AUDIENCE });
  if (opts.scopes?.length) body.set("scope", opts.scopes.join(" "));
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (opts.clientSecret !== undefined) {
    headers.authorization = basicAuth(opts.clientId, opts.clientSecret);
  } else {
    body.set("client_id", opts.clientId);
  }
  return tokenEndpoint<BusTokens>(opts, headers, body);
}

export interface AppTokens {
  /** A machine access token: `org` is the installing org (role `app`), `sub` is the client id, `app` the manifest id. */
  access_token: string;
  token_type: string;
  /** Seconds; short (5 minutes). Mint one per job rather than caching it long. */
  expires_in: number;
  scope: string;
}

/**
 * A machine token for an app's backend (crons, queue consumers, webhook
 * handlers): client credentials, no user. Only in an org that installed the
 * app, with the scopes the installation granted (narrow with `scopes`).
 * `org` is the org's id or slug. `resource` is the app's own audience (the
 * default) or `EVENTS_AUDIENCE` for the event bus, where the token publishes
 * as `actortype: "system"`, `actorid: <app id>`.
 *
 * Web (confidential) clients only. Removing the installation refuses the next
 * token; an issued one lasts until it expires.
 */
export async function appToken(opts: {
  issuer?: string;
  clientId: string;
  clientSecret: string;
  org: string;
  resource?: string;
  scopes?: Scope[];
  fetch?: typeof fetch;
  signal?: AbortSignal;
}): Promise<AppTokens> {
  const body = new URLSearchParams({ grant_type: "client_credentials", org: opts.org });
  if (opts.resource) body.set("resource", opts.resource);
  if (opts.scopes?.length) body.set("scope", opts.scopes.join(" "));
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
    authorization: basicAuth(opts.clientId, opts.clientSecret),
  };
  return tokenEndpoint<AppTokens>(opts, headers, body);
}

export interface ExchangedTokens {
  /** A token for the one app asked for: an agent token for an agent's subject, a person access token for a person's. */
  access_token: string;
  issued_token_type: string;
  token_type: string;
  /** Seconds; at most 5 minutes and never past the subject token's own expiry. */
  expires_in: number;
  scope: string;
}

/**
 * The MCP gateway's side of RFC 8693 token exchange (ADR 0012): trade a
 * gateway token (audience `MCP_AUDIENCE`) for one app's, as the gateway's
 * confidential client. Accounts refuses unless the subject still resolves
 * (a verified member, or an agent bound to the org with Govern installed),
 * the app is installed in the org (and, for an agent, declares agent scopes);
 * scopes are the subject's ∩ what the installation granted, narrowed by
 * `scopes`. Never send the subject token to the app itself.
 */
export async function exchangeToken(opts: {
  issuer?: string;
  clientId: string;
  clientSecret: string;
  subjectToken: string;
  /** The app, by manifest id. */
  appId: string;
  scopes?: Scope[];
  permit?: McpExchangePermit;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}): Promise<ExchangedTokens> {
  const body = new URLSearchParams({
    grant_type: TOKEN_EXCHANGE_GRANT,
    subject_token: opts.subjectToken,
    subject_token_type: ACCESS_TOKEN_TYPE,
    resource: appAudience(opts.appId),
  });
  if (opts.scopes?.length) body.set("scope", opts.scopes.join(" "));
  if (opts.permit) body.set("admetos_mcp", JSON.stringify(opts.permit));
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
    authorization: basicAuth(opts.clientId, opts.clientSecret),
  };
  return tokenEndpoint<ExchangedTokens>(opts, headers, body);
}

/** RFC 6749 2.3.1: form-encode each part before Basic encoding. */
function basicAuth(clientId: string, clientSecret: string): string {
  const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
  return `Basic ${btoa(`${enc(clientId)}:${enc(clientSecret)}`)}`;
}

async function tokenEndpoint<T>(
  opts: { issuer?: string; fetch?: typeof fetch; signal?: AbortSignal },
  headers: Record<string, string>,
  body: URLSearchParams,
): Promise<T> {
  const doFetch = opts.fetch ?? fetch;
  const res = await doFetch(`${opts.issuer ?? ADMETOS_ISSUER}/oauth2/token`, { method: "POST", headers, body: body.toString(), redirect: "manual", signal: opts.signal });
  const reply = await readJson(res, 64 * 1024, opts.signal).catch(() => null);
  const json = record(reply) ? reply : {};
  if (!res.ok || typeof json.access_token !== "string") {
    throw new TokenRequestError(typeof json.error === "string" ? json.error : `http_${res.status}`, typeof json.error_description === "string" ? json.error_description : undefined);
  }
  return json as T;
}
