import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  ACCOUNTS_APP,
  APP_ROLE,
  Destination,
  HandleId,
  MESSAGING_LIFECYCLE_SCOPE,
  MESSAGING_MANAGE_SCOPE,
  MessageId,
  MessagingChannel,
  MessagingLifecycleDelivery,
  QuietHours,
  SendRequest,
  isAgentToken,
  parseDestinationKey,
  type AccessTokenClaims,
  type AgentTokenClaims,
  type Sender,
} from "@admetos/contracts";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { createLogger, errorFields, setSpanAttributes } from "@admetos/sdk/trace";
import { handleRpc, type McpCaller } from "./mcp.js";
import {
  Refused,
  acknowledge,
  addHandle,
  applyLifecycle,
  clearRoute,
  confirmHandle,
  grantSender,
  inbox,
  manageState,
  receive,
  removeHandle,
  send,
  setDefaultOrg,
  setQuietHours,
  setRoute,
  updateHandle,
  type Core,
} from "./service.js";

const log = createLogger("messaging");

export interface Deps {
  core: Core;
  /** Verifies a token at `MESSAGING_AUDIENCE`: a product's machine token, or Accounts' own. Throws if invalid. */
  verify(token: string): Promise<AccessTokenClaims>;
  /** Verifies a person's token at this app's own audience, as the gateway's exchange issues it. */
  verifyPerson(token: string): Promise<AccessTokenClaims>;
  /** Verifies an agent token at this app's own audience (ADR 0011). */
  verifyAgent(token: string): Promise<AgentTokenClaims>;
  manifest: Record<string, unknown>;
}

type Env = { Variables: { claims: AccessTokenClaims } };

const MEMBER_ROLES = new Set(["owner", "admin", "member"]);
const MAX_BODY_BYTES = 64 * 1024;

export function createApp(deps: Deps) {
  const app = new Hono<Env>();
  const { core } = deps;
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
      return c.json({ error: "unauthorized", message: "invalid token" }, 401);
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

  // ---- the provider's webhook ---------------------------------------------------------------

  app.post("/v1/inbound", async (c) => {
    if (!core.provider) return c.json({ error: "provider_unavailable" }, 503);
    const text = await c.req.text();
    if (text.length > 256 * 1024) return c.json({ error: "too_large" }, 413);
    const messages = await core.provider.receive({ headers: c.req.raw.headers, body: text, now: core.now() });
    // Not from the provider: refuse without saying why.
    if (!messages) return c.json({ error: "unauthorized" }, 401);
    try {
      await receive(core, messages);
    } catch (err) {
      log.error("an inbound delivery failed", errorFields(err));
      // 503 asks the provider to deliver it again.
      return c.json({ error: "retry" }, 503);
    }
    return c.body(null, 204);
  });

  // ---- MCP (the gateway) --------------------------------------------------------------------

  app.post("/mcp", async (c) => {
    const token = bearer(c);
    if (!token) return c.json({ error: "unauthorized" }, 401, { "www-authenticate": 'Bearer realm="messaging"' });
    let caller: McpCaller;
    try {
      const claims = await deps.verifyAgent(token);
      caller = { orgId: claims.org.id, agent: claims.agent.id, scopes: claims.scope.split(/\s+/) };
    } catch {
      let claims: AccessTokenClaims;
      try {
        claims = await deps.verifyPerson(token);
      } catch {
        return c.json({ error: "unauthorized" }, 401, { "www-authenticate": 'Bearer realm="messaging", error="invalid_token"' });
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
    const answer = await handleRpc(core, caller, msg);
    return answer ? c.json(answer) : c.body(null, 202);
  });
  app.on(["GET", "DELETE"], "/mcp", (c) => c.body(null, 405, { allow: "POST" }));

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  return app;
}
