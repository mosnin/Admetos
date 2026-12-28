import { AdmetosError } from "./http-core.js";

/** Configured by the host, never taken from a request, token or model. */
export function serviceBase(value: string): string {
  // Check the spelling before WHATWG URL normalization. Native parse errors
  // can contain the whole input, which a caller may have logged by mistake.
  if (typeof value === "string" && value.length <= 2048 &&
      /^https:\/\/[^\s\x00-\x1f\x7f\\@/?#]+(?:\/[^\s\x00-\x1f\x7f\\?#]*)?$/.test(value)) {
    try {
      const url = new URL(value);
      if (!url.username && !url.password && url.protocol === "https:") return url.href.replace(/\/+$/, "");
    } catch {
      // Give the same content-free error for every malformed base.
    }
  }
  throw new TypeError("Expected an HTTPS service base without credentials, query or fragment");
}

export function boundedInteger(value: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new AdmetosError("invalid_argument");
  return value;
}

/** A deadline remains effective even when the injected token provider ignores cancellation. */
export async function deadline<T>(ms: number, outer: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return withDeadline(boundedInteger(ms, 120_000), outer, work);
}

/** Device approval can wait up to an hour. Individual requests retain their own short deadline. */
export async function withDeadline<T>(ms: number, outer: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  boundedInteger(ms, 3_600_000);
  if (outer?.aborted) throw new AdmetosError("aborted");
  const controller = new AbortController();
  const cancel = () => controller.abort(new AdmetosError("aborted"));
  outer?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new AdmetosError("deadline_exceeded")), ms);
  const { signal } = controller;
  try {
    const stopped = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    return await Promise.race([work(signal), stopped]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", cancel);
  }
}

export function waitForRetry(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, delay);
    function stop() { clearTimeout(timer); reject(signal.reason); }
    signal.addEventListener("abort", stop, { once: true });
  });
}
