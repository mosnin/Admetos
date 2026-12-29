import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  ACCOUNTS_APP,
  APP_ROLE,
  CONNECTIONS_LIFECYCLE_SCOPE,
  CONNECTIONS_MANAGE_SCOPE,
  ConnectionActor,
  ConnectionId,
  ExecuteRequest,
  FileMeetingDay,
  LifecycleDelivery,
  SLACK_HISTORY_TOOL,
  catalogToolkit,
  slackHistoryInputSchema,
  hasScope,
  isAgentToken,
  parseGranteeKey,
  type AccessTokenClaims,
  type AgentTokenClaims,
  type ConnectionPrincipal,
  type ToolSchema,
} from "@admetos/contracts";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { BODY_CAPS, TripTracker, addressBucket, memoryLimiter, rateLimitedResponse, type Limit, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, errorFields, setSpanAttributes } from "@admetos/sdk/trace";
import { Refused, applyLifecycle, connect, disconnect, executeTool, grant, link, manageState, refresh, setInstant, toolkitStatuses, ungrant, type Core, type Viewer } from "./service.js";
import { handleRpc } from "./mcp.js";
import { filesMeetings } from "./files-meetings.js";
import { chooseSlackChannels, slackChannels, slackLinks } from "./slack.js";
import { getConnection, type Connection } from "./store.js";
import { connectorFor, isDirectConnection, receiveDelivery } from "./direct.js";
import { cloudflareWebhookSecret, normalizeCloudflare, normalizeGithub, normalizeVercel, verifyCloudflare, verifyGithub, verifyVercel, type Normalized } from "./webhooks.js";

const log = createLogger("connections");

export interface Deps {
  core: Core;
  /** Verifies a token at `CONNECTIONS_AUDIENCE`: a product's (machine or person) or Accounts' own. Throws if invalid. */
  verify(token: string): Promise<AccessTokenClaims>;
  /** Verifies a person's token at this app's own audience, as the gateway's exchange issues it. */
  verifyPerson(token: string): Promise<AccessTokenClaims>;
  /** Verifies an agent token at this app's own audience (ADR 0011). */
  verifyAgent(token: string): Promise<AgentTokenClaims>;
  manifest: Record<string, unknown>;
  /** Webhook secrets (ADR 0046). A platform without one answers 404: nothing to verify against. */
  webhooks?: { github?: string; vercel?: string; cloudflareKey?: string };
  /** The service's public URL, for the Cloudflare webhook address a manager copies. */
  publicUrl?: string;
  /** Rate limits (ADR 0062): a Durable Object in production; unset, each isolate counts alone (local runs and tests). */
  limiter?: RateLimiter;
}

type Env = { Variables: { claims: AccessTokenClaims } };

const MEMBER_ROLES = new Set(["owner", "admin", "member"]);
const MAX_BODY_BYTES = 256 * 1024;

/**
 * Rate limits (ADR 0062). Authenticated callers count per principal and per org after their token verifies;
 * failing tokens and webhook signatures count per address and only failures are ever refused, so a valid
 * caller behind a shared address (an office, a carrier NAT, the gateway) is always served.
 */
export const LIMITS = {
  /** `/v1/execute`, per product principal and per org, a minute. */
  execute: { principal: 120, org: 600 },
  /** `/mcp`, per agent or person and per org, a minute. */
  mcp: { principal: 120, org: 600 },
  /** Failing bearer tokens per address, a minute. */
  credentialFailures: 60,
  /** Failing webhook signatures per address, a minute. */
  signatureFailures: 60,
} as const;

const ConnectBody = z.object({
  toolkit: z.string().min(1).max(64),
  owner: z.enum(["person", "org"]),
  callbackUrl: z
    .string()
    .url()
    .refine((u) => new URL(u).protocol === "https:", "must be https"),
});

