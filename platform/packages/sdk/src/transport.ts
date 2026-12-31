import { parseJson } from "./wire-json.js";
import { PRIVATE_FETCH, AdmetosError, assertResponse, readUtf8 as readBody, type ErrorCode } from "./http.js";
import { deadline, waitForRetry } from "./request-base.js";
import { AGENT_TOKEN_HEADER } from "@admetos/contracts";
import { activeTraceparent, formatTraceparent, startTrace } from "./context.js";

export { AdmetosError, type ErrorCode, readUtf8 as readBody } from "./http.js";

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

export { boundedInteger, deadline, serviceBase } from "./request-base.js";
export { isObject } from "./json.js";

export { encodeJson, parseJson } from "./wire-json.js";

export function retryAfter(value: string | null): number | undefined {
  if (!value) return;
  const n = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  if (Number.isFinite(n)) return Math.max(0, n);
}

export function httpCode(status: number): ErrorCode {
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

interface RequestSpec extends CallOptions {
  url: string;
  operation: RequestMetric["operation"];
  /** Only GET reads get one bounded retry. Each mutation is sent at most once. */
  method?: "PUT" | "DELETE";
  body?: string;
  /** Services with a versioned response can require an exact success code. */
  statuses?: readonly number[];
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
  const method = spec.method ?? (spec.body === undefined ? "GET" : "POST");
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
          if (!bearer || typeof bearer !== "string" || bearer.length > 32 * 1024 || /[^\x21-\x7e]/.test(bearer)) throw new AdmetosError("unauthenticated");
          const headers = {
            accept: "application/json",
            ...(spec.body !== undefined ? { "content-type": "application/json" } : {}),
            ...spec.headers,
            authorization: `Bearer ${bearer}`,
            traceparent: formatTraceparent(attempt === 1 ? trace : startTrace(formatTraceparent(trace))),
          };
          sent = true;
          const response = await doFetch(spec.url, {
            method, headers, body: spec.body, signal, ...PRIVATE_FETCH,
          });
          status = response.status;
          assertResponse(response, spec.url, signal);
          if (!response.ok) {
            void response.body?.cancel().catch(() => {});
            throw new AdmetosError(httpCode(status), true, status, retryAfter(response.headers.get("retry-after")), traceId);
          }
          if (spec.statuses && !spec.statuses.includes(status)) {
            void response.body?.cancel().catch(() => {});
            throw new AdmetosError("invalid_response", true, status, undefined, traceId);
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
        method: "POST", ...PRIVATE_FETCH, signal,
        headers: {
          "content-type": spec.operation === "token" ? "application/x-www-form-urlencoded" : "application/json",
          ...(spec.authorization ? { authorization: spec.authorization } : {}),
          ...(spec.operation === "publish" && spec.agentProof ? { [AGENT_TOKEN_HEADER]: spec.agentProof } : {}),
          accept: "application/json", traceparent: formatTraceparent(trace),
        },
        body: spec.body,
      });
      status = res.status;
      assertResponse(res, spec.url, signal);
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
