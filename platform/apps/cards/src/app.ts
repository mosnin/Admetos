import { CARD_TOOLS } from "@admetos/contracts";
import { productAdapter, productRpc } from "@admetos/sdk/mcp-wire";
import { Hono, type Context } from "hono";
import { isAgentToken, type AccessTokenClaims, type AgentTokenClaims } from "@admetos/contracts";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { addressBucket, memoryLimiter, type Limit, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, errorFields, setLogFields } from "@admetos/sdk/trace";
import { handleRpc, type Principal } from "./mcp.js";
import { WebhookSignatureError } from "./provider.js";
import { applyProviderEvent, CheckoutBody, readCheckout, sendCheckout, VaultError, type Vault } from "./vault.js";

const mcpAdapter = productAdapter("cards", CARD_TOOLS);


const log = createLogger("cards");

/**
 * The vault's HTTP surface: the MCP endpoint the gateway calls, the checkout
 * an agent sends once its `pay` was approved, and the provider's webhooks.
 * Accounts reaches the vault over its service binding (index.ts), not here.
 */
export interface Deps {
  vault: Vault;
  /** An agent token for the vault's audience with `cards:pay` (ADR 0011). Throws if invalid. */
  verifyAgent(token: string, mcpRequest?: Request): Promise<AgentTokenClaims>;
  /** A person's token for the vault's audience with `cards:pay`. Throws if invalid. */
  verifyPerson(token: string, mcpRequest?: Request): Promise<AccessTokenClaims>;
  limiter?: RateLimiter;
  limits?: CardsLimits;
}

/** Per minute. A tool call per caller and per org; the rest, which take no Admetos token, per network address. */
export interface CardsLimits {
  mcpPrincipal: number;
  mcpOrg: number;
  /** Sends and reads of a checkout, per address: each one is a provider call. */
  checkout: number;
  /** Provider deliveries, per address: signed, and retried when refused. */
  webhook: number;
  /** Requests without a valid token, per address. */
  unauthenticated: number;
}

export const DEFAULT_CARDS_LIMITS: CardsLimits = { mcpPrincipal: 120, mcpOrg: 600, checkout: 60, webhook: 300, unauthenticated: 30 };
const WINDOW = 60;
const MAX_MCP_BODY = 64 * 1024;
const MAX_CHECKOUT_BODY = 96 * 1024;
const MAX_WEBHOOK_BODY = 64 * 1024;

const STATUS: Record<VaultError["code"], 400 | 404 | 409 | 429 | 502> = {
  not_found: 404,
  invalid: 400,
  grant_ended: 409,
  card_removed: 409,
  currency_mismatch: 400,
  over_payment_limit: 409,
  over_period_limit: 409,
  merchant_not_allowed: 409,
  idempotency_conflict: 409,
  unsupported: 400,
  too_many: 429,
  checkout_closed: 409,
  already_paying: 409,
  already_paid: 409,
  in_flight: 409,
  slow_down: 429,
  provider_unavailable: 502,
};

