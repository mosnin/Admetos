import { base64url, decodeProtectedHeader, jwtVerify } from "jose";
import * as z from "zod";
import {
  ADMETOS_ISSUER, AppManifest, IdTokenClaims, MemberRole, OrgId, canonicalJson,
} from "@admetos/contracts";
import { admetosVerifier, appAudience, authorizeUrl, pkcePair } from "./auth.js";
import { freezeJson } from "./definition.js";
import { SECURITY_HEADERS } from "./headers.js";
import { assertKeyActive, sharedIssuerKeys, verificationKeys } from "./jwks.js";
import { appAccessAudience } from "./principal.js";
import { basicAuth } from "./oauth.js";
import { storeKey, type AtomicStore, type StoreReader, type Transaction } from "./storage.js";
import {
  AdmetosError, boundedInteger, deadline, postOnce, serviceBase, type CallOptions,
} from "./transport.js";
import type { SignInOptions, SignInStart, SignedIn } from "./signin.js";

const opaque = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const Opaque = z.string().regex(/^[\w-]{43}$/);
const Pending = z.strictObject({
  browser: Opaque, verifier: Opaque, nonce: Opaque, expires: z.number().int().positive(),
  expectedOrgId: OrgId.optional(),
});
const token = z.string().max(16384).regex(/^[\x21-\x7e]+$/);
const Tokens = z.object({
  error: z.never().optional(),
  expires_in: z.number().int().positive().optional(),
  scope: z.string().min(1).max(16384).optional(),
  token_type: z.string().regex(/^bearer$/i),
  access_token: token, id_token: token,
  refresh_token: token.optional(),
});
const deny = (): never => { throw new AdmetosError("unauthenticated"); };

function one(query: URLSearchParams, name: string): string {
  const values = query.getAll(name);
  if (values.length !== 1 || !values[0]) return deny();
  return values[0];
}

function browserCookie(request: Request, name: string): string {
  const values = (request.headers.get("cookie") ?? "").split(";").map((s) => s.trim()).filter((s) => s.startsWith(name + "="));
  if (values.length !== 1) return deny();
  return Opaque.safeParse(values[0]!.slice(name.length + 1)).data ?? deny();
}

/** All expiring browser state for this product on the current owner. */
export function webExpiry(id: string, issuer: string, clientId: string) {
  return storeKey("web-expiry", id, issuer, clientId);
}

