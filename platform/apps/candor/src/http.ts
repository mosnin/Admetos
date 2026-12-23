// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * HTTP helpers for the reviewer portal: its page headers, its body reader and
 * the caller's network address.
 *
 * Changes from Atrium (`apps/api/src/index.ts` headers, `apps/api/src/lib.ts`):
 * - The headers layer on the platform's `withSecurityHeaders` (HSTS, nosniff,
 *   referrer, frame and permissions policies) instead of setting their own;
 *   this file adds only what the portal needs beyond them: a page CSP that
 *   loads no script at all and allows one nonce'd style block (the theme),
 *   and the cross-origin opener and resource policies.
 * - The body reader takes JSON or an HTML form (the portal's pages post
 *   forms; a script-free page has no other way), refuses anything else, and
 *   answers with Candor's closed error codes rather than throwing.
 * - The network address comes from `cf-connecting-ip` only. Atrium also
 *   trusted `x-real-ip`, which any caller can set.
 * - A cross-origin POST is refused by its `Origin` header (CSRF).
 */
import { randomBytes, b64url } from "./core/crypto.js";

/** A page's CSP: no script, no plugin, no framing by others, forms only to itself, one nonce'd style block. */
export function pageCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    "img-src 'self'",
    "frame-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The bytes a guest reads: nothing runs, and only Candor's own viewer page may frame them. */
export const BYTES_CSP = "default-src 'none'; frame-ancestors 'self'";

export function newNonce(): string {
  return b64url(randomBytes(18));
}

/** Headers every portal answer carries beyond the platform's. */
export const PORTAL_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
});

export const MAX_PORTAL_BODY = 16 * 1024;

export type Body = { ok: true; kind: "json" | "form"; value: Record<string, unknown> } | { ok: false; status: 400 | 413 | 415; message: string };

/**
 * Read a JSON or form body of at most `maxBytes`. A form field named more
 * than once (`evidenceIds`) becomes an array.
 */
export async function readBody(req: Request, maxBytes = MAX_PORTAL_BODY): Promise<Body> {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  const json = ct.startsWith("application/json");
  const form = ct.startsWith("application/x-www-form-urlencoded");
  if (!json && !form) return { ok: false, status: 415, message: "send JSON or a form" };
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > maxBytes) return { ok: false, status: 413, message: "the body is too large" };
  const text = await req.text();
  if (text.length > maxBytes) return { ok: false, status: 413, message: "the body is too large" };
  if (json) {
    try {
      const v = text ? (JSON.parse(text) as unknown) : {};
      if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, status: 400, message: "the body is not a JSON object" };
      return { ok: true, kind: "json", value: v as Record<string, unknown> };
    } catch {
      return { ok: false, status: 400, message: "the body is not JSON" };
    }
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of new URLSearchParams(text)) {
    const prev = out[k];
    out[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return { ok: true, kind: "form", value: out };
}

/** The caller's network address, as Cloudflare saw it. Never a header the caller controls. */
export function clientAddress(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? "unknown";
}

/**
 * Whether a state-changing request's `Origin` and `Sec-Fetch-Site` let it in: an `Origin` must be one of `origins`,
 * and a `Sec-Fetch-Site` must be `same-origin`. Candor's pages are `Referrer-Policy: no-referrer`, and under that
 * policy a browser sends the literal `Origin: null` on a form post from its own page (Fetch, "append a request Origin
 * header"); `null` is therefore accepted only together with `Sec-Fetch-Site: same-origin`, which a browser sets and a
 * page cannot. A request with neither header (not a browser) passes.
 */
export function postOriginAllowed(req: Request, origins: readonly string[]): boolean {
  const o = req.headers.get("origin");
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  if (o === null) return true;
  if (o === "null") return site === "same-origin";
  return origins.includes(o);
}

/** A state-changing request from another origin is refused; a request without `Origin` (not a browser) passes (`postOriginAllowed`). */
export function sameOrigin(req: Request, publicUrl: string): boolean {
  try {
    return postOriginAllowed(req, [new URL(publicUrl).origin, new URL(req.url).origin]);
  } catch {
    return false;
  }
}

/** Escape text for HTML element content and quoted attribute values. */
export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
}
