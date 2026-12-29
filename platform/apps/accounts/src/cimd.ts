import { APIError } from "better-auth/api";
import type { GenericEndpointContext } from "better-auth";
import type { ClientDiscovery, OAuthOptions, Scope, SchemaClient } from "@better-auth/oauth-provider";
import { isForbiddenCimdClientMetadataField, registerClientMetadataDocument } from "@better-auth/oauth-provider/internal";
import { sql } from "kysely";
import { EndpointRefused, dohResolver, guardedFetch, workersConnect, type Resolver } from "@admetos/sdk/ssrf";
import type { Sql } from "./limits.js";

/**
 * Client ID metadata documents (ADR 0058, decision 9): an MCP client names
 * itself by an https URL, and Accounts reads who it is from that URL instead
 * of asking it to register. ChatGPT's connector platform signs in this way.
 *
 * The URL is someone else's say-so, fetched server side before anyone has
 * signed in, so every fetch goes through `guardedFetch` (https only, every
 * address the name resolves to public, redirects refused), with a deadline
 * and a size cap. The document must name itself: its `client_id` equals the
 * URL it was read from. As with dynamic registration, a document chooses
 * only a name and redirect URIs: the client is public, PKCE only, holds
 * `MCP_CLIENT_SCOPES` and is linked to the gateway's audience alone (the
 * provider's registration defaults).
 *
 * Documents are cached by ETag in `clientMetadataCache` (migration 0014):
 * fresh for the document's `max-age` (5 minutes to a day, an hour without
 * one), then revalidated with `If-None-Match`. A document that cannot be read
 * leaves a client already known usable for a day after its last good read;
 * a new one fails closed.
 */

export const CIMD_DISCOVERY_ID = "cimd";
export const CIMD_MAX_BYTES = 5 * 1024;
export const CIMD_TIMEOUT_MS = 5_000;
const MIN_FRESH_SECONDS = 300;
const MAX_FRESH_SECONDS = 86_400;
const DEFAULT_FRESH_SECONDS = 3_600;
/** How long after its last good read a known client survives a document that cannot be read. */
const STALE_GRACE_SECONDS = 86_400;

/** The transport and resolver a metadata document is fetched with. */
export interface ClientMetadataFetcher {
  fetch: typeof fetch;
  resolve: Resolver;
}

/** The Worker's own fetch, resolving names over DNS-over-HTTPS. */
export function defaultClientMetadataFetcher(): ClientMetadataFetcher {
  const f: typeof fetch = (input, init) => fetch(input, init);
  return { fetch: f, resolve: dohResolver(f) };
}

/** A client id that is a metadata document's URL: https, a path, no query credentials, fragment or dot segments. */
export function isMetadataClientId(clientId: string): boolean {
  if (!clientId.startsWith("https://") || clientId.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash || clientId.includes("#")) return false;
  if (url.pathname === "/" || /(^|\/)\.\.?(\/|$)/.test(url.pathname)) return false;
  return url.href === clientId;
}

function refused(description: string): APIError {
  return new APIError("BAD_REQUEST", { error: "invalid_client", error_description: description });
}

/** The body, refusing past `max` bytes without reading further. */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > max) throw refused("the client metadata document is too large");
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw refused("the client metadata document is too large");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

function freshSeconds(cacheControl: string | null): number {
  const m = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl ?? "");
  const asked = m ? Number(m[1]) : DEFAULT_FRESH_SECONDS;
  return Math.min(MAX_FRESH_SECONDS, Math.max(MIN_FRESH_SECONDS, asked));
}