/** Shared by the standalone code exchange and the optional session owner. */
export function authorization(
  options: Omit<SignInOptions, "store">, select: (state: string) => AtomicStore, web = false,
) {
  const { redirectUri, clientId, clientSecret } = options;
  const { auth, id } = AppManifest.parse(options.manifest);
  const issuer = serviceBase(options.issuer ?? ADMETOS_ISSUER);
  const jwks = options.jwks ?? sharedIssuerKeys(issuer);
  const audience = appAudience(id);
  const verifier = admetosVerifier({ issuer, jwks, audience, clientId });
  const ttl = boundedInteger(options.ttlMs ?? 300_000, 600_000);
  const timeout = boundedInteger(options.timeoutMs ?? 10_000, 120_000);
  const scopes = [...new Set(options.scopes ?? ["openid" as const])];
  if (!clientId || !clientSecret || !scopes.includes("openid") || scopes.some((s) => !auth.scopes.includes(s))) {
    throw new TypeError("Expected a confidential client with declared sign-in scopes");
  }
  serviceBase(redirectUri);
  if (!auth.redirectUris.includes(redirectUri) || redirectUri !== new URL(redirectUri).href) {
    throw new TypeError("Expected the exact registered HTTPS redirect URI");
  }
  const flow = storeKey(web ? "web-pending" : "signin", id, issuer, clientId, redirectUri, canonicalJson(scopes));
  const queue = web ? webExpiry(id, issuer, clientId) : flow;
  const browserBinding = async (value: string) => web
    ? base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))))
    : value;
  const cookieName = "__Host-admetos-" + id + (web ? "-pending" : "-login");
  const cookie = (value: string, age: number) =>
    cookieName + "=" + value + "; Max-Age=" + age + "; Path=/; Secure; HttpOnly; SameSite=Lax";

  /** Same owner only. Pass as ownerAlarms.additional to schedule local cleanup. */
  function nextExpiry(tx: StoreReader): number | undefined {
    return tx.due(queue, Number.MAX_SAFE_INTEGER, 1)[0]?.at;
  }

  function clearExpired(tx: Transaction, limit: number) {
    const rows = tx.due(queue, Date.now(), limit);
    for (const { key } of rows) tx.delete(key);
    return rows.length;
  }

  async function begin(start: SignInStart = {}): Promise<Response> {
    const state = opaque(), browser = opaque(), nonce = opaque();
    const { verifier, challenge } = await pkcePair();
    const row = Pending.parse({ browser: await browserBinding(browser), verifier, nonce, expires: Date.now() + ttl, expectedOrgId: start.expectedOrgId });
    const location = authorizeUrl({
      issuer, clientId, redirectUri, scopes, state, nonce, codeChallenge: challenge, appId: id,
      orgHint: start.orgHint ?? start.expectedOrgId, prompt: start.prompt,
    });
    const store = select(state);
    store.transaction(tx => clearExpired(tx, 8));
    store.transaction((tx) => tx.put(storeKey(flow, state), JSON.stringify(row), { queue, at: row.expires }));
    // One current attempt per app per browser. Starting a second supersedes the first cookie.
    return new Response(null, { status: 303, headers: {
      ...SECURITY_HEADERS, "cache-control": "no-store", location,
      "set-cookie": cookie(browser, Math.ceil(ttl / 1000)),
    } });
  }

  async function finish(request: Request, opts: CallOptions = {}): Promise<SignedIn> {
    const url = new URL(request.url);
    const q = url.searchParams;
    if (request.method !== "GET" || request.url.length > 16_384 || url.origin + url.pathname !== redirectUri ||
        url.hash || url.username || url.password || one(q, "iss") !== issuer) return deny();
    const state = Opaque.safeParse(one(q, "state")).data ?? deny();
    const browser = await browserBinding(browserCookie(request, cookieName));
    const key = storeKey(flow, state);
    const pending = select(state).transaction((tx) => {
      const raw = tx.get(key);
      if (!raw) return null;
      const row = Pending.parse(JSON.parse(raw));
      if (row.browser !== browser) return null;
      tx.delete(key); // consume before any network operation, even when the subsequent exchange fails
      return row.expires > Date.now() ? row : null;
    });
    if (!pending || q.has("error")) return deny();
    const code = one(q, "code");
    return deadline(opts.timeoutMs ?? timeout, opts.signal ?? request.signal, async (signal) => {
      const res = await postOnce(options, {
        operation: "token", url: issuer + "/oauth2/token", authorization: basicAuth(clientId, clientSecret),
        body: new URLSearchParams({ grant_type: "authorization_code", redirect_uri: redirectUri, code,
          code_verifier: pending.verifier }).toString(),
        signal, timeoutMs: opts.timeoutMs, traceparent: opts.traceparent,
      });
      if (res.status !== 200) {
        if (res.status === 429 || res.status >= 500) throw new AdmetosError(res.status === 429 ? "rate_limited" : "unavailable", true, res.status, res.retryAfterMs);
        return deny();
      }
      try {
        const tokens = Tokens.parse(res.data);
        // A successful authorization code exchange must agree with the
        // approved scope set. The signed access claim is checked below too.
        if (tokens.scope !== undefined) {
          const declared = new Set(tokens.scope.split(" "));
          if (declared.size !== scopes.length || scopes.some((name) => !declared.has(name))) return deny();
        }
        const access = await verifier.verifyAccessToken(tokens.access_token, scopes);
        const { payload, protectedHeader } = await jwtVerify(tokens.id_token, verificationKeys(jwks), {
          issuer, audience: clientId, algorithms: ["ES256"], clockTolerance: 30,
          requiredClaims: ["iat", "exp", "sub", "nonce", "org"],
        });
        const identity = IdTokenClaims.parse(payload);
        if (web) {
          // The session remembers one signing key for local retirement checks.
          // Restart during a rotation that straddles the two signatures.
          const header = decodeProtectedHeader(tokens.access_token);
          if (header.alg !== "ES256" || !header.kid || header.kid !== protectedHeader.kid ||
              !access.sid || access.sid !== identity.sid) return deny();
        }
        const now = Math.floor(Date.now() / 1000);
        if ((protectedHeader.typ !== undefined && protectedHeader.typ.toLowerCase() !== "jwt") ||
            (payload.azp !== undefined && payload.azp !== clientId) ||
            (Array.isArray(identity.aud) && identity.aud.length !== 1) ||
            !appAccessAudience(access, id, issuer) ||
            [access, identity].some((t) => t.exp <= now || t.iat > now + 30 || t.exp <= t.iat) ||
            identity.nonce !== pending.nonce || identity.sub !== access.sub || access.act ||
            access.client_id !== clientId || access.app !== id || !MemberRole.safeParse(access.org.role).success ||
            (identity.sid && identity.sid !== access.sid) || canonicalJson(identity.org) !== canonicalJson(access.org) ||
            (pending.expectedOrgId && access.org.id !== pending.expectedOrgId) ||
            (identity.email && identity.email_verified !== true) ||
            access.scope.split(/\s+/).filter(Boolean).some((s) => !(scopes as string[]).includes(s)) ||
            (tokens.refresh_token && !scopes.includes("offline_access"))) return deny();
        if (payload.at_hash !== undefined) {
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tokens.access_token));
          if (payload.at_hash !== base64url.encode(new Uint8Array(digest, 0, 16))) return deny();
        }
        assertKeyActive(jwks, protectedHeader.kid);
        assertKeyActive(jwks, decodeProtectedHeader(tokens.access_token).kid);
        signal.throwIfAborted();
        return Object.freeze({
          identity: freezeJson(identity), access: freezeJson(access),
          credentials: () => ({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token }),
        });
      } catch { return deny(); }
    });
  }

  return { begin, finish, nextExpiry, clearExpired, clearCookie: cookie("", 0), forget: verifier.forget, verifyLogoutToken: verifier.verifyLogoutToken };
}
