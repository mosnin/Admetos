import { base64url, decodeJwt, decodeProtectedHeader } from "jose";
import { argumentsHash, formatUrn, stableHash, type LogoutTokenClaims } from "@admetos/contracts";
import { timingSafeEqual } from "./compare.js";
import { homeName, homeOf } from "./geometry.js";
import { SECURITY_HEADERS } from "./headers.js";
import { storeKey } from "./storage.js";
import { AdmetosError, readBody, serviceBase } from "./transport.js";

/** The exact names Accounts and the registered product have in common, across workspaces. */
export interface WebSessionAddress {
  appId: string;
  issuer: string;
  clientId: string;
  subject: string;
  sessionId: string;
}

export function identifier(id: unknown): id is string {
  return typeof id === "string" && id.length >= 1 && id.length <= 200 && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(id);
}

export function endKey({ appId, issuer, clientId, subject, sessionId }: WebSessionAddress) {
  if (![clientId, subject, sessionId].every(identifier)) throw new TypeError("Invalid web session address");
  return storeKey("web-end", appId, serviceBase(issuer), clientId, subject, sessionId);
}

/** Private web namespace only. Many exact session groups can share this 24-bit coordinate. */
export function webSessionHome(address: WebSessionAddress): string {
  const { appId } = address;
  return homeName(homeOf(appId, formatUrn(appId, "web_session", stableHash(endKey(address)))));
}

export function pendingHome(appId: string, state: string) {
  return homeName(homeOf(appId, formatUrn(appId, "web_pending", state)));
}

export const headers = { ...SECURITY_HEADERS, "cache-control": "no-store" };
const handlePattern = /^adm_web1_([0-9a-f]{6})_[A-Za-z0-9_-]{43}$/;

export function webBinding(appId: string, issuer: string, clientId: string, redirectUri: string, returnTo: string) {
  const origin = new URL(redirectUri).origin;
  const name = "__Host-admetos-" + appId + "-session";
  const id = [appId, issuer, clientId, redirectUri];

  function check(request: Request, method: "GET" | "POST") {
    if (request.signal.aborted) throw new AdmetosError("aborted");
    const site = request.headers.get("sec-fetch-site");
    if (request.method !== method || new URL(request.url).origin !== origin ||
        (method === "POST" && (request.headers.get("origin") !== origin || (site !== null && site !== "same-origin")))) {
      throw new AdmetosError("forbidden");
    }
  }

  // Do not store a browser credential, or let a leaked lookup digest serve as a form token.
  async function reference(value: string) {
    const match = handlePattern.exec(value);
    if (!match) throw new AdmetosError("unauthenticated");
    const digest = await argumentsHash(["admetos.web.session.v1", ...id, value]);
    const csrf = "adm_form1_" + (await argumentsHash(["admetos.web.csrf.v1", ...id, value])).slice(7);
    return { home: "v1/" + match[1], key: storeKey("web-session", ...id, digest), csrf };
  }

  async function lookup(request: Request) {
    const pairs = (request.headers.get("cookie") ?? "").split(";").map(s => s.trim()).filter(s => s.startsWith(name + "="));
    if (pairs.length === 0) return null;
    if (pairs.length !== 1) throw new AdmetosError("unauthenticated");
    return reference(pairs[0]!.slice(name.length + 1));
  }

  async function form(request: Request, csrf: string) {
    check(request, "POST");
    const ref = await lookup(request);
    if (ref && (typeof csrf !== "string" || !timingSafeEqual(ref.csrf, csrf))) throw new AdmetosError("forbidden");
    return ref;
  }

  async function create(home: string) {
    const value = "adm_web1_" + home.slice(3) + "_" + base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
    return { value, ...await reference(value) };
  }

  function redirect(clearPending: string, value = "", age = 0) {
    const out = new Response(null, { status: 303, headers: { ...headers, location: returnTo } });
    out.headers.append("set-cookie", clearPending);
    out.headers.append("set-cookie", name + "=" + value + "; Max-Age=" + age + "; Path=/; Secure; HttpOnly; SameSite=Lax");
    return out;
  }

  return { check, lookup, form, create, redirect };
}

/** Accounts' narrower OIDC Back-Channel Logout 1.0 profile. The JWT verifier checks signature,
 * issuer, audience, token type, age, event and nonce absence before the extra constraints here. */
export async function logoutNotice(request: Request, signal: AbortSignal, clientId: string,
  verify: (token: string) => Promise<LogoutTokenClaims>) {
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/x-www-form-urlencoded(?:\s*;\s*charset=(?:"utf-8"|utf-8))?$/i.test(type)) return null;
  const form = new URLSearchParams(await readBody(request, 24 * 1024, signal));
  const token = form.get("logout_token");
  if (!token || token.length > 16_384 || form.size !== 1) return null;
  const { aud, iat, jti, sid, sub } = await verify(token);
  const { exp } = decodeJwt(token);
  const now = Math.floor(Date.now() / 1000);
  if (decodeProtectedHeader(token).alg !== "ES256" || aud !== clientId || !identifier(sid) || !identifier(sub) ||
      !jti || iat > now + 30 || exp === undefined || !Number.isSafeInteger(exp) ||
      exp <= now || exp <= iat || exp > iat + 120) return null;
  return { subject: sub, sessionId: sid };
}