/** A document's own fields reduced to what a client may choose here, or why it is refused. */
export function metadataFromDocument(raw: unknown, clientId: string): Record<string, unknown> | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "the client metadata document is not a JSON object";
  const doc = raw as Record<string, unknown>;
  if (doc.client_id !== clientId) return "the client metadata document's client_id is not the URL it was read from";
  for (const field of Object.keys(doc)) if (isForbiddenCimdClientMetadataField(field)) return `the client metadata document may not set ${field}`;
  const method = doc.token_endpoint_auth_method;
  // A document can offer several methods and keep its legacy preference
  // for older servers. Accounts accepts only the public PKCE flow. Never
  // fall back to that preference when an explicit list excludes it.
  const offered = doc.token_endpoint_auth_methods_supported;
  const methods = offered === undefined ? [method === undefined ? "none" : method] : offered;
  const list = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((s) => typeof s === "string" && s.trim() === s && s.length > 0);
  if (!list(methods) || !methods.includes("none") || methods.some((m) => m.startsWith("client_secret")) ||
      (method !== undefined && (typeof method !== "string" || !methods.includes(method)))) {
    return "the document must offer none for a public PKCE client and cannot use a shared secret";
  }
  const grants = doc.grant_types === undefined ? ["authorization_code"] : doc.grant_types;
  const responses = doc.response_types === undefined ? ["code"] : doc.response_types;
  if (!list(grants) || !grants.includes("authorization_code") || !list(responses) || !responses.includes("code")) {
    return "the document must support the authorization code flow";
  }
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === "string" && u.length <= 2048)) {
    return "redirect_uris must list 1 to 10 URIs";
  }
  const name = typeof doc.client_name === "string" ? doc.client_name.trim().slice(0, 100) : "";
  return {
    client_id: clientId,
    client_name: name || new URL(clientId).hostname,
    redirect_uris: uris,
    token_endpoint_auth_method: "none",
    grant_types: grants.includes("refresh_token") ? ["authorization_code", "refresh_token"] : ["authorization_code"],
    response_types: ["code"],
  };
}

interface CacheRow {
  etag: string | null;
  fetchedAt: number;
  freshUntil: number;
}

/**
 * The provider's client discovery for metadata documents. `options` is read
 * lazily: it is the provider's own options object, which holds this discovery.
 */
export function clientMetadataDiscovery(db: Sql, fetcher: ClientMetadataFetcher, options: () => OAuthOptions<Scope[]>, now: () => number = Date.now): ClientDiscovery {
  const get = guardedFetch(fetcher.resolve, workersConnect(fetcher.fetch));
  return {
    id: CIMD_DISCOVERY_ID,
    matches: isMetadataClientId,
    discoveryMetadata: { client_id_metadata_document_supported: true },
    async resolve(ctx: GenericEndpointContext, clientId: string, existing: SchemaClient<Scope[]> | null) {
      // A client registered another way under the same id is never taken over.
      if (existing && existing.clientDiscoveryId !== CIMD_DISCOVERY_ID) return null;
      const t = now();
      const { rows } = await sql<CacheRow>`select "etag", "fetchedAt", "freshUntil" from "clientMetadataCache" where "clientId" = ${clientId}`.execute(db);
      const cached = rows[0];
      if (existing && cached && Number(cached.freshUntil) > t) return existing;

      const usable = existing && cached && Number(cached.fetchedAt) + STALE_GRACE_SECONDS * 1000 > t;
      let res: Response;
      try {
        res = await get(clientId, {
          headers: { accept: "application/json", ...(existing && cached?.etag ? { "if-none-match": cached.etag } : {}) },
          signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
        });
      } catch (err) {
        if (usable) return existing;
        throw refused(err instanceof EndpointRefused ? `the client metadata document cannot be fetched: ${err.message}` : "the client metadata document cannot be fetched");
      }
      const fresh = t + freshSeconds(res.headers.get("cache-control")) * 1000;
      if (res.status === 304 && existing && cached) {
        await sql`update "clientMetadataCache" set "fetchedAt" = ${t}, "freshUntil" = ${fresh} where "clientId" = ${clientId}`.execute(db);
        return existing;
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        if (usable && res.status >= 500) return existing;
        throw refused(`the client metadata document answered ${res.status}`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readCapped(res, CIMD_MAX_BYTES));
      } catch (err) {
        if (err instanceof APIError) throw err;
        throw refused("the client metadata document is not JSON");
      }
      const metadata = metadataFromDocument(parsed, clientId);
      if (typeof metadata === "string") throw refused(metadata);
      const result = await registerClientMetadataDocument(ctx, options(), {
        metadata: metadata as unknown as Parameters<typeof registerClientMetadataDocument>[2]["metadata"],
        clientId,
        clientDiscoveryId: CIMD_DISCOVERY_ID,
        ...(existing ? { existingClient: existing } : {}),
      });
      const etag = res.headers.get("etag");
      await sql`
        insert into "clientMetadataCache" ("clientId", "etag", "fetchedAt", "freshUntil") values (${clientId}, ${etag}, ${t}, ${fresh})
        on conflict ("clientId") do update set "etag" = excluded."etag", "fetchedAt" = excluded."fetchedAt", "freshUntil" = excluded."freshUntil"`.execute(db);
      return result.client;
    },
  };
}
