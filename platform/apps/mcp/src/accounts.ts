import { ACCESS_TOKEN_TYPE, EVENTS_AUDIENCE, MCP_ACCESS_KEY_GRANT, TOKEN_EXCHANGE_GRANT, ToolPolicyDeclaration } from "@admetos/contracts";
import { exchangeToken, TokenRequestError } from "@admetos/sdk/auth";
import type { Accounts, CatalogApp } from "./gateway.js";

/**
 * Accounts over HTTP. The caller's gateway token goes only here, to its
 * issuer: as the bearer of the catalog, and as the RFC 8693 subject token,
 * with the gateway's own client credentials, of each exchange.
 */
export function httpAccounts(opts: { issuer: string; clientId: string; clientSecret: string; fetch?: typeof fetch }): Accounts {
  const doFetch = opts.fetch ?? fetch;
  const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
  const basic = () => `Basic ${btoa(`${enc(opts.clientId)}:${enc(opts.clientSecret)}`)}`;
  return {
    async accessKeyToken(key, signal) {
      // A person's MCP access key (ADR 0059), traded on every request so every use is checked and audited.
      const res = await doFetch(`${opts.issuer}/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basic() },
        body: new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key }).toString(),
        redirect: "manual",
        signal,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok || typeof json.access_token !== "string") {
        throw new TokenRequestError(typeof json.error === "string" ? json.error : `http_${res.status}`, typeof json.error_description === "string" ? json.error_description : "Accounts refused the access key");
      }
      return { access_token: json.access_token };
    },
    async catalog(callerToken, signal, only) {
      const query = only === undefined ? "" : "?app=" + encodeURIComponent(only);
      const res = await doFetch(`${opts.issuer}/mcp/apps${query}`, { headers: { authorization: `Bearer ${callerToken}`, accept: "application/json" }, redirect: "manual", signal });
      if (!res.ok) throw new TokenRequestError(res.status === 401 ? "invalid_token" : `http_${res.status}`, "Accounts refused the catalog");
      const body = (await res.json()) as { apps?: unknown };
      return (Array.isArray(body.apps) ? body.apps : []).filter(isCatalogApp).filter((a) => only === undefined || a.id === only).map((a) => ({ ...a, tools: toolDeclarations((a as { tools?: unknown }).tools) }));
    },
    exchange(callerToken, appId, signal) {
      return exchangeToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, subjectToken: callerToken, appId, fetch: doFetch, signal });
    },
    async graphToken(callerToken, signal) {
      // The same exchange, for the event bus's audience: a read-only token for the caller's org's graph.
      const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
      const res = await doFetch(`${opts.issuer}/oauth2/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
          authorization: `Basic ${btoa(`${enc(opts.clientId)}:${enc(opts.clientSecret)}`)}`,
        },
        body: new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT, subject_token: callerToken, subject_token_type: ACCESS_TOKEN_TYPE, resource: EVENTS_AUDIENCE }).toString(),
        redirect: "manual",
        signal,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok || typeof json.access_token !== "string") {
        throw new TokenRequestError(typeof json.error === "string" ? json.error : `http_${res.status}`, typeof json.error_description === "string" ? json.error_description : "Accounts refused the graph token");
      }
      return { access_token: json.access_token };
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