export function createApp(deps: Deps) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });
  const limiter = deps.limiter ?? memoryLimiter({ now: deps.vault.now });
  const limits = deps.limits ?? DEFAULT_CARDS_LIMITS;

  function tooMany(c: Context, retryAfter: number) {
    c.header("retry-after", String(retryAfter));
    c.header("cache-control", "no-store");
    return c.json({ error: "rate_limited", message: `too many requests; retry after ${retryAfter} seconds`, retryAfter }, 429);
  }

  /** Limited by network address. Fails closed: these routes move money or carry the provider's word. */
  async function byAddress(c: Context, cls: "checkout" | "webhook" | "unauthenticated"): Promise<Response | undefined> {
    const bucket = addressBucket(c.req.header("cf-connecting-ip") ?? "unknown");
    try {
      const d = await limiter.take(`ip:${bucket}`, [{ key: `cards:${cls}:ip:${bucket}`, max: limits[cls], windowSeconds: WINDOW }]);
      return d.ok ? undefined : tooMany(c, d.retryAfterSeconds);
    } catch (err) {
      log.error("rate limiter unavailable; refused", { class: cls, failed: "closed", ...errorFields(err) });
      c.header("retry-after", "5");
      return c.json({ error: "unavailable", message: "try again shortly" }, 503);
    }
  }

  /** A verified caller's caps. Fails open: they guard throughput, and `pay` has already passed the gateway's policy check. */
  async function byPrincipal(c: Context, who: Principal): Promise<Response | undefined> {
    const id = who.kind === "agent" ? `agent:${who.agentId}` : `person:${who.userId}`;
    const list: Limit[] = [
      { key: `cards:mcp:${who.orgId}:${id}`, max: limits.mcpPrincipal, windowSeconds: WINDOW },
      { key: `cards:mcp:${who.orgId}`, max: limits.mcpOrg, windowSeconds: WINDOW },
    ];
    try {
      const d = await limiter.take(`org:${who.orgId}`, list);
      return d.ok ? undefined : tooMany(c, d.retryAfterSeconds);
    } catch (err) {
      log.warn("rate limiter unavailable; allowed", { failed: "open", orgId: who.orgId, ...errorFields(err) });
      return undefined;
    }
  }

  async function principalOf(token: string, mcpRequest: Request): Promise<Principal | null> {
    const parts = token.split(".");
    let payload: { sub?: unknown; org?: { role?: unknown } } = {};
    try {
      payload = JSON.parse(atob((parts[1] ?? "").replace(/-/g, "+").replace(/_/g, "/"))) as typeof payload;
    } catch {
      return null;
    }
    // Read unverified only to pick the verifier; each verifier checks everything again.
    try {
      if (isAgentToken(payload)) {
        const a = await deps.verifyAgent(token, mcpRequest);
        return { kind: "agent", orgId: a.org.id, agentId: a.agent.id };
      }
      const p = await deps.verifyPerson(token, mcpRequest);
      // A person in the workspace; an app's machine token is neither.
      if (!["owner", "admin", "member"].includes(p.org.role)) return null;
      return { kind: "person", orgId: p.org.id, userId: p.sub, role: p.org.role };
    } catch {
      return null;
    }
  }

  async function bodyText(c: Context, max: number): Promise<string | null> {
    const length = Number(c.req.header("content-length") ?? "0");
    if (length > max) return null;
    const text = await c.req.text();
    return text.length > max ? null : text;
  }

  function vaultError(c: Context, err: unknown) {
    if (!(err instanceof VaultError)) throw err;
    if (err.retryAfterSeconds) c.header("retry-after", String(err.retryAfterSeconds));
    c.header("cache-control", "no-store");
    return c.json({ error: err.code, message: err.message }, STATUS[err.code]);
  }

  app.get("/healthz", (c) => c.text("ok"));

  // ---- MCP -----------------------------------------------------------------

  app.post("/mcp", async (c) => {
    const token = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const who = token ? await principalOf(token, c.req.raw) : null;
    if (!who) {
      const limited = await byAddress(c, "unauthenticated");
      if (limited) return limited;
      c.header("www-authenticate", 'Bearer error="invalid_token"');
      return c.json({ error: "invalid_token" }, 401);
    }
    const limited = await byPrincipal(c, who);
    if (limited) return limited;
    setLogFields({ orgId: who.orgId, principal: who.kind });
    const text = await bodyText(c, MAX_MCP_BODY);
    if (text === null) return c.json({ error: "too_large" }, 413);
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    if (Array.isArray(msg)) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batches are not supported" } }, 400);
    return productRpc(c.req.raw, msg, mcpAdapter, deps.vault.db,
      () => handleRpc(deps.vault, who, msg), list => handleRpc(deps.vault, who, list));
  });

  app.get("/mcp", (c) => c.body(null, 405, { allow: "POST" }));

  // ---- the checkout ----------------------------------------------------------

  const credentialOf = (c: Context) => /^Bearer (chk_[A-Za-z0-9]{20,80})$/.exec(c.req.header("authorization") ?? "")?.[1];

  app.post("/v1/payments/:id/checkout", async (c) => {
    const limited = await byAddress(c, "checkout");
    if (limited) return limited;
    const credential = credentialOf(c);
    if (!credential) return c.json({ error: "not_found", message: "No such checkout" }, 404);
    const text = await bodyText(c, MAX_CHECKOUT_BODY);
    if (text === null) return c.json({ error: "too_large" }, 413);
    let body: CheckoutBody;
    try {
      body = CheckoutBody.parse(JSON.parse(text));
    } catch {
      return c.json({ error: "invalid", message: "Send { psp, request: { url, method, headers, body } }" }, 400);
    }
    try {
      const answer = await sendCheckout(deps.vault, c.req.param("id"), credential, body);
      c.header("cache-control", "no-store");
      return c.json(answer);
    } catch (err) {
      return vaultError(c, err);
    }
  });

  app.get("/v1/payments/:id/checkout", async (c) => {
    const limited = await byAddress(c, "checkout");
    if (limited) return limited;
    const credential = credentialOf(c);
    if (!credential) return c.json({ error: "not_found", message: "No such checkout" }, 404);
    try {
      const answer = await readCheckout(deps.vault, c.req.param("id"), credential);
      c.header("cache-control", "no-store");
      return c.json(answer);
    } catch (err) {
      return vaultError(c, err);
    }
  });

  // ---- the provider's webhooks ---------------------------------------------------

  app.post("/v1/provider/webhook", async (c) => {
    const limited = await byAddress(c, "webhook");
    if (limited) return limited;
    const text = await bodyText(c, MAX_WEBHOOK_BODY);
    if (text === null) return c.json({ error: "too_large" }, 413);
    let event;
    try {
      event = await deps.vault.provider.readWebhook(text, c.req.raw.headers, Math.floor(deps.vault.now() / 1000));
    } catch (err) {
      if (err instanceof WebhookSignatureError) return c.json({ error: "invalid_signature" }, 401);
      throw err;
    }
    await applyProviderEvent(deps.vault, event);
    return c.json({ received: true });
  });

  app.onError((err, c) => {
    log.error("request failed", errorFields(err));
    return c.json({ error: "internal" }, 500);
  });

  return app;
}
