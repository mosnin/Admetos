import { ACCESS_TOKEN_TYPE, AppId, Sha256Ref, EVENTS_AUDIENCE, MCP_ACCESS_KEY_GRANT, TOKEN_EXCHANGE_GRANT, ToolPolicyDeclaration } from "@admetos/contracts";
import { exchangeToken, TokenRequestError } from "@admetos/sdk/auth";
import { requestServiceJson } from "@admetos/sdk/http";
import { checkWebhookEndpoint } from "@admetos/sdk/ssrf";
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
      if (!data.apps.every(isCatalogApp) || new Set(data.apps.map(a => a.id)).size !== data.apps.length) {
        throw new TokenRequestError("invalid_response");
      }
      const apps = data.apps.filter(a => only === undefined || a.id === only);
      return apps.map(a => ({
        id: a.id, name: a.name, mcp: a.mcp, scopes: a.scopes,
        catalogBinding: a.catalogBinding, installationBinding: a.installationBinding, tools: toolDeclarations((a as { tools?: unknown }).tools),
      }));
    },
    async exchange(callerToken, appId, signal, entry) {
      if (!entry || entry.id !== appId || !Sha256Ref.safeParse(entry.catalogBinding).success) throw new TokenRequestError("invalid_request");
      const tokens = await exchangeToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret,
        subjectToken: callerToken, appId, catalogBinding: entry.catalogBinding, fetch: doFetch, signal });
      const granted = new Set(tokens.scope.split(" "));
      if (granted.size !== new Set(entry.scopes).size || !entry.scopes.every(s => granted.has(s))) throw new TokenRequestError("invalid_response");
      return tokens;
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
    AppId.safeParse(a.id).success &&
    Sha256Ref.safeParse(a.catalogBinding).success &&
    Sha256Ref.safeParse(a.installationBinding).success &&
    typeof a.name === "string" &&
    typeof a.mcp === "string" &&
    checkWebhookEndpoint(a.mcp).ok &&
    Array.isArray(a.scopes) && a.scopes.length > 0 &&
    a.scopes.every((s) => typeof s === "string" && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(s))
  );
}

/**
 * The manifest's tool declarations as Accounts sent them. One that does not
 * parse is dropped, so its tool counts as undeclared: the strictest reading.
 */
function toolDeclarations(raw: unknown): ToolPolicyDeclaration[] {
  if (!Array.isArray(raw)) return [];
  const names = new Set<string>();
  return raw.flatMap((t) => {
    if (typeof t?.name === "string") {
      if (names.has(t.name)) throw new TokenRequestError("invalid_response");
      names.add(t.name);
    }
    const parsed = ToolPolicyDeclaration.safeParse(t);
    return parsed.success ? [parsed.data] : [];
  });
}
