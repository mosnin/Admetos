import { strongEtag, type ProviderExecution } from "@admetos/contracts";

/** What every direct connector shares: a deadline on each call, no redirects, and provider text kept inside. */
export const DIRECT_DEADLINE_MS = 20_000;

export class DirectUnavailable extends Error {}

export async function directFetch(doFetch: typeof fetch, url: string, init: RequestInit & { signal?: AbortSignal | undefined }): Promise<Response> {
  const deadline = AbortSignal.timeout(DIRECT_DEADLINE_MS);
  try {
    return await doFetch(url, { ...init, redirect: "error", signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
  } catch {
    // The provider's own message stays here: it can name hosts and accounts.
    throw new DirectUnavailable(`${init.method ?? "GET"} ${new URL(url).pathname} did not answer`);
  }
}

export async function jsonOf(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** A platform's answer as a closed outcome. 401 and 403 mean the connection no longer reaches it, unless the platform says it is a rate limit. */
export function outcome(res: Response, data: unknown, rateLimited = false): ProviderExecution {
  if (res.ok) return { ok: true, data };
  // A write made conditional on a version tag, and the record had moved: nothing ran (ADR 0032).
  if (res.status === 412) return { ok: false, error: "precondition_failed" };
  if (rateLimited || res.status === 429 || res.status >= 500) return { ok: false, error: "provider_unavailable" };
  if (res.status === 401 || res.status === 403) return { ok: false, error: "not_connected" };
  if (res.status === 400 || res.status === 404 || res.status === 422) return { ok: false, error: "invalid_arguments" };
  return { ok: false, error: "provider_error" };
}

/**
 * The conditional-write header for a call (ADR 0032): `If-Match` with the
 * strong tag the gateway read, on a write only. A read is never made
 * conditional, and a weak or malformed tag is never sent.
 */
export function ifMatch(method: string, tag: string | undefined): Record<string, string> {
  const strong = strongEtag(tag);
  return method !== "GET" && strong ? { "if-match": strong } : {};
}

/** A read's strong version tag, when the platform answered one. */
export function etagOf(method: string, res: Response): { etag?: string } {
  const strong = method === "GET" && res.ok ? strongEtag(res.headers.get("etag")) : undefined;
  return strong ? { etag: strong } : {};
}

/** A path segment, encoded; a git ref keeps its slashes between encoded parts. */
export function seg(v: unknown): string {
  return encodeURIComponent(String(v));
}
export function refPath(v: unknown): string {
  return String(v).split("/").map(encodeURIComponent).join("/");
}

export function form(values: Record<string, string | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v !== undefined) p.set(k, v);
  return p.toString();
}