export function createApp(deps: Deps) {
  const app = new Hono<Env>();
  const { core } = deps;
  const limiter = deps.limiter ?? memoryLimiter();
  const trips = new TripTracker();
  const address = (c: Context) => addressBucket(c.req.header("cf-connecting-ip") ?? "");

  /** A refusal for rate: 429, Retry-After, `rate_limited`; one `ratelimit.tripped` line when a key keeps being refused. */
  const refuse = (wait: number, cls: string, key: string, rpc?: { id: string | number | null }) => {
    if (trips.refused(key, Date.now())) log.warn("ratelimit.tripped", { class: cls, surface: "connections" });
    return rateLimitedResponse(wait, rpc ? { rpc } : {});
  };

  /**
   * Count one failure under `cls` for the caller's address. Returns the refusal once the address is past
   * its limit, or null to answer the failure as usual. Fails closed: a limiter that cannot answer refuses
   * the failing request with 503 (a valid credential never reaches here).
   */
  const countFailure = async (c: Context, cls: "credential_failure" | "webhook", max: number, rpc?: { id: null }): Promise<Response | null> => {
    const key = `connections:${cls}:address:${address(c)}`;
    try {
      const d = await limiter.take(`address:${address(c)}`, [{ key, max, windowSeconds: 60 }]);
      return d.ok ? null : refuse(d.retryAfterSeconds, cls, key, rpc);
    } catch (err) {
      log.warn("connections.ratelimit_unavailable", { class: cls, ...errorFields(err) });
      return c.json({ error: "temporarily_unavailable" }, 503, { "retry-after": "5", "cache-control": "no-store" });
    }
  };

  /** Count one authenticated call per principal and per org. Fails open: a verified caller is never refused because a counter is slow. */
  const takeCall = async (orgId: string, principal: string, tier: { principal: number; org: number }, cls: string): Promise<{ wait: number; key: string } | null> => {
    const limits: Limit[] = [
      { key: `connections:${cls}:principal:${orgId}:${principal}`.slice(0, 256), max: tier.principal, windowSeconds: 60 },
      { key: `connections:${cls}:org:${orgId}`, max: tier.org, windowSeconds: 60 },
    ];
    try {
      const d = await limiter.take(`org:${orgId}`, limits);
      return d.ok ? null : { wait: d.retryAfterSeconds, key: d.key };
    } catch (err) {
      log.warn("connections.ratelimit_unavailable", { class: cls, ...errorFields(err) });
      return null;
    }
  };
  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });
  app.onError((err, c) => {
    if (err instanceof Refused) return c.json({ error: err.code, message: err.message }, err.status);
    log.error("request failed", { path: new URL(c.req.url).pathname, ...errorFields(err) });
    return c.json({ error: "internal", message: "something went wrong" }, 500);
  });

  const bearer = (c: Context) => /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];

  const authed = async (c: Context<Env>, next: () => Promise<void>) => {
    const token = bearer(c);
    if (!token) return c.json({ error: "unauthorized", message: "missing bearer token" }, 401);
    let claims: AccessTokenClaims;
    try {
      claims = await deps.verify(token);
    } catch {
      return (await countFailure(c, "credential_failure", LIMITS.credentialFailures)) ?? c.json({ error: "unauthorized", message: "invalid token" }, 401);
    }
    // Agents reach connected tools through the gateway, where policy runs; never this API.
    if (isAgentToken(claims)) return c.json({ error: "forbidden", message: "agents call connected tools through the MCP gateway" }, 403);
    c.set("claims", claims);
    setSpanAttributes({ "admetos.org": claims.org.id, ...(claims.app ? { "admetos.app": claims.app } : {}) });
    await next();
  };

  /** Accounts' own server-only token: `app` = accounts, with the internal scope. Products cannot hold either. */
  const fromAccounts = (scope: string) => async (c: Context<Env>, next: () => Promise<void>) => {
    const claims = c.get("claims");
    if (claims.app !== ACCOUNTS_APP || !hasScope(claims.scope, scope as never)) return c.json({ error: "forbidden", message: "only Accounts manages connections" }, 403);
    await next();
  };

  const viewer = (c: Context<Env>): Viewer => {
    const claims = c.get("claims");
    if (!MEMBER_ROLES.has(claims.org.role)) throw new Refused(403, "forbidden", "a person manages connections");
    return { id: claims.sub, admin: claims.org.role === "owner" || claims.org.role === "admin" };
  };

  async function body<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
    const text = await c.req.text();
    if (text.length > MAX_BODY_BYTES) throw new Refused(400, "invalid_request", "body too large");
    let raw: unknown;
    try {
      raw = text ? JSON.parse(text) : {};
    } catch {
      throw new Refused(400, "invalid_request", "body is not JSON");
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new Refused(400, "invalid_request", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    return parsed.data;
  }

  const connectionParam = (c: Context) => {
    const id = ConnectionId.safeParse(c.req.param("id"));
    if (!id.success) throw new Refused(404, "not_found", "no such connection");
    return id.data;
  };
  const granteeParam = (c: Context) => {
    const g = parseGranteeKey(decodeURIComponent(c.req.param("grantee") ?? ""));
    if (!g) throw new Refused(400, "invalid_grant", "grantee is members, person:<id>, agent:<id> or app:<id>");
    return g;
  };

  app.get("/health", (c) => c.json({ ok: true }));
  app.get("/.well-known/admetos-app.json", (c) => c.json(deps.manifest));

  // ---- managing (Accounts only) ------------------------------------------------

  const manage = fromAccounts(CONNECTIONS_MANAGE_SCOPE);
  app.get("/v1/manage/state", authed, manage, async (c) => c.json(await manageState(core, c.get("claims").org.id, viewer(c))));
  app.post("/v1/manage/connections", authed, manage, async (c) => {
    const b = await body(c, ConnectBody);
    return c.json(await connect(core, c.get("claims").org.id, viewer(c), b), 201);
  });
  app.post("/v1/manage/connections/:id/refresh", authed, manage, async (c) => c.json({ connection: await refresh(core, c.get("claims").org.id, viewer(c), connectionParam(c)) }));
  app.delete("/v1/manage/connections/:id", authed, manage, async (c) => {
    await disconnect(core, c.get("claims").org.id, viewer(c), connectionParam(c));
    return c.body(null, 204);
  });
  app.put("/v1/manage/connections/:id/grants/:grantee", authed, manage, async (c) => c.json({ connection: await grant(core, c.get("claims").org.id, viewer(c), connectionParam(c), granteeParam(c)) }));
  app.delete("/v1/manage/connections/:id/grants/:grantee", authed, manage, async (c) => c.json({ connection: await ungrant(core, c.get("claims").org.id, viewer(c), connectionParam(c), granteeParam(c)) }));
  const LinkBody = z.object({
    state: z.string().min(16).max(128),
    redirectUri: z
      .string()
      .url()
      .refine((u) => new URL(u).protocol === "https:", "must be https"),
    params: z.record(z.string().regex(/^[A-Za-z_]{1,32}$/), z.string().max(2048)).refine((p) => Object.keys(p).length <= 10, "at most 10 parameters"),
  });
  app.post("/v1/manage/connections/:id/link", authed, manage, async (c) => {
    const b = await body(c, LinkBody);
    return c.json(await link(core, c.get("claims").org.id, viewer(c), connectionParam(c), b));
  });
  // Where a Cloudflare notification destination for an org connection points, and its secret. Managers only; never stored.
  app.get("/v1/manage/connections/:id/webhook", authed, manage, async (c) => {
    const v = viewer(c);
    const conn = await getConnection(core.db, c.get("claims").org.id, connectionParam(c));
    if (!conn || conn.toolkit !== "cloudflare" || !isDirectConnection(conn) || conn.owner.kind !== "org" || !v.admin) throw new Refused(404, "not_found", "no webhook for this connection");
    if (!deps.webhooks?.cloudflareKey || !deps.publicUrl) throw new Refused(503, "provider_unavailable", "webhooks are not configured");
    return c.json({ url: `${deps.publicUrl.replace(/\/$/, "")}/v1/webhooks/cloudflare/${conn.id}`, secret: await cloudflareWebhookSecret(deps.webhooks.cloudflareKey, conn.id) });
  });
  // Files asks only for the calendar owner, with a fixed read operation.
  app.post("/v1/manage/connections/:id/files/meetings", authed, manage, async (c) => {
    const {org}=c.get("claims"), owner=viewer(c);
    const over=await takeCall(org.id,`files:${owner.id}`,{principal:30,org:300},"files-meetings");
    if(over)return refuse(over.wait,"files-meetings",over.key);
    const day=await body(c,FileMeetingDay);
    return c.json(await filesMeetings(core,org.id,owner,connectionParam(c),day),200,{"cache-control":"no-store"});
  });

  // A person's own Slack link: which channels become knowledge (ADR 0069). Its owner only; anyone else gets not_found.
  app.get("/v1/manage/connections/:id/slack/channels", authed, manage, async (c) => {
    const cursor = c.req.query("cursor");
    return c.json(await slackChannels(core, c.get("claims").org.id, viewer(c), connectionParam(c), cursor));
  });
  const ChooseBody = z.object({ channels: z.array(z.string().max(64)).max(1000), revision: z.number().int().nonnegative() });
  app.put("/v1/manage/connections/:id/slack/channels", authed, manage, async (c) => {
    const b = await body(c, ChooseBody);
    return c.json(await chooseSlackChannels(core, c.get("claims").org.id, viewer(c), connectionParam(c), b));
  });
  app.put("/v1/manage/instant", authed, manage, async (c) => {
    const b = await body(c, z.object({ enabled: z.boolean() }));
    await setInstant(core, c.get("claims").org.id, viewer(c), b.enabled);
    return c.json({ instantEnabled: b.enabled });
  });

  // ---- lifecycle (Accounts' outbox) ----------------------------------------------

  app.post("/v1/lifecycle", authed, fromAccounts(CONNECTIONS_LIFECYCLE_SCOPE), async (c) => {
    const b = await body(c, LifecycleDelivery);
    return c.json({ applied: await applyLifecycle(core, c.get("claims").org.id, b) });
  });

  // ---- provider webhooks (ADR 0046) ------------------------------------------------

  const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;
  async function rawBody(c: Context): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const declared = Number(c.req.header("content-length") ?? "0");
    if (declared > MAX_WEBHOOK_BYTES) return undefined;
    const buf = new Uint8Array(await c.req.arrayBuffer());
    return buf.length > MAX_WEBHOOK_BYTES ? undefined : buf;
  }
  const parse = (raw: Uint8Array): unknown => {
    try {
      return JSON.parse(new TextDecoder().decode(raw)) as unknown;
    } catch {
      return undefined;
    }
  };
  async function deliver(c: Context, provider: "github" | "vercel" | "cloudflare", n: Normalized | undefined, fixed?: Connection) {
    if (!n) return c.json({ error: "invalid_request" }, 400);
    if (n.kind === "ignored") return c.body(null, 204);
    let targets: Connection[] = [];
    if (fixed) targets = [fixed];
    else if (n.route.by === "account") {
      const { results } = await core.db.prepare("SELECT id, org_id FROM connections WHERE provider = ? AND provider_account_id = ? AND status != 'revoked'").bind(provider, n.route.providerAccountId).all<{ id: string; org_id: string }>();
      targets = (await Promise.all(results.map((r) => getConnection(core.db, r.org_id, r.id)))).filter((x): x is Connection => !!x);
    } else if (n.route.by === "scope") {
      const { results } = await core.db.prepare("SELECT id, org_id FROM connections WHERE provider = ? AND external_scope = ? AND status = 'active'").bind(provider, n.route.scope).all<{ id: string; org_id: string }>();
      targets = (await Promise.all(results.map((r) => getConnection(core.db, r.org_id, r.id)))).filter((x): x is Connection => !!x);
    }
    const r = await receiveDelivery(core.db, provider, n, targets, core.now());
    log.info("webhook received", { provider, kind: n.kind, connections: targets.length, published: r.published, duplicate: r.duplicate });
    return c.body(null, 204);
  }
  const unsigned = async (c: Context) => (await countFailure(c, "webhook", LIMITS.signatureFailures)) ?? c.json({ error: "unauthorized" }, 401);

  app.post("/v1/webhooks/github", async (c) => {
    const secret = deps.webhooks?.github;
    if (!secret) return c.json({ error: "not_found" }, 404);
    const raw = await rawBody(c);
    if (!raw) return c.json({ error: "too_large" }, 413);
    if (!(await verifyGithub(secret, raw, c.req.header("x-hub-signature-256")))) return unsigned(c);
    return deliver(c, "github", normalizeGithub(c.req.header("x-github-event"), c.req.header("x-github-delivery"), parse(raw)));
  });
  app.post("/v1/webhooks/vercel", async (c) => {
    const secret = deps.webhooks?.vercel;
    if (!secret) return c.json({ error: "not_found" }, 404);
    const raw = await rawBody(c);
    if (!raw) return c.json({ error: "too_large" }, 413);
    if (!(await verifyVercel(secret, raw, c.req.header("x-vercel-signature")))) return unsigned(c);
    return deliver(c, "vercel", normalizeVercel(parse(raw)));
  });
  app.post("/v1/webhooks/cloudflare/:id", async (c) => {
    const key = deps.webhooks?.cloudflareKey;
    const id = ConnectionId.safeParse(c.req.param("id"));
    if (!key || !id.success) return c.json({ error: "not_found" }, 404);
    const raw = await rawBody(c);
    if (!raw) return c.json({ error: "too_large" }, 413);
    if (!verifyCloudflare(await cloudflareWebhookSecret(key, id.data), c.req.header("cf-webhook-auth"))) return unsigned(c);
    const row = await core.db.prepare("SELECT org_id FROM connections WHERE id = ? AND provider = 'cloudflare' AND status = 'active'").bind(id.data).first<{ org_id: string }>();
    const conn = row ? await getConnection(core.db, row.org_id, id.data) : undefined;
    // A destination whose connection is gone answers as accepted, so Cloudflare does not retry forever.
    if (!conn) return c.body(null, 204);
    const n = await normalizeCloudflare(raw, parse(raw));
    if (n.kind === "event" && n.data.accountId !== conn.externalScope) return c.body(null, 204);
    return deliver(c, "cloudflare", n, conn);
  });

  // ---- products -------------------------------------------------------------------

  /** A product's principal: the token's app, acting for the person whose token it is, or for the actor it names. */
  const productPrincipal = (c: Context<Env>, actor?: ConnectionActor): ConnectionPrincipal => {
    const claims = c.get("claims");
    if (!claims.app || claims.app === ACCOUNTS_APP) throw new Refused(403, "forbidden", "a product token is required");
    if (claims.org.role === APP_ROLE) return { kind: "app", id: claims.app, ...(actor ? { actor } : {}) };
    return { kind: "app", id: claims.app, actor: { kind: "person", id: claims.sub } };
  };
  const requires = (scope: "connections:read" | "connections:use") => async (c: Context<Env>, next: () => Promise<void>) => {
    if (!hasScope(c.get("claims").scope, scope)) return c.json({ error: "forbidden", message: `missing scope ${scope}` }, 403);
    await next();
  };
  const actorQuery = (c: Context) => {
    const raw = c.req.query("actor");
    if (!raw) return undefined;
    const i = raw.indexOf(":");
    const parsed = ConnectionActor.safeParse({ kind: raw.slice(0, i), id: raw.slice(i + 1) });
    if (!parsed.success) throw new Refused(400, "invalid_request", "actor is person:<id> or agent:<id>");
    return parsed.data;
  };

  app.get("/v1/toolkits", authed, requires("connections:read"), async (c) => {
    const p = productPrincipal(c, actorQuery(c));
    return c.json({ toolkits: await toolkitStatuses(core, c.get("claims").org.id, p) });
  });

  app.get("/v1/tools", authed, requires("connections:read"), async (c) => {
    const p = productPrincipal(c, actorQuery(c));
    const asked = (c.req.query("toolkits") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 20);
    const usable = new Set((await toolkitStatuses(core, c.get("claims").org.id, p)).filter((t) => t.usable).map((t) => t.slug));
    const tools: ToolSchema[] = [];
    for (const slug of asked) {
      const k = catalogToolkit(slug);
      if (!k || !usable.has(slug)) continue;
      // A direct toolkit's schemas are ours (ADR 0045): the catalog is the list.
      if (k.via === "direct" && connectorFor(core.direct, k.slug)) {
        tools.push(...k.tools.map((t) => ({ slug: t.name.toUpperCase(), name: t.name, description: t.description, inputSchema: t.inputSchema! })));
        continue;
      }
      if (!core.provider) throw new Refused(503, "provider_unavailable", "no provider is configured");
      const listed = await core.provider.listTools(slug).catch(() => {
        throw new Refused(503, "provider_unavailable", "the provider did not answer");
      });
      // An Instant toolkit offers only its catalog tools: those carry the bound a wallet hold needs.
      const names = new Set(k.tools.map((t) => t.name.toUpperCase()));
      // A tool whose arguments Admetos pins is listed with exactly what it accepts (ADR 0069).
      const pinned = listed.map((t) => (t.slug === SLACK_HISTORY_TOOL ? { ...t, inputSchema: slackHistoryInputSchema() } : t));
      tools.push(...(k.kind === "instant" ? pinned.filter((t) => names.has(t.slug)) : pinned));
    }
    return c.json({ tools });
  });

  // The Slack links this product may read, each with its channel choice, for slackKnowledgeRefusal and the rest (ADR 0069):
  // for the actor, or with the product's own token and no actor, every link in the org granted to it. Paged.
  app.get("/v1/slack/links", authed, requires("connections:read"), async (c) => {
    const p = productPrincipal(c, actorQuery(c));
    if (p.kind !== "app") throw new Refused(403, "forbidden", "a product token is required");
    const limit = c.req.query("limit");
    if (limit !== undefined && !/^\d{1,3}$/.test(limit)) throw new Refused(400, "invalid_request", "limit is a number");
    const cursor = c.req.query("cursor");
    return c.json(await slackLinks(core, c.get("claims").org.id, p.id, p.actor, { ...(cursor !== undefined ? { cursor } : {}), ...(limit !== undefined ? { limit: Number(limit) } : {}) }));
  });

  app.post("/v1/execute", authed, requires("connections:use"), async (c) => {
    const claims = c.get("claims");
    const over = await takeCall(claims.org.id, `${claims.app ?? "none"}:${claims.sub}`, LIMITS.execute, "execute");
    if (over) return refuse(over.wait, "execute", over.key);
    const b = await body(c, ExecuteRequest);
    const p = productPrincipal(c, b.actor);
    const r = await executeTool(core, { orgId: c.get("claims").org.id, app: p.id, principal: p, catalogOnly: false }, { tool: b.tool, arguments: b.arguments, ...(b.connection ? { connection: b.connection } : {}) });
    return c.json(r);
  });

  // ---- MCP (the gateway) ------------------------------------------------------------

  app.post("/mcp", async (c) => {
    const token = bearer(c);
    if (!token) return c.json({ error: "unauthorized" }, 401, { "www-authenticate": 'Bearer realm="connections"' });
    if (Number(c.req.header("content-length") ?? 0) > BODY_CAPS.api) return c.json({ error: "too_large" }, 413);
    let caller: { orgId: string; principal: ConnectionPrincipal; scopes: string[] };
    try {
      const claims = await deps.verifyAgent(token);
      caller = { orgId: claims.org.id, principal: { kind: "agent", id: claims.agent.id }, scopes: claims.scope.split(/\s+/) };
    } catch {
      let claims: AccessTokenClaims;
      try {
        claims = await deps.verifyPerson(token);
      } catch {
        return (await countFailure(c, "credential_failure", LIMITS.credentialFailures, { id: null })) ?? c.json({ error: "unauthorized" }, 401, { "www-authenticate": 'Bearer realm="connections", error="invalid_token"' });
      }
      if (!MEMBER_ROLES.has(claims.org.role)) return c.json({ error: "forbidden", message: "a person or an agent calls these tools" }, 403);
      caller = { orgId: claims.org.id, principal: { kind: "person", id: claims.sub }, scopes: claims.scope.split(/\s+/) };
    }
    setSpanAttributes({ "admetos.org": caller.orgId });
    const text = await c.req.text();
    if (new TextEncoder().encode(text).byteLength > BODY_CAPS.api) return c.json({ error: "too_large" }, 413);
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
    }
    if (Array.isArray(msg)) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "batches are not supported" } }, 400);
    const over = await takeCall(caller.orgId, `${caller.principal.kind}:${caller.principal.id}`, LIMITS.mcp, "mcp");
    if (over) return refuse(over.wait, "mcp", over.key, { id: rpcId(msg) });
    const answer = await handleRpc(core, caller, msg);
    return answer ? c.json(answer) : c.body(null, 202);
  });
  /** The id of a JSON-RPC request, for the refusal; null when it has none we can echo. */
  const rpcId = (msg: unknown): string | number | null => {
    const id = msg && typeof msg === "object" ? (msg as { id?: unknown }).id : undefined;
    return typeof id === "string" || typeof id === "number" ? id : null;
  };
  app.on(["GET", "DELETE"], "/mcp", (c) => c.body(null, 405, { allow: "POST" }));

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  return app;
}
