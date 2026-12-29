import { messagingToolDeclarations } from "@admetos/contracts";
import { productAdapter, productRpc } from "@admetos/sdk/mcp-wire";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  ACCOUNTS_APP,
  AgentId,
  APP_ROLE,
  Destination,
  HandleId,
  HomeReplyRequest,
  HOME_READ_LIMIT,
  MESSAGING_LIFECYCLE_SCOPE,
  MESSAGING_MANAGE_SCOPE,
  MessageId,
  MessagingChannel,
  MessagingLifecycleDelivery,
  QuestionId,
  QuestionRequest,
  QuietHours,
  RESIDENTS_APP,
  SendRequest,
  isAgentToken,
  parseDestinationKey,
  type AccessTokenClaims,
  type AgentTokenClaims,
  type ProviderDelivery,
  type Sender,
} from "@admetos/contracts";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { TripTracker, addressBucket, memoryLimiter, rateLimitedResponse, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, errorFields, setSpanAttributes } from "@admetos/sdk/trace";
import { faceSvg, faceSwatch, facePng } from "./face.js";
import { listInstalls, type InstallFlow } from "./installs.js";
import { handleRpc, type McpCaller } from "./mcp.js";
import { SLACK_PROVIDER } from "./slack.js";
import type { SlackSurfaces } from "./slack-surfaces.js";
import {
  Refused,
  acknowledge,
  addHandle,
  applyLifecycle,
  applyReceipts,
  askQuestion,
  clearRoute,
  closeQuestion,
  confirmHandle,
  grantSender,
  homeAcknowledge,
  homeInbox,
  homeIntroduce,
  requireHosted,
  homeReply,
  inbox,
  manageState,
  noteAgent,
  readQuestion,
  receive,
  removeHandle,
  send,
  setDefaultOrg,
  setQuietHours,
  setRoute,
  updateHandle,
  type Core,
} from "./service.js";

const mcpAdapter = productAdapter("messaging", messagingToolDeclarations());


const log = createLogger("messaging");

export interface Deps {
  core: Core;
  /** Verifies a token at `MESSAGING_AUDIENCE`: a product's machine token, or Accounts' own. Throws if invalid. */
  verify(token: string): Promise<AccessTokenClaims>;
  /** Verifies a person's token at this app's own audience, as the gateway's exchange issues it. */
  verifyPerson(token: string, mcpRequest?: Request): Promise<AccessTokenClaims>;
  /** Verifies an agent token at this app's own audience (ADR 0011). */
  verifyAgent(token: string, mcpRequest?: Request): Promise<AgentTokenClaims>;
  manifest: Record<string, unknown>;
  /** Providers whose app an admin adds to a workspace's own account (Slack). */
  installs?: readonly InstallFlow[];
  /** Slack's command, Home tab and unfurls (ADR 0070), when Slack is on. */
  slack?: SlackSurfaces;
  /** Runs work after the answer went (a Worker's `waitUntil`). Unset: the work runs before answering. */
  defer?: (work: Promise<void>) => void;
  /** Rate limits (ADR 0062): a Durable Object in production; unset, each isolate counts alone (local runs and tests). */
  limiter?: RateLimiter;
}

/**
 * Rate limits (ADR 0062). Only what fails is counted, per address, and only it
 * is refused: a valid token or a signed delivery from a spent address is
 * always served, since one address carries many callers (an office, a carrier
 * NAT, a provider delivering for every customer). The install callback has no
 * credential until its state is checked, so every request to it counts.
 * Every class fails closed: a limiter that cannot answer refuses with 503.
 */
export const LIMITS = {
  /** Failing bearer tokens per address, a minute (the API and `/mcp`). */
  credentialFailures: 60,
  /** Failing webhook signatures per address, a minute (`/v1/inbound`). */
  signatureFailures: 60,
  /** Install callbacks per address, a minute: a person finishing an install comes back once. */
  unauthenticated: 30,
} as const;

type Env = { Variables: { claims: AccessTokenClaims } };

const MEMBER_ROLES = new Set(["owner", "admin", "member"]);
const ADMIN_ROLES = new Set(["owner", "admin"]);
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Refusals noted for the `ratelimit.tripped` line. Kept per isolate, not per app: the Worker builds an app
 * for every request, and a tracker that lived only as long as one would never see a second refusal.
 */
const trips = new TripTracker();

