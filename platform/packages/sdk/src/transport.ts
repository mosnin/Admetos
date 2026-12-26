import { AGENT_TOKEN_HEADER } from "@admetos/contracts";
import { activeTraceparent, formatTraceparent, startTrace } from "./context.js";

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

export interface CallOptions {
  signal?: AbortSignal;
  /** Whole call, including token acquisition, body read and any read retry. */
  timeoutMs?: number;
  traceparent?: string;
}

export interface RequestMetric {
  operation: "initialize" | "initialized" | "list" | "call" | "approval" | "events" | "publish" | "token";
  attempt: number;
  durationMs: number;
  traceId: string;
  status?: number;
  error?: ErrorCode;
}

export interface ClientOptions {
  /** Invoked for each attempt. The host owns credential storage and renewal. */
  token: string | ((signal: AbortSignal) => string | Promise<string>);
  fetch?: typeof fetch;
  timeoutMs?: number;
  onRequest?: (metric: RequestMetric) => void;
}

export function serviceBase(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || /[?#]/.test(value)) {
    throw new TypeError("Expected an HTTPS service base without credentials, query or fragment");
  }
  return url.href.replace(/\/+$/, "");
}

export function boundedInteger(value: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new AdmetosError("invalid_argument");
  return value;
}

/** Stream to a byte ceiling even if the peer gives no length or the compressed length. */
export async function readBody(message: Request | Response, max: number, signal?: AbortSignal): Promise<string> {
  if (Number(message.headers.get("content-length")) > max) {
    void message.body?.cancel().catch(() => {});
    throw new AdmetosError("payload_too_large");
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
      if (size > max) throw new AdmetosError("payload_too_large");
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Bound recursive validators and reject values whose JSON representation changes their meaning. */
function inspectJson(parsed: unknown, outgoing: boolean): void {
  let nodes = 0;
  function check(v: unknown, depth: number): void {
    const code = outgoing ? "invalid_argument" : "invalid_response";
    if (++nodes > 100_000 || depth > 48) throw new AdmetosError(code);
    if (v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) return;
    if (typeof v !== "object") throw new AdmetosError(code);
    if (outgoing) {
      const proto = Object.getPrototypeOf(v);
      if (Array.isArray(v) ? proto !== Array.prototype || Object.keys(v).length !== v.length :
          proto !== Object.prototype && proto !== null) throw new AdmetosError(code);
      for (const [name, desc] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
        if (Array.isArray(v) && name === "length") continue;
        if (desc.get || desc.set || !desc.enumerable || (Array.isArray(v) && !/^(0|[1-9][0-9]*)$/.test(name))) {
          throw new AdmetosError(code);
        }
      }
    }
    for (const child of Object.values(v)) check(child, depth + 1);
  }
  check(parsed, 0);
}

export function encodeJson(value: unknown, max = 256 * 1024): string {
  inspectJson(value, true);
  const body = JSON.stringify(value);
  if (new TextEncoder().encode(body).length > max) throw new AdmetosError("payload_too_large");
  return body;
}

export function parseJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  inspectJson(parsed, false);
  return parsed;
}

export function retryAfter(value: string | null): number | undefined {
  if (!value) return;
  const n = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  if (Number.isFinite(n)) return Math.max(0, n);
}

function httpCode(status: number): ErrorCode {
  switch (status) {
    case 401: return "unauthenticated";
    case 403: return "forbidden";
    case 404: return "not_found";
    case 409: return "conflict";
    case 412: return "precondition_failed";
    case 429: return "rate_limited";
    default: return status >= 500 ? "unavailable" : "http_error";
  }
}

/** A deadline remains effective even when the injected token provider ignores cancellation. */
export async function deadline<T>(ms: number, outer: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  boundedInteger(ms, 120_000);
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

function waitForRetry(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, delay);
    function stop() { clearTimeout(timer); reject(signal.reason); }
    signal.addEventListener("abort", stop, { once: true });
  });
}

interface RequestSpec extends CallOptions {
  url: string;
  operation: RequestMetric["operation"];
  /** Only GETs get one bounded retry. A POST, including a tool call, is sent at most once. */
  body?: string;
  headers?: Record<string, string>;
  maxBytes?: number;
}

export function observe(opts: Pick<ClientOptions, "onRequest">, metric: RequestMetric): void {
  try {
    void Promise.resolve(opts.onRequest?.(Object.freeze(metric))).catch(() => {});
  } catch { /* telemetry cannot affect delivery */ }
}

