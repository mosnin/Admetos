import { withSecurityHeaders } from "@admetos/sdk/headers";
import { tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { childTrace, createLogger, currentTrace, errorFields, formatTraceparent, setLogFields, tracedFetch, withTrace, type Trace } from "@admetos/sdk/trace";
import { addBaselineHeaders, decide, forwardHeaders, parseConfig, type RouterConfig } from "./router.js";

export interface Env extends TracingEnv {
  /** JSON: {"hosts":{"operate.to":{"site":"https://...","app":"https://..."}, "docs.operate.to":{"site":"https://..."}}} */
  ROUTES: string;
}

const SERVICE = "edge";
const log = createLogger(SERVICE);
// The call upstream: a client span when the request is recorded (method, the origin's host, status; never its path).
const upstreamFetch = tracedFetch((input, init) => fetch(input, init));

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
  const response = await upstreamFetch(url, {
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

/**
 * Tracing begins here. A valid `traceparent` from the client is continued
 * with its sampled flag (the SDK's parser decides; a malformed one is ignored
 * and a new trace starts), a new trace is sampled at `OTEL_TRACES_SAMPLER_ARG`
 * so the services behind edge record the share the operator chose, each
 * upstream call is a child span, and the response carries edge's own span so
 * a client can find the trace. One line is logged per request: method, host,
 * path (never the query string), upstream, status, duration and the trace.
 */
const handle = withTrace(SERVICE, async (request: Request, env: Env, _ctx?: ExecutionContext) => {
  const { response, upstream } = await route(request, env, currentTrace()!);
  setLogFields({ host: new URL(request.url).hostname.toLowerCase(), upstream });
  return response;
});

export default {
  // Each request is also a span when OTEL_EXPORTER_OTLP_ENDPOINT is set (ADR 0029); withTrace sends
  // the spans through ctx.waitUntil after the response.
  fetch(request: Request, env: Env, ctx?: ExecutionContext) {
    tracingFromEnv(env);
    return handle(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
