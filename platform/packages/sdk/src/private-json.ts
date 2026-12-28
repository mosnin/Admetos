import { AdmetosError, assertResponse, PRIVATE_FETCH, readUtf8 } from "./http-core.js";
import { isObject } from "./json.js";
import { deadline } from "./request-base.js";
import { parseJson } from "./wire-json.js";

interface Policy {
  /** Acquire under the same deadline as the request and body read. */
  bearer?: string | ((signal: AbortSignal) => string | Promise<string>);
  /** An endpoint that has no JSON result. Always discard its success body. */
  discard?: boolean;
  /** Only endpoints explicitly allowing an empty success may use this. */
  empty204?: boolean;
}

export interface Reply {
  status: number;
  data: Record<string, unknown>;
  retryAfter?: number;
}

// One attempt only. A refresh or exchange may commit before a connection
// fails. A caller cannot infer that the server still accepts the old token.
export async function privateJson(
  fetcher: typeof fetch, url: string, init: RequestInit, maxBytes: number, timeoutMs = 10_000, policy: Policy = {},
): Promise<Reply> {
  const address = privateAddress(url);
  let sent = false;
  try {
    return await deadline(timeoutMs, init.signal ?? undefined, async (signal) => {
      const request = { ...init, ...PRIVATE_FETCH, signal } as RequestInit;
      if (init.redirect === "error") request.redirect = "error";
      if ("bearer" in policy) {
        const token = typeof policy.bearer === "function" ? await policy.bearer(signal) : policy.bearer;
        signal.throwIfAborted();
        if (!credential(token)) throw new AdmetosError("unauthenticated");
        // Only trusted call sites supply header names. Never let an extra
        // header replace the credential obtained for this call.
        const headers = Object.fromEntries(new Headers(init.headers));
        request.headers = { ...headers, authorization: `Bearer ${token}` };
      }
      sent = true;
      const res = await fetcher(address.href, request);
      assertResponse(res, address.href, signal);
      const raw = res.headers.get("retry-after");
      const retryAfter = raw && /^\d{1,6}$/.test(raw) ? Number(raw) : undefined;
      const reply = (data: Record<string, unknown>) => ({ status: res.status, data, retryAfter });
      if (policy.discard || (policy.empty204 && res.status === 204)) {
        void res.body?.cancel().catch(() => {});
        return reply({});
      }
      let text: string;
      try {
        text = await readUtf8(res, maxBytes, signal);
      } catch (error) {
        throw new AdmetosError(error instanceof AdmetosError ? error.code : "invalid_response", true, res.status);
      }
      try {
        const data = parseJson(text);
        if (isObject(data)) return reply(data);
      } catch {
        // Parsing errors can include text from the response.
      }
      if (!res.ok) return reply({});
      throw new AdmetosError("invalid_response", true, res.status);
    });
  } catch (error) {
    throw error instanceof AdmetosError
      ? new AdmetosError(error.code, sent, error.status)
      : new AdmetosError("unavailable", sent);
  }
}

export function credential(value: unknown): value is string {
  return typeof value === "string" && value.length <= 32 * 1024 && /^[\x21-\x7e]+$/.test(value);
}

/** Keep a path parameter a single non-navigation segment across URL normalization. */
export function segment(value: string): string {
  if (typeof value !== "string" || !value || value === "." || value === ".." ||
      value.length > 1024 || /[\\/\x00-\x1f\x7f]/.test(value)) throw new AdmetosError("invalid_argument");
  try {
    return encodeURIComponent(value);
  } catch {
    throw new AdmetosError("invalid_argument");
  }
}

/** Discovery may supply an endpoint, never a different trust boundary. */
export function privateAddress(value: unknown, origin?: string): URL {
  if (typeof value === "string" && value.length <= 4096 &&
      /^https:\/\/[^\s\x00-\x1f\x7f\\@/?#]+(?:[/?][^\s\x00-\x1f\x7f\\#]*)?$/.test(value)) {
    try {
      const address = new URL(value);
      if (address.protocol === "https:" && !address.username && !address.password &&
          (origin === undefined || address.origin === origin)) return address;
    } catch {
      // Never echo a URL from a discovery document.
    }
  }
  throw new AdmetosError("invalid_argument");
}
