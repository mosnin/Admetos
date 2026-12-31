import { MANIFEST_WELL_KNOWN_PATH, type AppManifest } from "@admetos/contracts";
import { MANIFEST_DOCUMENT_BYTES, parseManifestDocument } from "@admetos/sdk/manifest";
import { AdmetosError, PRIVATE_FETCH, readUtf8 } from "@admetos/sdk/http";
import type { ManifestSummary } from "./pages.js";
import { checkResolvedEndpoint, checkWebhookEndpoint, dohResolver, type Resolver } from "@admetos/sdk/ssrf";

/**
 * Fetching an app's manifest for an operator (`/operator/apps`, app.ts).
 * The origin is typed by a person but the bytes come from whoever answers
 * there, so the fetch is treated like a webhook delivery: https on the default
 * port, a public name that resolves only to public addresses, no redirects,
 * and bounded in time and size. The manifest is then checked like any other.
 */

/** How Accounts reaches the network for a manifest: fetch, and DNS for the SSRF check. */
export interface ManifestFetcher {
  fetch: typeof fetch;
  resolve: Resolver;
}

export function defaultManifestFetcher(): ManifestFetcher {
  const f: typeof fetch = (input, init) => fetch(input, init);
  return { fetch: f, resolve: dohResolver(f) };
}

export const MANIFEST_MAX_BYTES = MANIFEST_DOCUMENT_BYTES;
export const MANIFEST_TIMEOUT_MS = 5_000;

export type FetchedManifest = { ok: true; url: string; json: unknown } | { ok: false; problem: string };

/** GET `<origin>/.well-known/admetos-app.json`, refusing anything but a small JSON answer from a public https host. */
export async function fetchManifestFrom(origin: string, net: ManifestFetcher): Promise<FetchedManifest> {
  let base: URL;
  try {
    base = new URL(origin.trim());
  } catch {
    return { ok: false, problem: "origin is not a URL" };
  }
  if (base.protocol !== "https:") return { ok: false, problem: "origin must be https" };
  if (base.username || base.password) return { ok: false, problem: "origin must not carry credentials" };
  const target = new URL(MANIFEST_WELL_KNOWN_PATH, base.origin);
  const fixed = checkWebhookEndpoint(target.toString());
  if (!fixed.ok) return { ok: false, problem: fixed.reason.replace(/^endpoint/, "origin") };
  if (target.port) return { ok: false, problem: "origin must use the default port" };
  const resolved = await checkResolvedEndpoint(target, net.resolve);
  if (!resolved.ok) return { ok: false, problem: resolved.reason.replace(/^endpoint/, "origin") };

  const signal = AbortSignal.timeout(MANIFEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await net.fetch(target.toString(), {
      ...PRIVATE_FETCH, headers: { accept: "application/json" }, signal,
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, problem: timedOut ? `${target} did not answer in time` : `${target} could not be reached` };
  }
  if (res.redirected || res.type === "opaqueredirect" || (res.url && res.url !== target.href) ||
      (res.status >= 300 && res.status < 400)) {
    void res.body?.cancel().catch(() => {});
    return { ok: false, problem: `${target} redirects; redirects are not followed` };
  }
  if (res.status !== 200) {
    void res.body?.cancel().catch(() => {});
    return { ok: false, problem: `${target} returned ${res.status}` };
  }
  try {
    const text = await readUtf8(res, MANIFEST_MAX_BYTES, signal);
    return { ok: true, url: target.toString(), json: parseManifestDocument(text) };
  } catch (error) {
    if (error instanceof AdmetosError && error.code === "payload_too_large") {
      return { ok: false, problem: `${target} is larger than ${MANIFEST_MAX_BYTES / 1024} KB` };
    }
    return { ok: false, problem: signal.aborted ? `${target} did not answer in time` : `${target} is not JSON or contains ambiguous fields` };
  }
}

/** The body as text, or undefined once it passes `max` bytes (declared or read). */
export async function readCapped(res: Pick<Response, "headers" | "body">, max: number): Promise<string | undefined> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > max) {
    await res.body?.cancel();
    return undefined;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return undefined;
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

/** What the review page shows of a valid manifest. */
export function manifestSummary(m: AppManifest): ManifestSummary {
  return {
    id: m.id,
    name: m.name,
    homepage: m.homepage,
    firstParty: m.publisher.firstParty,
    redirectUris: m.auth.redirectUris,
    nativeRedirectUris: m.auth.native?.redirectUris ?? [],
    ...(m.auth.backchannelLogoutUri ? { backchannelLogoutUri: m.auth.backchannelLogoutUri } : {}),
    scopes: m.auth.scopes,
    agentScopes: m.auth.agents?.scopes ?? [],
    ...(m.mcp ? { mcpUrl: m.mcp.url } : {}),
    publishes: m.events.publishes.map((p) => p.type),
    subscribes: [
      ...m.events.subscribes.map((s) => `${s.filter} ${s.endpoint}`),
      ...(m.events.consumes ?? []).map(filter => `${filter} (no webhook endpoint declared)`),
    ],
    objects: m.objects.map((o) => `${o.kind} is ${o.is} ${o.url}`),
  };
}
