import type { DirectConnector, DirectCredential, DirectExecuteInput } from "@admetos/contracts";
import { DirectUnavailable, directFetch, etagOf, form, ifMatch, jsonOf, outcome, seg } from "./direct-http.js";

/**
 * The Cloudflare connector (ADR 0045): the only file that knows Cloudflare's
 * API. A connection is one person's consent to the Admetos OAuth client
 * (authorization code with PKCE S256), for one Cloudflare account. The
 * access token, and the refresh token when Cloudflare issues one, are sealed
 * by the service; a token about to expire is renewed before the call and
 * handed back to be sealed again.
 */
export interface CloudflareOptions {
  clientId: string;
  clientSecret: string;
  /** The OAuth scopes, as Cloudflare names them (`GET /client/v4/oauth/scopes`). Set by the operator, not in code. */
  scopes: readonly string[];
  authorizeUrl?: string;
  tokenUrl?: string;
  revokeUrl?: string;
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

interface Spec {
  method: "GET" | "POST" | "DELETE";
  path: string;
  query?: Record<string, string | undefined>;
  body?: Record<string, unknown>;
}

export function cloudflareSpec(tool: string, a: Record<string, unknown>): Spec | undefined {
  switch (tool) {
    case "cloudflare_list_accounts":
      return { method: "GET", path: "/accounts" };
    case "cloudflare_list_zones":
      return { method: "GET", path: "/zones", query: { "account.id": a.account_id as string | undefined } };
    case "cloudflare_list_dns_records":
      return { method: "GET", path: `/zones/${seg(a.zone_id)}/dns_records` };
    case "cloudflare_create_dns_record":
      return {
        method: "POST",
        path: `/zones/${seg(a.zone_id)}/dns_records`,
        body: { type: a.type, name: a.name, content: a.content, ...(a.ttl !== undefined ? { ttl: a.ttl } : {}), ...(a.proxied !== undefined ? { proxied: a.proxied } : {}) },
      };
    case "cloudflare_get_dns_record":
      return { method: "GET", path: `/zones/${seg(a.zone_id)}/dns_records/${seg(a.record_id)}` };
    case "cloudflare_delete_dns_record":
      return { method: "DELETE", path: `/zones/${seg(a.zone_id)}/dns_records/${seg(a.record_id)}` };
    case "cloudflare_purge_cache": {
      const files = Array.isArray(a.files) && a.files.length ? a.files : undefined;
      if (!files && a.purge_everything !== true) return undefined;
      return { method: "POST", path: `/zones/${seg(a.zone_id)}/purge_cache`, body: files ? { files } : { purge_everything: true } };
    }
    case "cloudflare_list_workers":
      return { method: "GET", path: `/accounts/${seg(a.account_id)}/workers/scripts` };
  }
  return undefined;
}

const RENEW_MARGIN_MS = 60_000;

export function cloudflareConnector(opts: CloudflareOptions): DirectConnector {
  const authorize = opts.authorizeUrl ?? "https://dash.cloudflare.com/oauth2/auth";
  const tokenUrl = opts.tokenUrl ?? "https://dash.cloudflare.com/oauth2/token";
  const revokeUrl = opts.revokeUrl ?? "https://dash.cloudflare.com/oauth2/revoke";
  const api = (opts.apiBase ?? "https://api.cloudflare.com/client/v4").replace(/\/$/, "");
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;

  async function token(body: Record<string, string | undefined>, signal?: AbortSignal): Promise<DirectCredential | "denied" | "unavailable"> {
    const res = await directFetch(doFetch, tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: form({ ...body, client_id: opts.clientId, client_secret: opts.clientSecret }),
      signal,
    });
    const t = (await jsonOf(res)) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null;
    if (res.status >= 500) return "unavailable";
    if (!res.ok || typeof t?.access_token !== "string") return "denied";
    return {
      token: t.access_token,
      ...(typeof t.refresh_token === "string" ? { refreshToken: t.refresh_token } : {}),
      ...(typeof t.expires_in === "number" && t.expires_in > 0 ? { expiresAt: now() + t.expires_in * 1000 } : {}),
    };
  }

