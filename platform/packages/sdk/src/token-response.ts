import { ACCESS_TOKEN_TYPE, AGENT_TOKEN_GRANT, AGENT_TOKEN_TTL_SECONDS, EXCHANGED_TOKEN_TTL_SECONDS, PERSON_SCOPES, SCOPES, TOKEN_EXCHANGE_GRANT } from "@admetos/contracts";
import { AdmetosError } from "./http.js";
import { credential, privateJson } from "./private-json.js";
import { serviceBase } from "./request-base.js";

type Refusal = new (code: string) => Error;

/** Omission asks for the default grant. Explicitly empty or invalid input must never do that. */
export function requestedScopes(scopes: unknown, ErrorType: Refusal): string {
  if (!Array.isArray(scopes) || !scopes.length || scopes.length > 256 ||
      Array.from(scopes).some((name) => typeof name !== "string" || !Object.hasOwn(SCOPES, name))) {
    throw new ErrorType("invalid_scope");
  }
  return scopes.join(" ");
}

export function withinRequest(granted: string | undefined, requested: string | null) {
  if (granted === undefined || requested === null) return true;
  const ceiling = new Set(requested.split(" "));
  return granted.split(" ").every((part) => ceiling.has(part));
}

export function validAgentScopes(scope: string) {
  return scope.split(" ").every((name) =>
    Object.hasOwn(SCOPES, name) && !(PERSON_SCOPES as readonly string[]).includes(name));
}

// A remote description, error URI or arbitrary extension code can contain
// credential material. Only these stable classifications reach the caller.
const codes = new Set([
  "access_denied", "authorization_pending", "expired_token", "invalid_client", "invalid_grant",
  "invalid_request", "invalid_scope", "invalid_target", "invalid_token", "server_error",
  "slow_down", "temporarily_unavailable", "unauthorized_client", "unsupported_grant_type",
  "unsupported_token_type", "insufficient_scope", "invalid_resource",
]);

export function oauthError(status: number, data: Record<string, unknown>) {
  return status >= 400 && status < 500 && typeof data.error === "string" && codes.has(data.error)
    ? data.error : status >= 400 ? "http_" + status : "invalid_response";
}

export function issuerAddress(issuer: string, ErrorType: Refusal) {
  try {
    return serviceBase(issuer);
  } catch {
    throw new ErrorType("invalid_issuer");
  }
}

export async function oauthJson(ErrorType: Refusal, fetcher: typeof fetch, url: string, init: RequestInit) {
  try {
    return await privateJson(fetcher, url, init, 64 * 1024);
  } catch (error) {
    throw new ErrorType(error instanceof AdmetosError ? error.code : "unavailable");
  }
}

/** Validate the complete public success shape before code ever handles a credential. */
export function tokenResult(data: Record<string, unknown>, grant: string, device = false) {
  if (Object.hasOwn(data, "error") || !credential(data.access_token) ||
      typeof data.token_type !== "string" || !/^Bearer$/i.test(data.token_type) ||
      typeof data.expires_in !== "number" || !Number.isSafeInteger(data.expires_in) || data.expires_in < 1 ||
      data.expires_in > Math.floor(Number.MAX_SAFE_INTEGER / 1000)) return false;
  if (grant === AGENT_TOKEN_GRANT && data.expires_in > AGENT_TOKEN_TTL_SECONDS) return false;
  if (grant === TOKEN_EXCHANGE_GRANT &&
      (data.issued_token_type !== ACCESS_TOKEN_TYPE || data.expires_in > EXCHANGED_TOKEN_TTL_SECONDS)) return false;
  if ((!device || data.scope !== undefined) &&
      (typeof data.scope !== "string" || !/^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/.test(data.scope))) return false;
  if (grant === AGENT_TOKEN_GRANT && (typeof data.scope !== "string" || !validAgentScopes(data.scope))) return false;
  if (data.id_token !== undefined && (!device || !credential(data.id_token))) return false;
  if (data.refresh_token !== undefined && (!(device || grant === "refresh_token") || !credential(data.refresh_token))) return false;
  // Return only documented fields. In particular, do not retain extension
  // data supplied by an intermediary in a persisted credential record.
  return {
    access_token: data.access_token, token_type: data.token_type, expires_in: data.expires_in,
    ...(typeof data.scope === "string" ? { scope: data.scope } : {}),
    ...(data.refresh_token !== undefined ? { refresh_token: data.refresh_token } : {}),
    ...(data.id_token !== undefined ? { id_token: data.id_token } : {}),
    ...(grant === TOKEN_EXCHANGE_GRANT ? { issued_token_type: ACCESS_TOKEN_TYPE } : {}),
  };
}
