import { AdmetosError } from "./http.js";
import { credential, privateAddress } from "./private-json.js";
import { serviceBase, waitForRetry, withDeadline } from "./request-base.js";
import { issuerAddress, oauthError, oauthJson, requestedScopes, tokenResult, validAgentScopes, withinRequest } from "./token-response.js";
import { errors, jwtVerify, type JWTVerifyGetKey, type JWTVerifyOptions } from "jose";
import {
  ACCESS_TOKEN_TYPE,
  ADMETOS_ISSUER,
  AGENT_AUTHORITY_APP,
  AGENT_TOKEN_GRANT,
  AGENT_TOKEN_TTL_SECONDS,
  AccessTokenClaims,
  AgentTokenClaims,
  EVENTS_AUDIENCE,
  LogoutTokenClaims,
  Sha256Ref,
  TOKEN_EXCHANGE_GRANT,
  hasScope,
  isAgentToken,
  type Scope,
} from "@admetos/contracts";
import { assertKeyActive, retireVerifierKey, sharedIssuerKeys, verificationKeys } from "./jwks.js";
import { basicAuth, machineForm } from "./oauth.js";

export { EVENTS_AUDIENCE };
export { forgetRetiredKey, issuerKeys, JWKS_CACHE_MAX_AGE_MS, JWKS_COOLDOWN_MS, type IssuerKeys } from "./jwks.js";

/**
 * Relying-party helpers for "Sign in with Admetos". Standard OIDC: any app
 * that speaks OIDC can use Admetos without this SDK, and an app pointed at a
 * different issuer keeps working. These helpers only remove boilerplate.
 */

function tolerance(seconds = 30) {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 30) {
    throw new TypeError("Expected a clock tolerance of 0–30 seconds");
  }
  return seconds;
}

export interface AdmetosAuthOptions {
  /** Bound verifier clock skew to 0–30 seconds. The platform default is 30 (ADR 0028). */
  clockToleranceSeconds?: number;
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
  const one = (a: string) => {
    if (typeof a !== "string" || !a.trim()) throw new TypeError("Expected a token audience");
    return BARE_APP_ID.test(a) ? appAudience(a) : a;
  };
  if (Array.isArray(audience) && !audience.length) throw new TypeError("Expected a token audience");
  return Array.isArray(audience) ? audience.map(one) : one(audience);
}

async function checkedJwt(token: string, keys: JWTVerifyGetKey, options: JWTVerifyOptions) {
  if (typeof token !== "string" || token.length > 32 * 1024) throw new Error("invalid token");
  try {
    const result = await jwtVerify(token, verificationKeys(keys), options);
    assertKeyActive(keys, result.protectedHeader.kid);
    return result;
  } catch (error) {
    // JOSE claim validation errors can carry the entire decoded payload.
    if (error instanceof errors.JWTClaimValidationFailed && error.claim === "typ") throw new Error("invalid token type (typ)");
    throw new Error("invalid token");
  }
}

export function admetosVerifier(opts: AdmetosAuthOptions) {
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const clockTolerance = tolerance(opts.clockToleranceSeconds);
  const jwks = opts.jwks ?? sharedIssuerKeys(issuer);
  const audience = accessAudience(opts.audience);
  const logoutAudience = opts.clientId ?? (Array.isArray(opts.audience) ? [...opts.audience] : opts.audience);
  if (!logoutAudience.length) throw new TypeError("Expected a logout audience");

  return {
    /**
     * Refuse a retired signing key's kid at once (`forgetRetiredKey(event, verifier)`
     * does this for `signing_key.retired`). The refusal follows the resolver
     * object across SDK verifiers, even when it has no cache eviction hook.
     * After retirement, that resolver must return only keys bound to the
     * verified header's `kid`. Tokens without an id are then refused.
     */
    forget(kid: string): void {
      retireVerifierKey(jwks, kid);
    },
    /**
     * Verify an access token offline against the issuer's JWKS: a person's
     * token or an app's machine token. Agent tokens are refused here; a route
     * agents may call verifies them with `verifyAgentToken`.
     */
    async verifyAccessToken(token: string, needs: Scope[] = []): Promise<AccessTokenClaims> {
      const { payload } = await checkedJwt(token, jwks, {
        issuer,
        audience,
        algorithms: ["EdDSA", "ES256", "RS256"],
        clockTolerance,
        // RFC 9068: an access token says so. A JWT without a typ (or with any other) is not one.
        typ: "at+jwt",
      });
      if (Object.hasOwn(payload, "agent") || isAgentToken(payload as { sub?: unknown; org?: { role?: unknown } })) throw new Error("agent token where a person or app is required");
      // Bound the recursive actor claim before validation, matching the policy
      // principal's ten-hop limit. A standard access token has no actor chain.
      let actor: unknown = payload.act;
      for (let depth = 0; actor !== undefined; depth++) {
        if (depth >= 10 || !actor || typeof actor !== "object") throw new Error("invalid actor chain");
        actor = (actor as { act?: unknown }).act;
      }
      const parsed = AccessTokenClaims.safeParse(payload);
      if (!parsed.success || parsed.data.iat > Math.floor(Date.now() / 1000) + clockTolerance ||
          parsed.data.exp <= parsed.data.iat) throw new Error("invalid access token");
      const claims = parsed.data;
      for (const s of needs) if (!hasScope(claims.scope, s)) throw new Error("missing scope");
      return claims;
    },
    /** Verify an OIDC back-channel logout token. Returns the sid/sub to end. */
    async verifyLogoutToken(token: string): Promise<LogoutTokenClaims> {
      const { payload } = await checkedJwt(token, jwks, {
        issuer,
        audience: logoutAudience,
        algorithms: ["EdDSA", "ES256", "RS256"],
        clockTolerance,
        maxTokenAge: "5m",
        typ: "logout+jwt",
      });
      if ("nonce" in payload) throw new Error("logout token must not carry a nonce");
      const parsed = LogoutTokenClaims.safeParse(payload);
      if (!parsed.success || !parsed.data.jti) throw new Error("invalid logout token");
      return parsed.data;
    },
  };
}

