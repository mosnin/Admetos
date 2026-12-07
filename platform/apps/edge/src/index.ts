import { withSecurityHeaders } from "@admetos/sdk/headers";
import { childTrace, createLogger, errorFields, formatTraceparent, runWithTrace, startTrace, type Trace } from "@admetos/sdk/trace";
import { addBaselineHeaders, decide, forwardHeaders, parseConfig, type RouterConfig } from "./router.js";

export interface Env {
  /** JSON: {"hosts":{"operate.to":{"site":"https://...","app":"https://..."}, "docs.operate.to":{"site":"https://..."}}} */
  ROUTES: string;
}

const SERVICE = "edge";
const log = createLogger(SERVICE);

let cached: { raw: string; config: RouterConfig } | null = null;
const config = (env: Env) => {
  if (cached?.raw !== env.ROUTES) cached = { raw: env.ROUTES, config: parseConfig(env.ROUTES) };
  return cached.config;
};

/** An origin redirect to its own hostname must come back through the public host. */
function publicResponse(response: Response, originUrl: URL, publicUrl: URL): Response {
  const location = response.headers.get("location");
  if (!location) return response;
  const resolved = new URL(location, originUrl);
  if (resolved.host !== originUrl.host) return response;
  const rewritten = new URL(resolved.pathname + resolved.search + resolved.hash, publicUrl.origin);
  const headers = new Headers(response.headers);
  headers.set("location", rewritten.toString());
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Proxy to `target`, as a child span of `trace`. */
async function proxy(request: Request, target: string, publicUrl: URL, trace: Trace): Promise<Response> {
  const url = new URL(target);
  const headers = forwardHeaders(request.headers, publicUrl.host, request.headers.get("cf-connecting-ip"), {
    traceparent: formatTraceparent(childTrace(trace)),
    continued: trace.parentId !== undefined,
  });
  const response = await fetch(url, {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    redirect: "manual",
  });
  return publicResponse(response, url, publicUrl);
}

/** A response edge writes itself: the platform's full security header set (ADR 0021). */
const own = (body: string | null, init: ResponseInit) => withSecurityHeaders(new Response(body, init));

/** A product's response: the baseline headers it lacks, nothing it set overwritten (ADR 0021). */
function proxied(response: Response): Response {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  addBaselineHeaders(headers);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Which origin answered, for the log line: its host, or `edge` when edge answered itself. */
interface Answer {
  response: Response;
  upstream: string;
}

async function route(request: Request, env: Env, trace: Trace): Promise<Answer> {
  const publicUrl = new URL(request.url);
  let routes: RouterConfig;
  try {
    routes = config(env);
  } catch (err) {
    log.error("bad ROUTES", errorFields(err));
    return { response: own("Edge misconfigured", { status: 500 }), upstream: SERVICE };
  }
  const d = decide(request.url, routes);
  if (d.kind === "unknown-host") return { response: own("Misdirected request", { status: 421 }), upstream: SERVICE };
  if (d.kind === "redirect") return { response: own(null, { status: 308, headers: { location: d.location } }), upstream: SERVICE };

  let target = d.url;
  try {
    let response = await proxy(request, target, publicUrl, trace);
    if (response.status === 404 && d.fallbackToApp && (request.method === "GET" || request.method === "HEAD")) {
      await response.body?.cancel();
      const app = routes.hosts[publicUrl.hostname.toLowerCase()]!.app!;
      target = new URL(publicUrl.pathname + publicUrl.search, app).toString();
      response = await proxy(request, target, publicUrl, trace);
    }
    return { response: proxied(response), upstream: new URL(target).host };
  } catch (err) {
    log.error("upstream failed", { upstream: new URL(target).host, ...errorFields(err) });
    return { response: own("Bad gateway", { status: 502 }), upstream: new URL(target).host };
  }
}

/** Answer with edge's own span, so a client can find the trace it started or was given. Every response here has mutable headers but a 101. */
function withTraceparent(response: Response, trace: Trace): Response {
  if (response.status !== 101) response.headers.set("traceparent", formatTraceparent(trace));
  return response;
}

export default {
  /**
   * Tracing begins here. A valid `traceparent` from the client is continued
   * (the SDK's parser decides; a malformed one is ignored and a new trace
   * starts), each upstream call is a child span, and one line is logged per
   * request: method, host, path (never the query string), upstream, status,
   * duration and the trace.
   */
  fetch(request: Request, env: Env): Promise<Response> {
    const trace = startTrace(request.headers.get("traceparent"));
    return runWithTrace(SERVICE, trace, async () => {
      const started = Date.now();
      const url = new URL(request.url);
      const { response, upstream } = await route(request, env, trace);
      log.info("request", {
        method: request.method,
        host: url.hostname.toLowerCase(),
        path: url.pathname,
        upstream,
        status: response.status,
        ms: Date.now() - started,
      });
      return withTraceparent(response, trace);
    });
  },
};
