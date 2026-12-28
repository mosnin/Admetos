import { ACCESS_TOKEN_TYPE, EVENTS_AUDIENCE, MCP_ACCESS_KEY_GRANT, TOKEN_EXCHANGE_GRANT, ToolPolicyDeclaration } from "@admetos/contracts";
import { exchangeToken, TokenRequestError } from "@admetos/sdk/auth";
import { requestServiceJson } from "@admetos/sdk/http";
import { gatewayGrant } from "./service-token.js";
import type { Accounts, CatalogApp } from "./gateway.js";

/**
 * Accounts over HTTP. The caller's gateway token goes only here, to its
 * issuer: as the bearer of the catalog, and as the RFC 8693 subject token,
 * with the gateway's own client credentials, of each exchange.
 */
export function httpAccounts(opts: { issuer: string; clientId: string; clientSecret: string; fetch?: typeof fetch }): Accounts {
  const doFetch = opts.fetch ?? fetch;
  return {
    async accessKeyToken(key, signal) {
      // Trade on every request so every use is checked and audited (ADR 0059).
      const form = new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key });
      const { access_token } = await gatewayGrant(opts, form, "key", signal);
      return { access_token };
    },
    async catalog(callerToken, signal, only, expected) {
      const { status, data } = await requestServiceJson({
        baseUrl: opts.issuer, path: ["mcp", "apps"], bearer: callerToken, fetch: doFetch,
        ...(only === undefined ? {} : { query: new URLSearchParams({ app: only }) }),
        signal, maxBytes: 4 * 1024 * 1024,
      });
      if (status !== 200) throw new TokenRequestError(status === 401 ? "invalid_token" : `http_${status}`);
      const org = data.org as { id?: unknown; slug?: unknown } | undefined;
      if ("error" in data || !Array.isArray(data.apps) || org?.id !== expected.id || org?.slug !== expected.slug) {
        throw new TokenRequestError("invalid_response");
      }
      const apps = data.apps.filter(isCatalogApp).filter(a => only === undefined || a.id === only);
      if (new Set(apps.map(a => a.id)).size !== apps.length) throw new TokenRequestError("invalid_response");
      return apps.map(a => ({
        id: a.id, name: a.name, mcp: a.mcp, scopes: a.scopes, tools: toolDeclarations((a as { tools?: unknown }).tools),
      }));
    },
    exchange(callerToken, appId, signal) {
      return exchangeToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, subjectToken: callerToken, appId, fetch: doFetch, signal });
    },
    async graphToken(callerToken, signal) {
      const form = new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT, subject_token: callerToken,
        subject_token_type: ACCESS_TOKEN_TYPE, resource: EVENTS_AUDIENCE,
      });
      const { access_token } = await gatewayGrant(opts, form, "graph", signal);
      return { access_token };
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

/**
 * The manifest's tool declarations as Accounts sent them. One that does not
 * parse is dropped, so its tool counts as undeclared: the strictest reading.
 */
function toolDeclarations(raw: unknown): ToolPolicyDeclaration[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((t) => {
    const parsed = ToolPolicyDeclaration.safeParse(t);
    return parsed.success ? [parsed.data] : [];
  });
}
