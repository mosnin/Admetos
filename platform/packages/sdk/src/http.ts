import { AdmetosError } from "./http-core.js";
import { basicAuth } from "./oauth.js";
import { privateJson, segment } from "./private-json.js";
import { boundedInteger, serviceBase } from "./request-base.js";
import { encodeJson } from "./wire-json.js";

export * from "./http-core.js";
export { parseJson as parseWireJson } from "./wire-json.js";
export { serviceBase } from "./request-base.js";

export type ServiceRequest = {
  /** Host configuration only. The host must pin and trust this HTTPS service. */
  baseUrl: string;
  /** Unencoded path segments below the configured base. */
  path: readonly string[];
  query?: URLSearchParams;
  traceparent?: string;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  /** Includes acquiring the bearer, sending and reading the response. Default 10 seconds. */
  timeoutMs?: number;
  /** Default 1 MiB, maximum 4 MiB. */
  maxBytes?: number;
  /** Explicitly allow a 204 acknowledgement on a POST with no JSON reply. */
  empty204?: boolean;
} & (
  | { bearer: string | ((signal: AbortSignal) => string | Promise<string>); json?: unknown; clientId?: never; clientSecret?: never; form?: never }
  | { clientId: string; clientSecret: string; form: URLSearchParams; bearer?: never; json?: never }
);

export interface ServiceReply {
  status: number;
  /** Untrusted JSON. Validate both the status and the operation-specific payload before use. */
  data: Record<string, unknown>;
  retryAfter?: number;
}

const LIMIT = 4 * 1024 * 1024;

/**
 * One authenticated request, without redirection, ambient credentials or
 * retries. Use a bearer for GET and JSON POST, or client_secret_basic for
 * a form POST. The caller supplies a fixed destination and owns the schema,
 * status handling and authorization. Never expose this transport to a model.
 */
export async function requestServiceJson(options: ServiceRequest): Promise<ServiceReply> {
  const fail = (): never => { throw new AdmetosError("invalid_argument"); };
  try {
    const opts = { ...options };
    const limit = boundedInteger(opts.maxBytes === undefined ? 1024 * 1024 : opts.maxBytes, LIMIT);
    const base = serviceBase(opts.baseUrl);
    if (!Array.isArray(opts.path) || !opts.path.length || opts.path.length > 64) fail();
    const query = opts.query === undefined ? "" : URLSearchParams.prototype.toString.call(opts.query);
    const url = base + "/" + Array.from(opts.path, segment).join("/") + (query ? "?" + query : "");
    const headers: Record<string, string> = { accept: "application/json" };
    if (opts.traceparent !== undefined) {
      if (typeof opts.traceparent !== "string" ||
          !/^00-(?!0{32})[a-f0-9]{32}-(?!0{16})[a-f0-9]{16}-[a-f0-9]{2}$/.test(opts.traceparent)) fail();
      headers.traceparent = opts.traceparent;
    }
    let body: string | undefined;
    const basic = "clientId" in opts || "clientSecret" in opts || "form" in opts;
    if (basic) {
      if ("bearer" in opts || "json" in opts || !opts.form ||
          typeof opts.clientId !== "string" || !opts.clientId || typeof opts.clientSecret !== "string" || !opts.clientSecret) return fail();
      body = URLSearchParams.prototype.toString.call(opts.form);
      if (body.length > 64 * 1024) throw new AdmetosError("payload_too_large");
      headers["content-type"] = "application/x-www-form-urlencoded";
      headers.authorization = basicAuth(opts.clientId, opts.clientSecret);
    } else if ("json" in opts) {
      body = encodeJson(opts.json, LIMIT);
      headers["content-type"] = "application/json";
    }
    if (opts.empty204 !== undefined && (typeof opts.empty204 !== "boolean" || (opts.empty204 && body === undefined))) fail();
    return await privateJson(opts.fetch ?? fetch, url, {
      method: body === undefined ? "GET" : "POST", headers, body, signal: opts.signal,
    }, limit, opts.timeoutMs, { ...(basic ? {} : { bearer: opts.bearer }), empty204: opts.empty204 });
  } catch (e) {
    if (e instanceof AdmetosError) throw new AdmetosError(e.code, e.sent, e.status);
    throw new AdmetosError("invalid_argument");
  }
}
