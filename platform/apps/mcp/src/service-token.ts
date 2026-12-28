import {
  ACCESS_TOKEN_TYPE, EXCHANGED_TOKEN_TTL_SECONDS, MCP_ACCESS_KEY_TOKEN_TTL_SECONDS, POLICY_SCOPE,
} from "@admetos/contracts";
import { TokenRequestError } from "@admetos/sdk/auth";
import { requestServiceJson } from "@admetos/sdk/http";

interface Credentials {
  issuer: string;
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
}

/** The gateway's three additional grants. Never persist arbitrary response fields. */
export async function gatewayGrant(opts: Credentials, form: URLSearchParams, kind: "policy" | "graph" | "key", signal: AbortSignal) {
  const { status, data } = await requestServiceJson({
    baseUrl: opts.issuer, path: ["oauth2", "token"], fetch: opts.fetch, signal,
    clientId: opts.clientId, clientSecret: opts.clientSecret, form, maxBytes: 64 * 1024,
  });
  if (status !== 200) {
    const refusal = ["invalid_request", "invalid_grant", "invalid_client", "invalid_scope", "invalid_target", "unauthorized_client"];
    throw new TokenRequestError(status >= 400 && status < 500 && typeof data.error === "string" && refusal.includes(data.error)
      ? data.error : "http_" + status);
  }
  const { access_token, token_type, expires_in, scope } = data;
  // RFC 6749 allows omission of an explicitly requested and unchanged scope.
  const granted = scope === undefined && kind === "policy" ? form.get("scope") : scope;
  if ("error" in data || "refresh_token" in data || "id_token" in data ||
      typeof access_token !== "string" || access_token.length > 32 * 1024 || !/^[\x21-\x7e]+$/.test(access_token) ||
      typeof token_type !== "string" || !/^Bearer$/i.test(token_type) ||
      typeof expires_in !== "number" || !Number.isSafeInteger(expires_in) || expires_in < 1 ||
      typeof granted !== "string" || !/^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/.test(granted) ||
      (kind === "policy" && granted !== POLICY_SCOPE) ||
      (kind === "graph" && (granted !== "events:read" || data.issued_token_type !== ACCESS_TOKEN_TYPE || expires_in > EXCHANGED_TOKEN_TTL_SECONDS)) ||
      (kind === "key" && expires_in > MCP_ACCESS_KEY_TOKEN_TTL_SECONDS)) {
    throw new TokenRequestError("invalid_response");
  }
  return { access_token, expires_in };
}
