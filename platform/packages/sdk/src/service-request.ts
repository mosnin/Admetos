import { activeTraceparent } from "./context.js";
import { AdmetosError } from "./http.js";
import { privateJson } from "./private-json.js";
import { serviceBase } from "./request-base.js";
import { encodeJson } from "./wire-json.js";

const refusals = new Set([
  "unauthorized", "invalid_token", "forbidden", "not_found", "invalid_request", "invalid",
  "conflict", "too_large", "rate_limited", "retry", "provider_unavailable",
  "temporarily_unavailable", "internal",
]);

interface Failure {
  (status: number, code: string): Error;
}

export function serviceRequests(options: {
  url: string;
  token: (signal: AbortSignal) => string | Promise<string>;
  fetch?: typeof fetch;
  timeoutMs: number;
  failure: Failure;
}) {
  const base = serviceBase(options.url);
  const fetcher = options.fetch ?? fetch;
  const { token, timeoutMs, failure } = options;
  return async (method: string, path: string, body?: unknown, init: {
    signal?: AbortSignal; headers?: Record<string, string>; empty204?: boolean;
  } = {}): Promise<Record<string, unknown>> => {
    const traceparent = activeTraceparent();
    let reply;
    try {
      reply = await privateJson(fetcher, base + path, {
        method, signal: init.signal, redirect: "error",
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(traceparent ? { traceparent } : {}),
          ...init.headers,
        },
        body: body === undefined ? undefined : encodeJson(body, 4 * 1024 * 1024),
      }, 4 * 1024 * 1024, timeoutMs, { bearer: token, empty204: init.empty204 });
    } catch (error) {
      if (error instanceof AdmetosError) {
        throw failure(error.status ?? 0, error.code === "unavailable" ? "unreachable" : error.code);
      }
      throw failure(0, "unreachable");
    }
    const { status, data } = reply;
    if (status >= 300) {
      throw failure(status, typeof data.error === "string" && refusals.has(data.error) ? data.error : "http_" + status);
    }
    if (init.empty204 && status !== 204) throw failure(status, "invalid_response");
    return data;
  };
}
