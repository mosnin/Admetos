/**
 * The DOM fetch implementation honors credentials. A Worker has no browser
 * cookie jar and its RequestInit omits this optional field. Spread the
 * portable settings to keep both environments type-safe.
 */
export const PRIVATE_FETCH = Object.freeze({ redirect: "manual", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" } as const);

export type ErrorCode =
  | "invalid_argument" | "unauthenticated" | "forbidden" | "not_found" | "conflict"
  | "precondition_failed" | "rate_limited" | "unavailable" | "invalid_response"
  | "capacity_exhausted" | "payload_too_large" | "deadline_exceeded" | "aborted" | "http_error";

export class AdmetosError extends Error {
  readonly name = "AdmetosError";
  constructor(
    readonly code: ErrorCode,
    /** The request reached fetch. A lost reply after this point may cover a committed write. */
    readonly sent = false,
    readonly status?: number,
    readonly retryAfterMs?: number,
    readonly traceId?: string,
  ) {
    super(status ? `Admetos: ${code} (HTTP ${status})` : `Admetos: ${code}`);
  }
}

/** Redirects, responses for a different resource and late completions never carry authority. */
export function assertResponse(res: Response, url: string, signal: AbortSignal) {
  if (signal.aborted || res.redirected || res.type === "opaqueredirect" ||
      res.status < 200 || (res.status >= 300 && res.status < 400) ||
      (res.url && res.url !== new URL(url).href)) {
    void res.body?.cancel().catch(() => {});
    throw new AdmetosError(signal.aborted ? "aborted" : "invalid_response", true, res.status);
  }
}

/**
 * Consume a Request or Response once. Count the bytes received from fetch,
 * including when Content-Length is missing or reflects compressed content.
 * Strict UTF-8. Preserve any leading byte order mark as a character.
 * Throws a content-free AdmetosError on cancellation, overflow or read failure.
 * This operation does not dispatch a request or establish delivery.
 */
export async function readUtf8(message: Request | Response, maxBytes: number, signal?: AbortSignal): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || message.bodyUsed || message.body?.locked) {
    throw new AdmetosError("invalid_argument");
  }
  if (signal?.aborted || Number(message.headers.get("content-length")) > maxBytes) {
    void message.body?.cancel().catch(() => {});
    throw new AdmetosError(signal?.aborted ? "aborted" : "payload_too_large");
  }
  const reader = message.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let size = 0;
  let text = "";
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) throw new AdmetosError("payload_too_large");
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    cancel();
    throw new AdmetosError(signal?.aborted ? "aborted" : size > maxBytes ? "payload_too_large" : "invalid_response");
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
