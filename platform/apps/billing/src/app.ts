import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  APP_ROLE,
  BUDGET_AUTHORITY_APP,
  BudgetRequest,
  CaptureRequest,
  CardTopupRequest,
  ChallengeRequest,
  HoldRequest,
  ImportRequest,
  ReversalRequest,
  UsageRequest,
  X_PAYMENT_HEADER,
  X_PAYMENT_RESPONSE_HEADER,
  amountMicros,
  hasScope,
  isAgentToken,
  type AccessTokenClaims,
  type Scope,
} from "@admetos/contracts";
import { WebhookSignatureError, type CardProvider } from "./card.js";
import { challengeFor, createX402Intent, creditCardPayment, importLegacy, settleX402, startCardTopup } from "./topups.js";
import { capture, charge, deleteBudget, listBudgets, listLedger, placeHold, putBudget, readHold, readWallet, release, toHold, type Outcome } from "./wallet.js";
import { configIssue, encodeJson, type Facilitator, type X402Config } from "./x402.js";
import { listSettlements } from "./reconcile.js";
import { reverseEntry } from "./reversals.js";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { withSecurityHeaders } from "@admetos/sdk/headers";

const log = createLogger("billing");

export interface Deps {
  db: D1Database;
  /** Verifies an access token at `BILLING_AUDIENCE` (signature, issuer, audience). Throws if invalid. */
  verify(token: string): Promise<AccessTokenClaims>;
  /** x402 configuration; null when not configured. Settlement also needs a facilitator. */
  x402: X402Config | null;
  facilitator: Facilitator | null;
  /** The card adapter, or null when no processor is configured. */
  card: CardProvider | null;
  /** Apps the operator lets import legacy wallets during the migration window (ADR 0017). Empty: imports refused. */
  importApps: readonly string[];
  /** Platform operators: the user ids in `OPERATOR_USER_IDS`, the same list Accounts uses. Empty: nobody. */
  operators: readonly string[];
  now?: () => number;
}

type Env = { Variables: { claims: AccessTokenClaims } };

/** The smallest top-up a refusal's challenge asks for: a dollar. */
export const MIN_CHALLENGE_CREDITS = 1_000;