/**
 * Verify an agent token offline (ADR 0011): signed by the issuer's JWKS,
 * `typ: at+jwt`, this app's audience alone, live within clock tolerance, no longer-lived than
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
    /** Bound verifier clock skew to 0–30 seconds, default 30. */
    clockToleranceSeconds?: number;
  },
): Promise<AgentTokenClaims> {
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const clockTolerance = tolerance(opts.clockToleranceSeconds);
  const jwks = opts.jwks ?? sharedIssuerKeys(issuer);
  const { payload, protectedHeader } = await checkedJwt(token, jwks, {
    issuer,
    audience: accessAudience(opts.audience),
    algorithms: ["EdDSA", "ES256", "RS256"],
    clockTolerance,
    typ: "at+jwt",
  });
  if (typeof payload.exp !== "number" || typeof payload.iat !== "number" ||
      payload.iat > Math.floor(Date.now() / 1000) + clockTolerance || payload.exp <= payload.iat ||
        payload.exp - payload.iat > AGENT_TOKEN_TTL_SECONDS) {
    throw new Error("agent token lifetime out of bounds");
  }
  if (protectedHeader.typ?.toLowerCase() !== "at+jwt") throw new Error("not an access token");
  const parsed = AgentTokenClaims.safeParse(payload);
  if (!parsed.success || parsed.data.app !== AGENT_AUTHORITY_APP ||
      parsed.data.org.teams || parsed.data.org.membershipVersion !== undefined ||
      parsed.data.org.installation || !validAgentScopes(parsed.data.scope)) throw new Error("not an agent token");
  const claims = parsed.data;
  for (const s of opts.needs ?? []) if (!hasScope(claims.scope, s)) throw new Error("missing scope");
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
  const body = new URLSearchParams({
    grant_type: AGENT_TOKEN_GRANT,
    org: opts.org,
    agent_id: opts.agent.id,
    agent_name: opts.agent.name,
    resource,
  });
  if (opts.scopes !== undefined) body.set("scope", requestedScopes(opts.scopes, TokenRequestError));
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
  const url = new URL(`${serviceBase(opts.issuer ?? ADMETOS_ISSUER)}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    scope: requestedScopes(opts.scopes, TypeError),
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
  const scope = requestedScopes(opts.scopes, DeviceLoginError);
  const expected = opts.issuer ?? ADMETOS_ISSUER;
  const issuer = issuerAddress(expected, DeviceLoginError);
  const origin = new URL(issuer).origin;
  const doFetch = opts.fetch ?? fetch;
  const endpoint = (value: unknown) => {
    try {
      return privateAddress(value, origin).href;
    } catch {
      throw new DeviceLoginError("invalid_endpoint");
    }
  };
  const discovery = await oauthJson(DeviceLoginError, doFetch, issuer + "/.well-known/openid-configuration", {
    headers: { accept: "application/json" }, signal: opts.signal,
  });
  if (discovery.status !== 200) throw new DeviceLoginError("discovery_failed");
  const meta = discovery.data;
  if (meta.issuer !== expected) throw new DeviceLoginError("invalid_issuer");
  if (!meta.device_authorization_endpoint || !meta.token_endpoint) throw new DeviceLoginError("unsupported");
  const startUrl = endpoint(meta.device_authorization_endpoint);
  const tokenUrl = endpoint(meta.token_endpoint);
  const post = (url: string, fields: Record<string, string>, signal?: AbortSignal) =>
    oauthJson(DeviceLoginError, doFetch, url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(fields).toString(),
      signal,
    });
  const start = await post(startUrl, {
    client_id: opts.clientId, scope,
    ...(opts.appId ? { resource: appAudience(opts.appId) } : {}),
  }, opts.signal);
  const code = start.data;
  if (start.status !== 200 || Object.hasOwn(code, "error")) throw new DeviceLoginError(oauthError(start.status, code));
  const { device_code: deviceCode, user_code: userCode, expires_in: expiresIn, interval = 5 } = code;
  if (expiresIn === 0) throw new DeviceLoginError("expired_token");
  if (!credential(deviceCode) || !credential(userCode) || userCode.length > 128 ||
      typeof expiresIn !== "number" || !Number.isSafeInteger(expiresIn) || expiresIn < 1 || expiresIn > 3600 ||
      typeof interval !== "number" || !Number.isSafeInteger(interval) || interval < 1 || interval > 3600) {
    throw new DeviceLoginError("invalid_response");
  }
  const verificationUri = endpoint(code.verification_uri);
  const complete = code.verification_uri_complete === undefined ? undefined : endpoint(code.verification_uri_complete);
  // The prompt and every wait consume the original code's lifetime. Also
  // account for requested delays when an injected test clock doesn't tick.
  const lifetime = expiresIn * 1000;
  const expiry = Date.now() + lifetime;
  try {
    return await withDeadline(lifetime, opts.signal, async (signal) => {
      await opts.prompt({ userCode, verificationUri, ...(complete ? { verificationUriComplete: complete } : {}), expiresIn });
      let delay = interval * 1000;
      let budget = lifetime;
      while (delay < budget && Date.now() + delay < expiry) {
        signal.throwIfAborted();
        if (opts.sleep) await opts.sleep(delay);
        else await waitForRetry(delay, signal);
        signal.throwIfAborted();
        budget -= delay;
        if (Date.now() >= expiry) break;
        const { status, data } = await post(tokenUrl, {
          grant_type: DEVICE_CODE_GRANT_TYPE, device_code: deviceCode, client_id: opts.clientId,
        }, signal);
        if (Date.now() >= expiry) break;
        const tokens = status === 200 && tokenResult(data, DEVICE_CODE_GRANT_TYPE, true);
        if (tokens) {
          if (!withinRequest(tokens.scope, scope)) throw new DeviceLoginError("invalid_response");
          return tokens;
        }
        const error = oauthError(status, data);
        if (status === 400 && error === "authorization_pending") continue;
        if (status === 400 && error === "slow_down") {
          delay += 5000;
          continue;
        }
        throw new DeviceLoginError(error);
      }
      throw new DeviceLoginError("expired_token");
    });
  } catch (error) {
    if (error instanceof AdmetosError) throw new DeviceLoginError(error.code === "aborted" ? "aborted" : "expired_token");
    throw error;
  }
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
  if (opts.scopes !== undefined) body.set("scope", requestedScopes(opts.scopes, TokenRequestError));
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
 * as `actortype: "system"`, `actorid: <app id>`. For the product's own Drive
 * attachments, register a confidential product with `drive:app` and request
 * `DRIVE_AUDIENCE` with that scope alone. See `@admetos/sdk/attachments`.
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
  if (opts.scopes !== undefined) requestedScopes(opts.scopes, TokenRequestError);
  const body = machineForm(opts);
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
  /** Require Accounts to confirm the current catalog entry. No retry without this precondition. */
  catalogBinding?: string;
  scopes?: Scope[];
  fetch?: typeof fetch;
  signal?: AbortSignal;
}): Promise<ExchangedTokens> {
  const body = new URLSearchParams({
    grant_type: TOKEN_EXCHANGE_GRANT,
    subject_token: opts.subjectToken,
    subject_token_type: ACCESS_TOKEN_TYPE,
    resource: appAudience(opts.appId),
  });
  if (opts.catalogBinding !== undefined) {
    const binding = Sha256Ref.safeParse(opts.catalogBinding);
    if (!binding.success) throw new TokenRequestError("invalid_request");
    body.set("admetos_catalog_binding", binding.data);
  }
  if (opts.scopes !== undefined) body.set("scope", requestedScopes(opts.scopes, TokenRequestError));
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
    authorization: basicAuth(opts.clientId, opts.clientSecret),
  };
  return tokenEndpoint<ExchangedTokens>(opts, headers, body);
}

async function tokenEndpoint<T>(
  opts: { issuer?: string; fetch?: typeof fetch; signal?: AbortSignal },
  headers: Record<string, string>,
  body: URLSearchParams,
): Promise<T> {
  const issuer = issuerAddress(opts.issuer ?? ADMETOS_ISSUER, TokenRequestError);
  const { status, data } = await oauthJson(TokenRequestError, opts.fetch ?? fetch, issuer + "/oauth2/token", {
    method: "POST", headers, body: body.toString(), signal: opts.signal,
  });
  // RFC 6749 section 5.1 allows an unchanged, explicitly requested scope to be omitted.
  const scope = body.get("scope");
  const result = data.scope === undefined && scope ? { ...data, scope } : data;
  const binding = body.get("admetos_catalog_binding");
  if (status === 200 && binding && data.admetos_catalog_binding !== binding) {
    throw new TokenRequestError("invalid_response");
  }
  const tokens = status === 200 && tokenResult(result, body.get("grant_type")!);
  if (!tokens || !withinRequest(tokens.scope, scope)) throw new TokenRequestError(oauthError(status, data));
  return tokens as T;
}
