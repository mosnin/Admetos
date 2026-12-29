import { ToolPolicyDeclaration } from "@admetos/contracts";
import manifest from "../admetos-app.json";
import { productAdapter, productRpc } from "@admetos/sdk/mcp-wire";
import { Hono, type Context } from "hono";
import { hasScope, type ResearchScope } from "@admetos/contracts";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { addressBucket, memoryLimiter, tierFor, type RateDecision, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, currentTrace, errorFields, formatTraceparent } from "@admetos/sdk/trace";
import { handleMcp, TOOLS } from "./mcp.js";
import { DEFAULT_RESEARCH_LIMITS, type ResearchLimitClass, type ResearchLimits } from "./limits.js";
import { createService, type Caller, type Outcome, type ServiceDeps } from "./service.js";
import { verifyStandardWebhook } from "./webhook.js";

const mcpAdapter = productAdapter("research", manifest.mcp.tools.map(t => ToolPolicyDeclaration.parse(t)));


const log = createLogger("research");

/** Who a verified token names. A product's machine token may name the agent it acts for; a person's may not. */
export interface Principal {
  org: string;
  app: string | null;
  scopes: string[];
  /** `agent` for an agent token (its own id in `agentId`), `app` for a machine token, `person` otherwise. */
  kind: "agent" | "app" | "person";
  /** For rate limits: the product, person or agent. */
  id: string;
  agentId: string | null;
}

export interface Deps extends Omit<ServiceDeps, "now"> {
  /** Verifies a bearer token at the research audience or research's app audience. Throws when invalid. */
  verify(token: string, mcpRequest?: Request): Promise<Principal>;
  /** Parallel's webhook signing secret; null refuses every webhook. */
  webhookSecret: string | null;
  limiter?: RateLimiter;
  limits?: ResearchLimits;
  now?: () => number;
}

type Env = { Variables: { principal: Principal } };

const LIMITER_DOWN_RETRY_SECONDS = 5;
const MAX_BODY_BYTES = 256 * 1024;

const TOOL_CLASS: Record<string, ResearchLimitClass> = {
  search_web: "lookup",
  extract_pages: "lookup",
  find_entities: "lookup",
  start_task: "run",
  get_task: "read",
  catalog_search: "catalog",
  catalog_describe: "catalog",
  catalog_call: "catalog",
};