/** Internal. The endpoint and headers are selected by each service client. */
export async function requestJson(opts: ClientOptions, spec: RequestSpec): Promise<unknown> {
  const ms = spec.timeoutMs ?? opts.timeoutMs ?? 10_000;
  const stopAt = Date.now() + ms;
  const doFetch = opts.fetch ?? fetch;
  const method = spec.body === undefined ? "GET" : "POST";
  const trace = startTrace(spec.traceparent ?? activeTraceparent());
  const { traceId } = trace;
  let sent = false;
  try {
    return await deadline(ms, spec.signal, async (signal) => {
      for (let attempt = 1; ; attempt++) {
        const start = Date.now();
        let status: number | undefined;
        let failure: AdmetosError | undefined;
        let reported = false;
        const report = () => {
          if (reported) return;
          reported = true;
          const error = signal.aborted ? (signal.reason as AdmetosError).code : failure?.code;
          observe(opts, { operation: spec.operation, attempt, status, traceId, durationMs: Date.now() - start, error });
        };
        signal.addEventListener("abort", report, { once: true });
        try {
          const bearer = typeof opts.token === "function" ? await opts.token(signal) : opts.token;
          signal.throwIfAborted();
          if (!bearer || typeof bearer !== "string" || /[^\x21-\x7e]/.test(bearer)) throw new AdmetosError("unauthenticated");
          const headers = {
            accept: "application/json",
            ...(method === "POST" ? { "content-type": "application/json" } : {}),
            ...spec.headers,
            authorization: `Bearer ${bearer}`,
            traceparent: formatTraceparent(attempt === 1 ? trace : startTrace(formatTraceparent(trace))),
          };
          sent = true;
          const response = await doFetch(spec.url, {
            method, headers, body: spec.body, signal, redirect: "manual", credentials: "omit", cache: "no-store",
          });
          status = response.status;
          if (!response.ok) {
            void response.body?.cancel().catch(() => {});
            throw new AdmetosError(httpCode(status), true, status, retryAfter(response.headers.get("retry-after")), traceId);
          }
          if (spec.operation === "initialized") {
            void response.body?.cancel().catch(() => {});
            if (status !== 202) throw new AdmetosError("invalid_response", true, status);
            return;
          }
          try {
            return parseJson(await readBody(response, spec.maxBytes ?? 4 * 1024 * 1024, signal));
          } catch (error) {
            throw new AdmetosError(error instanceof AdmetosError ? error.code : "invalid_response", true, status, undefined, traceId);
          }
        } catch (error) {
          if (signal.aborted) error = signal.reason;
          failure = error instanceof AdmetosError ? error : new AdmetosError("unavailable", sent, status, undefined, traceId);
        } finally {
          signal.removeEventListener("abort", report);
          report();
        }
        const delay = failure.retryAfterMs ?? Math.floor(50 + Math.random() * 100);
        if (method !== "GET" || attempt > 1 || !sent || signal.aborted ||
            !(status === undefined || [408, 429, 502, 503, 504].includes(status)) ||
            Date.now() + delay >= stopAt) throw failure;
        await waitForRetry(delay, signal);
      }
    });
  } catch (error) {
    const failure = error instanceof AdmetosError ? error : new AdmetosError("unavailable");
    throw new AdmetosError(failure.code, sent, failure.status, failure.retryAfterMs, traceId);
  }
}

/** One POST for an OAuth exchange or a durable outbox attempt. The service interprets the status. */
export async function postOnce(
  opts: Pick<ClientOptions, "fetch" | "onRequest" | "timeoutMs">,
  spec: CallOptions & { url: string; operation: "token" | "publish"; authorization?: string; agentProof?: string; body: string },
): Promise<{ status: number; data: unknown; retryAfterMs?: number }> {
  const start = Date.now();
  const trace = startTrace(spec.traceparent ?? activeTraceparent());
  let status: number | undefined, failure: ErrorCode | undefined;
  let sent = false;
  try {
    return await deadline(spec.timeoutMs ?? opts.timeoutMs ?? 10_000, spec.signal, async (signal) => {
      sent = true;
      const res = await (opts.fetch ?? fetch)(spec.url, {
        method: "POST", redirect: "manual", credentials: "omit", cache: "no-store", signal,
        headers: {
          "content-type": spec.operation === "token" ? "application/x-www-form-urlencoded" : "application/json",
          ...(spec.authorization ? { authorization: spec.authorization } : {}),
          ...(spec.operation === "publish" && spec.agentProof ? { [AGENT_TOKEN_HEADER]: spec.agentProof } : {}),
          accept: "application/json", traceparent: formatTraceparent(trace),
        },
        body: spec.body,
      });
      status = res.status;
      if (!res.ok) failure = httpCode(res.status);
      let data: unknown;
      try {
        data = parseJson(await readBody(res, 64 * 1024, signal));
      } catch {
        // A refusal remains a refusal even if a proxy supplied an HTML body.
        if (res.ok) throw new AdmetosError("invalid_response", true, status);
      }
      return { status: res.status, data, retryAfterMs: retryAfter(res.headers.get("retry-after")) };
    });
  } catch (error) {
    failure = error instanceof AdmetosError ? error.code : "unavailable";
    throw new AdmetosError(failure, sent, status, undefined, trace.traceId);
  } finally {
    if (sent) observe(opts, { operation: spec.operation, attempt: 1, durationMs: Date.now() - start, status, error: failure, traceId: trace.traceId });
  }
}
