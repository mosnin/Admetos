import { decide, forwardHeaders, parseConfig, type RouterConfig } from "./router.js";

export interface Env {
  /** JSON: {"hosts":{"operate.to":{"site":"https://...","app":"https://..."}, "docs.operate.to":{"site":"https://..."}}} */
  ROUTES: string;
}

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

async function proxy(request: Request, target: string, publicUrl: URL): Promise<Response> {
  const url = new URL(target);
  const headers = forwardHeaders(request.headers, publicUrl.host, request.headers.get("cf-connecting-ip"));
  const response = await fetch(url, {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    redirect: "manual",
  });
  return publicResponse(response, url, publicUrl);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const publicUrl = new URL(request.url);
    const d = decide(request.url, config(env));
    if (d.kind === "unknown-host") return new Response("Misdirected request", { status: 421 });
    if (d.kind === "redirect") return Response.redirect(d.location, 308);

    const response = await proxy(request, d.url, publicUrl);
    if (response.status === 404 && d.fallbackToApp && (request.method === "GET" || request.method === "HEAD")) {
      const route = config(env).hosts[publicUrl.hostname.toLowerCase()]!;
      return proxy(request, new URL(publicUrl.pathname + publicUrl.search, route.app).toString(), publicUrl);
    }
    return response;
  },
};