export function createApp(deps: Deps) {
  const now = deps.now ?? Date.now;
  const limiter = deps.limiter ?? memoryLimiter({ now });
  const limits = deps.limits ?? DEFAULT_RESEARCH_LIMITS;
  const service = createService({ ...deps, now });
  const app = new Hono<Env>();

  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
    c.res.headers.set("cache-control", "no-store");
  });

  function tooMany(c: Context, retryAfterSeconds: number) {
    c.header("retry-after", String(retryAfterSeconds));
    return c.json({ error: "rate_limited", message: `too many requests; retry after ${retryAfterSeconds} seconds`, retryAfter: retryAfterSeconds }, 429);
  }

  /** Limited by network address; fails closed, since these routes take no token. */
  async function byAddress(c: Context, cls: "unauthenticated" | "webhook"): Promise<Response | undefined> {
    const bucket = addressBucket(c.req.header("cf-connecting-ip") ?? "unknown");
    let d: RateDecision;
    try {
      d = await limiter.take(`ip:${bucket}`, [{ key: `research:${cls}:ip:${bucket}`, max: limits[cls], windowSeconds: limits.windowSeconds }]);
    } catch (err) {
      log.error("rate limiter unavailable; refused", { event: "research.ratelimit_unavailable", class: cls, failed: "closed", ...errorFields(err) });
      c.header("retry-after", String(LIMITER_DOWN_RETRY_SECONDS));
      return c.json({ error: "research_unavailable", message: "try again shortly" }, 503);
    }
    return d.ok ? undefined : tooMany(c, d.retryAfterSeconds);
  }

  /** Limited per caller and per workspace; fails open, logged, since the token already passed. */
  async function byPrincipal(c: Context, p: Principal, cls: ResearchLimitClass): Promise<Response | undefined> {
    const tier = tierFor(limits, cls, p.org);
    try {
      const d = await limiter.take(`org:${p.org}`, [
        { key: `research:${cls}:p:${p.org}:${p.id}`, max: tier.principal, windowSeconds: limits.windowSeconds },
        { key: `research:${cls}:org:${p.org}`, max: tier.org, windowSeconds: limits.windowSeconds },
      ]);
      return d.ok ? undefined : tooMany(c, d.retryAfterSeconds);
    } catch (err) {
      log.error("rate limiter unavailable; let through", { event: "research.ratelimit_unavailable", class: cls, failed: "open", ...errorFields(err) });
      return undefined;
    }
  }

  async function authenticate(c: Context<Env>): Promise<Principal | Response> {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return (await byAddress(c, "unauthenticated")) ?? c.json({ error: "unauthorized", message: "a bearer token is required" }, 401);
    try {
      return await deps.verify(token, c.req.path === "/mcp" ? c.req.raw : undefined);
    } catch {
      return (await byAddress(c, "unauthenticated")) ?? c.json({ error: "unauthorized", message: "the token is not valid here" }, 401);
    }
  }

  function callerOf(p: Principal): Caller {
    const trace = currentTrace();
    return {
      org: p.org,
      app: p.app,
      agentId: p.kind === "agent" ? p.agentId : null,
      namesAgents: p.kind === "app",
      scopes: p.scopes,
      traceId: trace?.traceId ?? null,
      traceparent: trace ? formatTraceparent(trace) : null,
    };
  }

  function answer<T>(c: Context, out: Outcome<T>, created = false): Response {
    if (out.ok) return c.json(out.value as object, created ? 201 : 200);
    if (out.status === 402 && out.body) return c.json(out.body as object, 402);
    return c.json({ error: out.code, message: out.message }, out.status as 400);
  }

  async function readJson(c: Context): Promise<unknown> {
    const len = Number(c.req.header("content-length") ?? "0");
    if (len > MAX_BODY_BYTES) return Symbol.for("too-large");
    const text = await c.req.text();
    if (text.length > MAX_BODY_BYTES) return Symbol.for("too-large");
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return Symbol.for("bad-json");
    }
  }

  /** One authenticated route: token, scope, limit, body, then the service. */
  function route(scope: ResearchScope, cls: ResearchLimitClass, run: (caller: Caller, body: unknown, c: Context<Env>) => Promise<Outcome<unknown>>, created = false) {
    return async (c: Context<Env>) => {
      const p = await authenticate(c);
      if (p instanceof Response) return p;
      if (!hasScope(p.scopes, scope)) return c.json({ error: "forbidden", message: `this needs the ${scope} scope` }, 403);
      const limited = await byPrincipal(c, p, cls);
      if (limited) return limited;
      let body: unknown = {};
      if (c.req.method === "POST") {
        body = await readJson(c);
        if (typeof body === "symbol") return c.json({ error: "invalid_request", message: body === Symbol.for("too-large") ? "the body is too large" : "the body is not JSON" }, 400);
      }
      return answer(c, await run(callerOf(p), body, c), created);
    };
  }

  app.get("/health", (c) => c.json({ ok: true, provider: deps.provider?.name ?? null, catalog: deps.catalog?.name ?? null, billing: Boolean(deps.meter) }));

  app.post("/v1/search", route("research:read", "lookup", (caller, body) => service.search(caller, body)));
  app.post("/v1/extract", route("research:read", "lookup", (caller, body) => service.extract(caller, body)));
  app.post("/v1/entities", route("research:read", "lookup", (caller, body) => service.entities(caller, body)));
  app.post("/v1/tasks", route("research:run", "run", (caller, body) => service.startTask(caller, body), true));
  app.get("/v1/tasks/:id", route("research:read", "read", (caller, _b, c) => service.getTask(caller, c.req.param("id") ?? "")));
  app.get(
    "/v1/catalog/search",
    route("catalog:call", "catalog", (caller, _b, c) => service.catalogSearch(caller, { query: c.req.query("q") ?? "", ...(c.req.query("limit") ? { limit: Number(c.req.query("limit")) } : {}) })),
  );
  app.get("/v1/catalog/tools/:id", route("catalog:call", "catalog", (caller, _b, c) => service.catalogDescribe(caller, c.req.param("id") ?? "")));
  app.post("/v1/catalog/call", route("catalog:call", "catalog", (caller, body) => service.catalogCall(caller, body)));

  app.post("/mcp", async (c) => {
    const p = await authenticate(c);
    if (p instanceof Response) return p;
    if (!["research:read", "research:run", "catalog:call"].some((s) => hasScope(p.scopes, s as ResearchScope))) return c.json({ error: "forbidden", message: "no research scope" }, 403);
    const body = await readJson(c);
    if (typeof body === "symbol" || !body || typeof body !== "object" || Array.isArray(body)) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
    const msg = body as { method?: unknown; params?: { name?: unknown } };
    const cls: ResearchLimitClass = msg.method === "tools/call" && typeof msg.params?.name === "string" ? (TOOL_CLASS[msg.params.name] ?? "read") : "read";
    const limited = await byPrincipal(c, p, cls);
    if (limited) return limited;
    return productRpc(c.req.raw, msg, mcpAdapter, deps.db,
      () => handleMcp(service, callerOf(p), msg), list => handleMcp(service, callerOf(p), list));
  });
  app.get("/mcp", (c) => c.json({ error: "method_not_allowed", message: "POST JSON-RPC to this endpoint" }, 405));

  /** Parallel says a run finished. The body only names the run; the state is read back from Parallel. */
  app.post("/v1/webhooks/parallel", async (c) => {
    const limited = await byAddress(c, "webhook");
    if (limited) return limited;
    if (!deps.webhookSecret) return c.json({ error: "provider_unconfigured", message: "webhooks are not configured" }, 503);
    const text = await c.req.text();
    if (text.length > MAX_BODY_BYTES) return c.json({ error: "invalid_request", message: "the body is too large" }, 400);
    const signed = await verifyStandardWebhook(
      deps.webhookSecret,
      { id: c.req.header("webhook-id") ?? null, timestamp: c.req.header("webhook-timestamp") ?? null, signature: c.req.header("webhook-signature") ?? null },
      text,
      Math.floor(now() / 1000),
    );
    if (!signed) return c.json({ error: "unauthorized", message: "bad signature" }, 401);
    let ref: unknown;
    try {
      const json = JSON.parse(text) as { type?: unknown; data?: { run_id?: unknown } };
      ref = json.type === "task_run.status" ? json.data?.run_id : undefined;
    } catch {
      return c.json({ error: "invalid_request", message: "the body is not JSON" }, 400);
    }
    if (typeof ref !== "string" || ref.length > 200) return c.json({ ok: true, ignored: true });
    try {
      const finished = await service.onProviderRun(ref);
      return c.json({ ok: true, finished });
    } catch (err) {
      log.warn("webhook run read failed; the poll will retry", { event: "research.webhook_failed", ...errorFields(err) });
      // A 5xx makes Parallel retry; the cron also polls.
      return c.json({ error: "research_unavailable", message: "try again" }, 503);
    }
  });

  app.notFound((c) => c.json({ error: "not_found", message: "no such route" }, 404));
  app.onError((err, c) => {
    log.error("unhandled", errorFields(err));
    return c.json({ error: "research_unavailable", message: "something went wrong" }, 500);
  });

  return { app, service, tools: TOOLS };
}