  return {
    toolkit: "cloudflare",
    begin({ state, codeChallenge, redirectUri }) {
      const url = new URL(authorize);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", opts.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("scope", opts.scopes.join(" "));
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      return url.toString();
    },
    async complete(input, signal) {
      const p = input.params;
      if (p.error) return { kind: "refused", reason: "denied" };
      if (!p.code || p.code.length > 2048) return { kind: "refused", reason: "invalid_request" };
      try {
        const cred = await token({ grant_type: "authorization_code", code: p.code, redirect_uri: input.redirectUri, code_verifier: input.codeVerifier }, signal);
        if (cred === "unavailable") return { kind: "refused", reason: "provider_unavailable" };
        if (cred === "denied") return { kind: "refused", reason: "denied" };
        const res = await directFetch(doFetch, `${api}/accounts?per_page=50`, { method: "GET", headers: { authorization: `Bearer ${cred.token}`, accept: "application/json" }, signal });
        const data = (await jsonOf(res)) as { result?: { id?: unknown; name?: unknown }[] } | null;
        const account = data?.result?.find((a) => typeof a.id === "string" && /^[0-9a-f]{32}$/.test(a.id));
        if (!res.ok || !account) return { kind: "refused", reason: res.status >= 500 ? "provider_unavailable" : "provider_error" };
        const label = typeof account.name === "string" ? account.name.slice(0, 80) : "Cloudflare account";
        return { kind: "linked", externalId: account.id as string, scope: account.id as string, label, credential: cred };
      } catch (err) {
        if (err instanceof DirectUnavailable) return { kind: "refused", reason: "provider_unavailable" };
        throw err;
      }
    },
    async execute(input: DirectExecuteInput, signal) {
      const spec = cloudflareSpec(input.tool, input.arguments);
      if (!spec) return { ok: false, error: "invalid_arguments" };
      let cred = input.link.credential;
      if (!cred) return { ok: false, error: "not_connected" };
      let renewed: DirectCredential | undefined;
      try {
        if (cred.expiresAt !== undefined && cred.expiresAt - RENEW_MARGIN_MS < now()) {
          if (!cred.refreshToken) return { ok: false, error: "not_connected" };
          const next = await token({ grant_type: "refresh_token", refresh_token: cred.refreshToken }, signal);
          if (next === "unavailable") return { ok: false, error: "provider_unavailable" };
          if (next === "denied") return { ok: false, error: "not_connected" };
          // Cloudflare may not rotate the refresh token; keep the one we hold then.
          renewed = { ...next, ...(next.refreshToken ? {} : { refreshToken: cred.refreshToken }) };
          cred = renewed;
        }
        const url = new URL(`${api}${spec.path}`);
        for (const [k, v] of Object.entries(spec.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
        const res = await directFetch(doFetch, url.toString(), {
          method: spec.method,
          headers: { authorization: `Bearer ${cred.token}`, accept: "application/json", ...(spec.body ? { "content-type": "application/json" } : {}), ...ifMatch(spec.method, input.ifMatch) },
          ...(spec.body ? { body: JSON.stringify(spec.body) } : {}),
          signal,
        });
        const body = (await jsonOf(res)) as { result?: unknown } | null;
        return { ...outcome(res, body?.result ?? null), ...etagOf(spec.method, res), ...(renewed ? { credential: renewed } : {}) };
      } catch (err) {
        if (err instanceof DirectUnavailable) return { ok: false, error: "provider_unavailable", ...(renewed ? { credential: renewed } : {}) };
        throw err;
      }
    },
    async remove(link, signal) {
      const cred = link.credential;
      if (!cred) return;
      const res = await directFetch(doFetch, revokeUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form({ token: cred.refreshToken ?? cred.token, client_id: opts.clientId, client_secret: opts.clientSecret }),
        signal,
      });
      if (res.status >= 500) throw new DirectUnavailable(`revoking answered ${res.status}`);
    },
  };
}