const SettlementQuery = z.object({
  state: z.enum(["needs_operator", "pending"]).default("needs_operator"),
  after: z.string().min(1).max(300).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const LedgerQuery = z.object({ after: z.string().min(1).max(64).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) });

export function createApp(deps: Deps) {
  const app = new Hono<Env>();
  // HSTS, nosniff, framing, referrer and permissions on every answer; a CSP where a page does not set its own.
  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });
  const { db } = deps;
  const clock = deps.now ?? Date.now;

  const authed = async (c: Context<Env>, next: () => Promise<void>) => {
    const m = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "");
    if (!m) return c.json({ error: "unauthorized", message: "missing bearer token" }, 401);
    let claims: AccessTokenClaims;
    try {
      claims = await deps.verify(m[1]!);
    } catch {
      return c.json({ error: "unauthorized", message: "invalid token" }, 401);
    }
    // Defense in depth: the verifier refuses agent tokens; products meter on an agent's behalf and name it.
    if (isAgentToken(claims)) return c.json({ error: "forbidden", message: "agent tokens do not call billing; the product meters for its agent" }, 403);
    c.set("claims", claims);
    await next();
  };

  const scoped = (c: Context<Env>, scope: Scope) => hasScope(c.get("claims").scope, scope);

  const requires = (...scopes: Scope[]) =>
    async (c: Context<Env>, next: () => Promise<void>) => {
      for (const s of scopes) if (!scoped(c, s)) return c.json({ error: "forbidden", message: `missing scope ${s}` }, 403);
      await next();
    };

  /** A metering call names the product it bills for: the token's app, never the body's. */
  const product = (c: Context<Env>) => {
    const claims = c.get("claims");
    return claims.app ? { orgId: claims.org.id, app: claims.app } : null;
  };

  const isAdmin = (claims: AccessTokenClaims) => (claims.org.role === "owner" || claims.org.role === "admin") && hasScope(claims.scope, "org:admin");

  app.get("/health", (c) => c.json({ ok: true }));

  // ---- read ----------------------------------------------------------------

  app.get("/v1/wallet", authed, requires("wallet:read"), async (c) => {
    const orgId = c.get("claims").org.id;
    return c.json({ wallet: await readWallet(db, orgId), budgets: await listBudgets(db, orgId, clock()) });
  });

  app.get("/v1/ledger", authed, requires("wallet:read"), async (c) => {
    const q = LedgerQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid_request", issues: q.error.issues }, 400);
    const page = await listLedger(db, c.get("claims").org.id, q.data.after, q.data.limit);
    if (!page) return c.json({ error: "invalid_request", message: "unknown cursor" }, 400);
    return c.json(page);
  });

  // ---- metering ------------------------------------------------------------

  app.post("/v1/usage", authed, requires("wallet:charge"), async (c) => {
    const p = product(c);
    if (!p) return c.json({ error: "unauthorized", message: "token names no app" }, 401);
    const body = UsageRequest.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
    const b = body.data;
    const out = await charge(db, p, { ...b, micros: amountMicros(b), body: b }, clock());
    return answer(c, out, (entry) => ({ entry, wallet: readWallet(db, p.orgId) }));
  });

  app.post("/v1/holds", authed, requires("wallet:charge"), async (c) => {
    const p = product(c);
    if (!p) return c.json({ error: "unauthorized", message: "token names no app" }, 401);
    const body = HoldRequest.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
    const b = body.data;
    const out = await placeHold(db, p, { ...b, micros: amountMicros(b), body: b }, clock());
    return answer(c, out, (hold) => ({ hold }));
  });

  app.get("/v1/holds/:id", authed, requires("wallet:charge"), async (c) => {
    const p = product(c);
    if (!p) return c.json({ error: "unauthorized", message: "token names no app" }, 401);
    const h = await readHold(db, p, c.req.param("id")!);
    return h ? c.json({ hold: toHold(h) }) : c.json({ error: "not_found", message: "no such hold in this workspace for this app" }, 404);
  });

  app.post("/v1/holds/:id/capture", authed, requires("wallet:charge"), async (c) => {
    const p = product(c);
    if (!p) return c.json({ error: "unauthorized", message: "token names no app" }, 401);
    const body = CaptureRequest.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
    const b = body.data;
    const out = await capture(db, p, c.req.param("id")!, { ...b, micros: amountMicros(b), body: b }, clock());
    return answer(c, out, (v) => ({ hold: v.hold, entry: v.entry }));
  });

  app.post("/v1/holds/:id/release", authed, requires("wallet:charge"), async (c) => {
    const p = product(c);
    if (!p) return c.json({ error: "unauthorized", message: "token names no app" }, 401);
    const out = await release(db, p, c.req.param("id")!, clock());
    return answer(c, out, (hold) => ({ hold }));
  });

  // ---- budgets -------------------------------------------------------------

  /** Govern's backend with `wallet:govern`, or a person who is an owner or admin with `org:admin`. */
  const governs = (claims: AccessTokenClaims) =>
    (claims.org.role === APP_ROLE && claims.app === BUDGET_AUTHORITY_APP && hasScope(claims.scope, "wallet:govern")) || isAdmin(claims);

  app.get("/v1/budgets", authed, requires("wallet:read"), async (c) => c.json({ budgets: await listBudgets(db, c.get("claims").org.id, clock()) }));

  app.put("/v1/budgets", authed, async (c) => {
    const claims = c.get("claims");
    if (!governs(claims)) return c.json({ error: "forbidden", message: "budgets are set by Govern or an owner or admin" }, 403);
    const body = BudgetRequest.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
    const setBy = claims.org.role === APP_ROLE ? `app:${claims.app}` : claims.sub;
    return c.json({ budget: await putBudget(db, claims.org.id, body.data, setBy, clock()) });
  });

  app.delete("/v1/budgets/:id", authed, async (c) => {
    const claims = c.get("claims");
    if (!governs(claims)) return c.json({ error: "forbidden", message: "budgets are set by Govern or an owner or admin" }, 403);
    return (await deleteBudget(db, claims.org.id, c.req.param("id")!)) ? c.body(null, 204) : c.json({ error: "not_found", message: "no such budget" }, 404);
  });

  // ---- top-ups -------------------------------------------------------------

  /** Payment instructions for the caller's own workspace wallet. Any reader of the wallet may ask; paying in harms no one. */
  app.post("/v1/challenges", authed, async (c) => {
    if (!scoped(c, "wallet:read") && !scoped(c, "wallet:charge")) return c.json({ error: "forbidden", message: "missing scope wallet:read" }, 403);
    const issue = configIssue(deps.x402);
    if (issue || !deps.facilitator) return c.json({ error: "billing_unavailable", message: issue ?? "no payment facilitator is configured" }, 503);
    const body = ChallengeRequest.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
    const claims = c.get("claims");
    return c.json({ challenge: await createX402Intent(db, deps.x402!, claims.org.id, body.data.credits, claims.sub, clock()) });
  });

  /**
   * The resource an x402 challenge names. No bearer: the intent binds the
   * workspace and the amount, and the signed authorization is the proof.
   * Without `X-PAYMENT` it answers the 402 challenge; with one it settles.
   */
  const x402 = async (c: Context<Env>) => {
    const issue = configIssue(deps.x402);
    if (issue || !deps.facilitator) return c.json({ error: "billing_unavailable", message: issue ?? "no payment facilitator is configured" }, 503);
    const intentId = c.req.param("intentId")!;
    if (!/^tpi_[A-Za-z0-9]{24}$/.test(intentId)) return c.json({ error: "not_found", message: "no such top-up" }, 404);
    const header = c.req.header(X_PAYMENT_HEADER);
    const now = clock();
    const out = header ? await settleX402(db, deps.x402!, deps.facilitator, intentId, header, now) : await challengeFor(db, deps.x402!, intentId, now);
    if (out.status === 200) {
      c.header(X_PAYMENT_RESPONSE_HEADER, encodeJson(out.paymentResponse));
      // The payer need not belong to the workspace: say what was paid, never the balance.
      return c.json({ settled: true, intentId, entryId: out.entry.id, creditedMicros: out.entry.amountMicros }, 200);
    }
    return c.json(out.body, out.status);
  };
  app.get("/v1/x402/:intentId", x402);
  app.post("/v1/x402/:intentId", x402);

  app.post("/v1/topups/card", authed, async (c) => {
    const claims = c.get("claims");
    if (!isAdmin(claims)) return c.json({ error: "forbidden", message: "card top-ups are for an owner or admin" }, 403);
    if (!deps.card) return c.json({ error: "billing_unavailable", message: "no card processor is configured" }, 503);
    const body = CardTopupRequest.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
    try {
      return c.json(await startCardTopup(db, deps.card, claims.org.id, body.data, claims.sub, clock()), 201);
    } catch (err) {
      log.error("card checkout failed", errorFields(err));
      return c.json({ error: "billing_unavailable", message: "the card processor did not answer" }, 502);
    }
  });

  /** The card processor's webhook: signed by the provider, never by a token. */
  app.post("/v1/webhooks/card", async (c) => {
    if (!deps.card) return c.json({ error: "not_found" }, 404);
    const raw = await c.req.text();
    let payment;
    try {
      payment = await deps.card.parseWebhook(raw, c.req.raw.headers);
    } catch (err) {
      if (err instanceof WebhookSignatureError) return c.json({ error: "unauthorized", message: "bad signature" }, 401);
      return c.json({ error: "invalid_request", message: "unreadable webhook" }, 400);
    }
    if (!payment) return c.json({ received: true });
    const out = await creditCardPayment(db, deps.card.name, payment, clock());
    if (!out.credited) {
      // Acknowledged so the provider stops retrying; logged for an operator. Nothing is credited.
      log.error("card payment not credited", { providerRef: payment.providerRef, reason: out.reason });
      return c.json({ received: true, credited: false });
    }
    return c.json({ received: true, credited: true });
  });

  // ---- migration -----------------------------------------------------------

  app.post("/v1/imports", authed, requires("wallet:charge"), async (c) => {
    const p = product(c);
    if (!p) return c.json({ error: "unauthorized", message: "token names no app" }, 401);
    if (c.get("claims").org.role !== APP_ROLE || !deps.importApps.includes(p.app)) {
      return c.json({ error: "forbidden", message: "imports are open only to a product's backend during its migration window" }, 403);
    }
    const body = ImportRequest.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
    const out = await importLegacy(db, p, body.data, clock());
    return answer(c, out, (entry) => ({ entry, wallet: readWallet(db, p.orgId) }));
  });

  // ---- operators (ADR 0022) -------------------------------------------------

  /**
   * A platform operator, never a product: a person's own token (not a machine
   * or agent token), as an owner or admin with `org:admin`, whose user id is in
   * `OPERATOR_USER_IDS`. Operators act across workspaces, so the token's org
   * does not bound what they may see here; the list does.
   */
  const operator = async (c: Context<Env>, next: () => Promise<void>) => {
    const claims = c.get("claims");
    if (claims.org.role === APP_ROLE || !isAdmin(claims) || !deps.operators.includes(claims.sub)) {
      return c.json({ error: "forbidden", message: "for platform operators only" }, 403);
    }
    await next();
  };

  app.get("/v1/operator/settlements", authed, operator, async (c) => {
    const q = SettlementQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid_request", issues: q.error.issues }, 400);
    const page = await listSettlements(db, q.data.state, clock(), q.data.limit, q.data.after);
    if (!page) return c.json({ error: "invalid_request", message: "unknown cursor" }, 400);
    return c.json(page);
  });

  app.post("/v1/operator/entries/:entryId/reversals", authed, operator, async (c) => {
    const body = ReversalRequest.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: "invalid_request", issues: body.error.issues }, 400);
    const b = body.data;
    const out = await reverseEntry(db, c.get("claims").sub, c.req.param("entryId")!, { idempotencyKey: b.idempotencyKey, micros: amountMicros(b), reason: b.reason, body: b }, clock());
    if (!out.ok) return c.json({ error: out.error, message: out.message, ...(out.detail ?? {}) }, out.status);
    if (out.replayed) c.header("idempotent-replayed", "true");
    return c.json(out.value, out.status);
  });

  // ---- answers -------------------------------------------------------------

  async function answer<T>(c: Context<Env>, out: Outcome<T>, shape: (v: T) => Record<string, unknown>) {
    if (out.ok) {
      const body = shape(out.value);
      for (const [k, v] of Object.entries(body)) if (v instanceof Promise) body[k] = await v;
      if (out.replayed) c.header("idempotent-replayed", "true");
      return c.json(body, out.status);
    }
    if (out.error === "insufficient_funds") return c.json(await insufficientBody(c, out), 402);
    return c.json({ error: out.error, message: out.message, ...(out.detail ?? {}) }, out.status);
  }

  /**
   * A 402 any product can hand straight to an agent: the x402 challenge for
   * this workspace's wallet (at least the shortfall, at least a dollar), plus
   * the shortfall. Without x402 configured it still says why, without a challenge.
   */
  async function insufficientBody(c: Context<Env>, out: Extract<Outcome<unknown>, { ok: false }>) {
    const shortfallMicros = Number(out.detail?.shortfallMicros ?? 0);
    const base = { error: "insufficient_funds", message: out.message, shortfallMicros };
    if (configIssue(deps.x402) || !deps.facilitator) return base;
    const claims = c.get("claims");
    const credits = Math.max(MIN_CHALLENGE_CREDITS, Math.ceil(shortfallMicros / 1000));
    const challenge = await createX402Intent(db, deps.x402!, claims.org.id, credits, claims.sub, clock());
    return { ...challenge, ...base };
  }

  return app;
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}