export function createApp(deps: Deps) {
  const app = new Hono<Env>();
  const { core } = deps;
  const limiter = deps.limiter ?? memoryLimiter();
  const address = (c: Context) => addressBucket(c.req.header("cf-connecting-ip") ?? "");

  /**
   * Count one request under `cls` for the caller's address. Returns the refusal (429 with Retry-After,
   * JSON-RPC on `/mcp`) once the address is past `max` a minute, or null to answer as usual. Fails closed.
   */
  const countAddress = async (c: Context, cls: "credential_failure" | "webhook" | "unauthenticated", max: number, rpc?: { id: null }): Promise<Response | null> => {
    const key = `messaging:${cls}:address:${address(c)}`;
    try {
      const d = await limiter.take(`address:${address(c)}`, [{ key, max, windowSeconds: 60 }]);
      if (d.ok) return null;
      if (trips.refused(key, Date.now())) log.warn("ratelimit.tripped", { class: cls, surface: "messaging" });
      return rateLimitedResponse(d.retryAfterSeconds, rpc ? { rpc } : {});
    } catch (err) {
      log.warn("messaging.ratelimit_unavailable", { class: cls, ...errorFields(err) });
      return c.json({ error: "temporarily_unavailable" }, 503, { "retry-after": "5", "cache-control": "no-store" });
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
      return (await countAddress(c, "credential_failure", LIMITS.credentialFailures)) ?? c.json({ error: "unauthorized", message: "invalid token" }, 401);
    }
    // Agents text people through the MCP gateway, where policy runs; never this API.
    if (isAgentToken(claims)) return c.json({ error: "forbidden", message: "agents send through the MCP gateway" }, 403);
    c.set("claims", claims);
    setSpanAttributes({ "admetos.org": claims.org.id, ...(claims.app ? { "admetos.app": claims.app } : {}) });
    await next();
  };

  /** Accounts' own server-only token: `app` = accounts, with the internal scope. Products cannot hold either. */
  const fromAccounts = (scope: string) => async (c: Context<Env>, next: () => Promise<void>) => {
    const claims = c.get("claims");
    if (claims.app !== ACCOUNTS_APP || !claims.scope.split(/\s+/).includes(scope)) return c.json({ error: "forbidden", message: "only Accounts manages messaging" }, 403);
    await next();
  };

  /** The person at the Messaging page. The token's org is the workspace Accounts vouched they belong to. */
  const person = (c: Context<Env>) => {
    const claims = c.get("claims");
    if (!MEMBER_ROLES.has(claims.org.role) || !claims.sub.startsWith("usr_")) throw new Refused(403, "forbidden", "a person manages their messaging");
    return { id: claims.sub, org: claims.org.id };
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

  const handleParam = (c: Context) => {
    const id = HandleId.safeParse(c.req.param("id"));
    if (!id.success) throw new Refused(404, "not_found", "no such handle");
    return id.data;
  };
  const destinationParam = (c: Context) => {
    const d = parseDestinationKey(decodeURIComponent(c.req.param("sender") ?? ""));
    if (!d) throw new Refused(400, "invalid_request", "sender is agent:<id> or app:<id>");
    return d;
  };

  app.get("/health", (c) => c.json({ ok: true }));
  app.get("/.well-known/admetos-app.json", (c) => c.json(deps.manifest));

  // ---- the person's own settings (Accounts only) ------------------------------------

  const manage = fromAccounts(MESSAGING_MANAGE_SCOPE);
  app.get("/v1/manage/state", authed, manage, async (c) => c.json(await manageState(core, person(c).id)));
  app.post("/v1/manage/handles", authed, manage, async (c) => {
    const b = await body(c, z.object({ channel: MessagingChannel, address: z.string().max(254).optional() }));
    return c.json({ handle: await addHandle(core, person(c).id, b) }, 201);
  });
  app.post("/v1/manage/handles/:id/confirm", authed, manage, async (c) => {
    const b = await body(c, z.object({ code: z.string().min(1).max(32) }));
    return c.json({ handle: await confirmHandle(core, person(c).id, handleParam(c), b.code) });
  });
  app.patch("/v1/manage/handles/:id", authed, manage, async (c) => {
    const b = await body(c, z.object({ primary: z.literal(true).optional(), approvals: z.boolean().optional() }));
    return c.json({ handle: await updateHandle(core, person(c).id, handleParam(c), b) });
  });
  app.delete("/v1/manage/handles/:id", authed, manage, async (c) => {
    await removeHandle(core, person(c).id, handleParam(c));
    return c.body(null, 204);
  });
  app.put("/v1/manage/quiet-hours", authed, manage, async (c) => {
    await setQuietHours(core, person(c).id, await body(c, QuietHours));
    return c.body(null, 204);
  });
  app.delete("/v1/manage/quiet-hours", authed, manage, async (c) => {
    await setQuietHours(core, person(c).id, null);
    return c.body(null, 204);
  });
  // Routing and grants are per workspace: the token's org.
  app.put("/v1/manage/route", authed, manage, async (c) => {
    const b = await body(c, z.object({ destination: Destination, approvals: z.boolean() }));
    const p = person(c);
    await setRoute(core, p.id, p.org, b.destination, b.approvals);
    return c.body(null, 204);
  });
  app.delete("/v1/manage/route", authed, manage, async (c) => {
    const p = person(c);
    await clearRoute(core, p.id, p.org);
    return c.body(null, 204);
  });
  app.put("/v1/manage/default", authed, manage, async (c) => {
    const p = person(c);
    await setDefaultOrg(core, p.id, p.org);
    return c.body(null, 204);
  });
  app.put("/v1/manage/grants/:sender", authed, manage, async (c) => {
    const p = person(c);
    await grantSender(core, p.id, p.org, destinationParam(c), true);
    return c.body(null, 204);
  });
  app.delete("/v1/manage/grants/:sender", authed, manage, async (c) => {
    const p = person(c);
    await grantSender(core, p.id, p.org, destinationParam(c), false);
    return c.body(null, 204);
  });

  // ---- installs: a provider's app added to the workspace's own account (owner or admin) ----

  const installFlow = (c: Context) => {
    const flow = deps.installs?.find((f) => f.provider === c.req.param("provider"));
    if (!flow) throw new Refused(404, "not_found", "no such provider");
    return flow;
  };
  const admin = (c: Context<Env>) => {
    const p = person(c);
    if (!ADMIN_ROLES.has(c.get("claims").org.role)) throw new Refused(403, "forbidden", "an owner or admin installs apps for the workspace");
    return p;
  };
  app.get("/v1/manage/installs", authed, manage, async (c) => {
    const p = person(c);
    return c.json({ providers: (deps.installs ?? []).map((f) => f.provider), installs: await listInstalls(core.db, p.org) });
  });
  app.post("/v1/manage/installs/:provider", authed, manage, async (c) => {
    const p = admin(c);
    return c.json(await installFlow(c).start({ org: p.org, person: p.id }), 201);
  });
  app.delete("/v1/manage/installs/:provider/:id", authed, manage, async (c) => {
    const p = admin(c);
    const id = c.req.param("id") ?? "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !(await installFlow(c).remove(p.org, id))) throw new Refused(404, "not_found", "no such install");
    return c.body(null, 204);
  });
  // The provider sends the admin back here; the state it carries is the only authority.
  app.get("/v1/installs/:provider/callback", async (c) => {
    const over = await countAddress(c, "unauthenticated", LIMITS.unauthenticated);
    if (over) return over;
    const { redirect } = await installFlow(c).finish(new URL(c.req.url).searchParams);
    return c.redirect(redirect, 302);
  });

  // ---- lifecycle (Accounts' outbox) ----------------------------------------------------

  app.post("/v1/lifecycle", authed, fromAccounts(MESSAGING_LIFECYCLE_SCOPE), async (c) => {
    const b = await body(c, MessagingLifecycleDelivery);
    return c.json({ applied: await applyLifecycle(core, c.get("claims").org.id, b) });
  });

  // ---- products ---------------------------------------------------------------------------

  /** An installed product's machine token: it sends and reads as itself. */
  const product = (scope: "messaging:read" | "messaging:send") => async (c: Context<Env>, next: () => Promise<void>) => {
    const claims = c.get("claims");
    if (!claims.app || claims.app === ACCOUNTS_APP || claims.org.role !== APP_ROLE) return c.json({ error: "forbidden", message: "a product's machine token is required" }, 403);
    if (!claims.scope.split(/\s+/).includes(scope)) return c.json({ error: "forbidden", message: `missing scope ${scope}` }, 403);
    await next();
  };
  const productSender = (c: Context<Env>): Sender => ({ kind: "app", id: c.get("claims").app! });

  app.post("/v1/messages", authed, product("messaging:send"), async (c) => {
    const b = await body(c, SendRequest);
    const r = await send(core, c.get("claims").org.id, productSender(c), b);
    return c.json({ message: r }, r.status === "sent" || r.status === "deferred" ? 202 : 200);
  });
  app.get("/v1/inbox", authed, product("messaging:read"), async (c) => {
    const limit = Number(c.req.query("limit") ?? 20);
    return c.json({ messages: await inbox(core, c.get("claims").org.id, productSender(c), { limit: Number.isFinite(limit) ? limit : 20 }) });
  });
  app.post("/v1/inbox/ack", authed, product("messaging:read"), async (c) => {
    const b = await body(c, z.object({ ids: z.array(MessageId).min(1).max(100) }));
    return c.json({ acknowledged: await acknowledge(core, c.get("claims").org.id, productSender(c), b.ids) });
  });

  // ---- questions: the agent layer asks a person for one of its residents (ADR 0071) -----------

  /** Only the agent layer's own machine token may speak for an agent it hosts; an agent's own token goes through the gateway. */
  const agentLayer = async (c: Context<Env>, next: () => Promise<void>) => {
    const claims = c.get("claims");
    if (claims.app !== RESIDENTS_APP || claims.org.role !== APP_ROLE || !claims.scope.split(/\s+/).includes("messaging:send")) {
      return c.json({ error: "forbidden", message: "only the agent layer speaks for the agents it hosts" }, 403);
    }
    await next();
  };
  const questionParam = (c: Context) => {
    const id = QuestionId.safeParse(c.req.param("id"));
    if (!id.success) throw new Refused(404, "not_found", "no such question");
    return id.data;
  };
  const agentOf = (raw: unknown) => {
    const id = AgentId.safeParse(raw);
    if (!id.success) throw new Refused(400, "invalid_request", "agent is agt_…");
    return id.data;
  };
  // Questions and the home conversation act for the agent itself: only for an agent the layer hosts (ADR 0076).
  app.post("/v1/questions", authed, agentLayer, async (c) => {
    const req = await body(c, QuestionRequest);
    await requireHosted(core, c.get("claims").org.id, req.agent);
    const q = await askQuestion(core, c.get("claims").org.id, req);
    return c.json({ question: q }, q.status === "refused" ? 200 : 201);
  });
  app.get("/v1/questions/:id", authed, agentLayer, async (c) => {
    const agent = agentOf(c.req.query("agent"));
    await requireHosted(core, c.get("claims").org.id, agent);
    return c.json({ question: await readQuestion(core, c.get("claims").org.id, agent, questionParam(c)) });
  });
  app.post("/v1/questions/:id/close", authed, agentLayer, async (c) => {
    const b = await body(c, z.object({ agent: AgentId }));
    await requireHosted(core, c.get("claims").org.id, b.agent);
    return c.json({ question: await closeQuestion(core, c.get("claims").org.id, agentOf(b.agent), questionParam(c)) });
  });

  // ---- a resident's home conversation: the agent layer reads and answers for its residents (ADR 0076) ----

  const agentParam = (c: Context) => agentOf(c.req.param("agent"));
  app.put("/v1/agents/:agent", authed, agentLayer, async (c) => {
    const b = await body(c, z.object({ name: z.string().trim().min(1).max(80) }));
    await homeIntroduce(core, c.get("claims").org.id, { id: agentParam(c), name: b.name });
    return c.body(null, 204);
  });
  app.get("/v1/agents/:agent/inbox", authed, agentLayer, async (c) => {
    const limit = Number(c.req.query("limit") ?? HOME_READ_LIMIT);
    const name = c.req.query("name")?.trim().slice(0, 80);
    const messages = await homeInbox(core, c.get("claims").org.id, { id: agentParam(c), name }, Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : HOME_READ_LIMIT);
    return c.json({ messages });
  });
  app.post("/v1/agents/:agent/inbox/ack", authed, agentLayer, async (c) => {
    const b = await body(c, z.object({ ids: z.array(MessageId).min(1).max(100) }));
    return c.json({ acknowledged: await homeAcknowledge(core, c.get("claims").org.id, agentParam(c), b.ids) });
  });
  app.post("/v1/agents/:agent/messages", authed, agentLayer, async (c) => {
    const b = await body(c, HomeReplyRequest);
    if (b.agent !== agentParam(c)) throw new Refused(400, "invalid_request", "the agent in the path and the body differ");
    const r = await homeReply(core, c.get("claims").org.id, b);
    return c.json({ message: r }, r.status === "sent" || r.status === "deferred" ? 202 : 200);
  });

  // ---- agents' faces (ADR 0066) -----------------------------------------------------------

  // A still picture of an agent's face, for Slack's icon_url. Public, made
  // only from the id and the colour in the URL, the same every time.
  app.get("/v1/faces/:file", async (c) => {
    const m = /^(.+)\.(png|svg)$/.exec(c.req.param("file") ?? "");
    const id = m ? AgentId.safeParse(m[1]) : null;
    if (!m || !id?.success) return c.json({ error: "not_found" }, 404);
    const swatch = faceSwatch(id.data, c.req.query("color"));
    const cache = { "cache-control": "public, max-age=31536000, immutable" };
    if (m[2] === "svg") return c.body(faceSvg(swatch), 200, { ...cache, "content-type": "image/svg+xml" });
    const png = await facePng(swatch);
    return c.body(png.slice().buffer as ArrayBuffer, 200, { ...cache, "content-type": "image/png" });
  });

  // ---- the provider's webhook ---------------------------------------------------------------

  // `/v1/inbound` is the first provider's (Photon's, as it always was); each provider also has its own path.
  const inbound = async (c: Context, provider: (typeof core.providers)[number] | undefined) => {
    if (!provider) return c.json({ error: "provider_unavailable" }, 503);
    const text = await c.req.text();
    if (text.length > 256 * 1024) return c.json({ error: "too_large" }, 413);
    const req = { headers: c.req.raw.headers, body: text, now: core.now() };
    // Slack's own surfaces answer for themselves, within the three seconds Slack waits; slow work follows.
    if (provider.name === SLACK_PROVIDER && deps.slack) {
      const surface = await deps.slack.accept(req);
      if (surface) {
        if (surface.later) {
          const work = surface.later().catch((err: unknown) => log.warn("slack follow-up failed", errorFields(err)));
          if (deps.defer) deps.defer(work);
          else await work;
        }
        return c.body(surface.answer.body, surface.answer.status, { "content-type": surface.answer.contentType });
      }
    }
    const delivery: ProviderDelivery | null = provider.accept ? await provider.accept(req) : await provider.receive(req).then((messages) => (messages ? { messages, receipts: [] } : null));
    // Not from the provider: refuse without saying why, and count it for the address.
    if (!delivery) return (await countAddress(c, "webhook", LIMITS.signatureFailures)) ?? c.json({ error: "unauthorized" }, 401);
    try {
      await receive(core, delivery.messages, provider.name);
      if (delivery.receipts.length) await applyReceipts(core, provider.name, delivery.receipts);
    } catch (err) {
      log.error("an inbound delivery failed", { provider: provider.name, ...errorFields(err) });
      // 503 asks the provider to deliver it again.
      return c.json({ error: "retry" }, 503);
    }
    if (delivery.answer) return c.body(delivery.answer.body, delivery.answer.status, { "content-type": delivery.answer.contentType });
    return c.body(null, 204);
  };
  app.post("/v1/inbound", (c) => inbound(c, core.providers[0]));
  app.post("/v1/inbound/:provider", (c) => inbound(c, core.providers.find((p) => p.name === c.req.param("provider"))));

  // ---- MCP (the gateway) --------------------------------------------------------------------

  app.post("/mcp", async (c) => {
    const token = bearer(c);
    if (!token) return c.json({ error: "unauthorized" }, 401, { "www-authenticate": 'Bearer realm="messaging"' });
    let caller: McpCaller;
    try {
      const claims = await deps.verifyAgent(token, c.req.raw);
      caller = { orgId: claims.org.id, agent: claims.agent.id, scopes: claims.scope.split(/\s+/) };
      // What the agent is called, so its messages carry its name and `@Name` reaches it.
      await noteAgent(core, claims.org.id, claims.agent).catch((err: unknown) => log.warn("could not note an agent's name", errorFields(err)));
    } catch {
      let claims: AccessTokenClaims;
      try {
        claims = await deps.verifyPerson(token, c.req.raw);
      } catch {
        return (await countAddress(c, "credential_failure", LIMITS.credentialFailures, { id: null })) ?? c.json({ error: "unauthorized" }, 401, { "www-authenticate": 'Bearer realm="messaging", error="invalid_token"' });
      }
      if (!MEMBER_ROLES.has(claims.org.role)) return c.json({ error: "forbidden", message: "a person or an agent calls these tools" }, 403);
      caller = { orgId: claims.org.id, agent: null, scopes: claims.scope.split(/\s+/) };
    }
    setSpanAttributes({ "admetos.org": caller.orgId });
    let msg: unknown;
    try {
      msg = JSON.parse(await c.req.text());
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
    }
    if (Array.isArray(msg)) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "batches are not supported" } }, 400);
    return productRpc(c.req.raw, msg, mcpAdapter, core.db,
      () => handleRpc(core, caller, msg), list => handleRpc(core, caller, list));
  });
  app.on(["GET", "DELETE"], "/mcp", (c) => c.body(null, 405, { allow: "POST" }));

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  return app;
}
