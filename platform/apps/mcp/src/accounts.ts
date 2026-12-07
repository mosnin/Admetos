import { exchangeToken, TokenRequestError } from "@admetos/sdk/auth";
import type { Accounts, CatalogApp } from "./gateway.js";

/**
 * Accounts over HTTP. The caller's gateway token goes only here, to its
 * issuer: as the bearer of the catalog, and as the RFC 8693 subject token,
 * with the gateway's own client credentials, of each exchange.
 */
export function httpAccounts(opts: { issuer: string; clientId: string; clientSecret: string; fetch?: typeof fetch }): Accounts {
  const doFetch = opts.fetch ?? fetch;
  return {
    async catalog(callerToken, signal) {
      const res = await doFetch(`${opts.issuer}/mcp/apps`, { headers: { authorization: `Bearer ${callerToken}`, accept: "application/json" }, redirect: "manual", signal });
      if (!res.ok) throw new TokenRequestError(res.status === 401 ? "invalid_token" : `http_${res.status}`, "Accounts refused the catalog");
      const body = (await res.json()) as { apps?: unknown };
      return (Array.isArray(body.apps) ? body.apps : []).filter(isCatalogApp);
    },
    exchange(callerToken, appId, signal) {
      return exchangeToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, subjectToken: callerToken, appId, fetch: doFetch, signal });
    },
  };
}

function isCatalogApp(v: unknown): v is CatalogApp {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  return (
    typeof a.id === "string" &&
    typeof a.name === "string" &&
    typeof a.mcp === "string" &&
    a.mcp.startsWith("https://") &&
    Array.isArray(a.scopes) &&
    a.scopes.every((s) => typeof s === "string")
  );
}
