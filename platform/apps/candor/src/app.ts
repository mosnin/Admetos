import { EventEnvelope, hasScope, RECEIPT_ID_HEADER } from "@admetos/contracts";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { addressBucket, memoryLimiter, rateLimitedResponse, tierFor, type RateDecision, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { verifyWebhook } from "@admetos/sdk/webhooks";
import { Hono, type Context } from "hono";
import type { Principal, TokenVerifier } from "./auth.js";
import { unavailableDrive, type DrivePort } from "./drive.js";
import { ERROR_STATUS, type ErrorCode, type Outcome } from "./errors.js";
import { createEvidence, driveStatements, DRIVE_SUBSCRIBED_TYPES } from "./evidence.js";
import { iso } from "./ids.js";
import { lifecycleStatements } from "./lifecycle.js";
import { DEFAULT_CANDOR_LIMITS, type CandorLimitClass, type CandorLimits } from "./limits.js";
import { handleMcp, receiptOf } from "./mcp.js";
import { admit, endSessions } from "./members.js";
import { createService } from "./service.js";

const log = createLogger("candor");

/**
 * Candor's HTTP surface (specs/candor.md, "Routes"). M1: health, the
 * manifest, who-am-I, the workspace's settings, the MCP endpoint, the bus's
 * deliveries and back-channel logout. M3: evidence on Drive (list, upload,
 * add, change, withdraw, a member's preview of the bytes) and the
 * `evidence_*` tools. Every answer carries the platform's security headers
 * and `no-store`; every refusal is one of the closed codes in errors.ts.
 */
export interface Deps {
  db: D1Database;
  verifier: TokenVerifier;
  /** The webhook secrets a delivery of `type` into `org` may be signed with (subscriptions.ts). */
  webhookSecrets(org: string, type: string): Promise<string[]>;
  /** Served at /.well-known/admetos-app.json. */
  manifest: unknown;
  limiter?: RateLimiter;
  limits?: CandorLimits;
  /** Candor's app space in the workspace's Drive. Absent: Drive is unavailable, and nothing is served. */
  drive?: DrivePort;
  now?: () => number;
}

type Env = { Variables: { principal: Principal } };

const MAX_BODY_BYTES = 256 * 1024;
/** Media types a member's preview shows in the page; everything else downloads. Never SVG or HTML. */
const INLINE_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);
const LIMITER_DOWN_RETRY_SECONDS = 5;
/** A route people use in Candor's own pages: their sign-in carries `openid`. */
const PERSON_SCOPE = "openid";
/** What an agent, or the gateway acting for a person, needs here (`auth.agents.scopes`). */
const AGENT_SCOPE = "drive:app";

export function createApp(deps: Deps) {
  const now = deps.now ?? Date.now;
  const limiter = deps.limiter ?? memoryLimiter({ now });
  const limits = deps.limits ?? DEFAULT_CANDOR_LIMITS;
  const service = createService({ db: deps.db, now });
  const evidence = createEvidence({ db: deps.db, drive: deps.drive ?? unavailableDrive, now });
  const app = new Hono<Env>();

  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
    c.res.headers.set("cache-control", "no-store");
  });

  const refuse = (c: Context, code: ErrorCode, message: string) => c.json({ error: code, message }, ERROR_STATUS[code] as 400);

  function answer<T>(c: Context, out: Outcome<T>, created = false): Response {
    if (out.ok) return c.json(out.value as object, created ? 201 : 200);
    return refuse(c, out.code, out.message);
  }

  /** Limited per network address; fails closed, since these requests carry no accepted token. */
  async function byAddress(c: Context, cls: "unauthenticated" | "inbound"): Promise<Response | undefined> {
    const bucket = addressBucket(c.req.header("cf-connecting-ip") ?? "unknown");
    let d: RateDecision;
    try {
      d = await limiter.take(`ip:${bucket}`, [{ key: `candor:${cls}:ip:${bucket}`, max: limits[cls], windowSeconds: limits.windowSeconds }]);
    } catch (err) {
      log.error("rate limiter unavailable; refused", { event: "candor.ratelimit_unavailable", class: cls, failed: "closed", ...errorFields(err) });
      c.header("retry-after", String(LIMITER_DOWN_RETRY_SECONDS));
      return refuse(c, "service_unavailable", "try again shortly");
    }
    return d.ok ? undefined : rateLimitedResponse(d.retryAfterSeconds);
  }

  /** Limited per caller and per workspace; fails open, logged, since the token already passed. */
  async function byPrincipal(p: Principal, cls: CandorLimitClass): Promise<Response | undefined> {
    const tier = tierFor(limits, cls, p.org);
    try {
      const d = await limiter.take(`org:${p.org}`, [
        { key: `candor:${cls}:p:${p.org}:${p.kind}:${p.id}`, max: tier.principal, windowSeconds: limits.windowSeconds },
        { key: `candor:${cls}:org:${p.org}`, max: tier.org, windowSeconds: limits.windowSeconds },
      ]);
      return d.ok ? undefined : rateLimitedResponse(d.retryAfterSeconds);
    } catch (err) {
      log.error("rate limiter unavailable; let through", { event: "candor.ratelimit_unavailable", class: cls, failed: "open", ...errorFields(err) });
      return undefined;
    }
  }

  /** A bearer token, verified by the SDK and then admitted by Candor's own record of what ended. */
  async function authenticate(c: Context): Promise<Principal | Response> {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return (await byAddress(c, "unauthenticated")) ?? refuse(c, "unauthorized", "a bearer token is required");
    let verified: Principal;
    try {
      verified = await deps.verifier.verify(token);
    } catch {
      return (await byAddress(c, "unauthenticated")) ?? refuse(c, "unauthorized", "the token is not valid here");
    }
    const admitted = await admit(deps.db, verified, now());
    if (!admitted.ok) return (await byAddress(c, "unauthenticated")) ?? refuse(c, "unauthorized", "the token is not valid here");
    return admitted.principal;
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

  type Who = "person" | "person_or_agent";

  /**
   * One authenticated route: token, who may call it, limit, body, then the
   * service. A person needs `openid` (a sign-in to Candor itself); an agent
   * needs `drive:app`; a product's machine token reaches no member route.
   */
  function route(who: Who, run: (caller: Principal, body: unknown, c: Context<Env>) => Promise<Outcome<unknown>>, created = false) {
    return async (c: Context<Env>) => {
      const p = await authenticate(c);
      if (p instanceof Response) return p;
      if (p.kind === "app" || (p.kind === "agent" && who === "person")) return refuse(c, "person_required", "this is for the workspace's people");
      if (p.kind === "person" && !hasScope(p.scopes, PERSON_SCOPE)) return refuse(c, "forbidden", `this needs the ${PERSON_SCOPE} scope`);
      if (p.kind === "agent" && !hasScope(p.scopes, AGENT_SCOPE)) return refuse(c, "forbidden", `this needs the ${AGENT_SCOPE} scope`);
      const limited = await byPrincipal(p, "member");
      if (limited) return limited;
      let body: unknown = {};
      if (c.req.method === "POST" || c.req.method === "PUT" || c.req.method === "PATCH") {
        body = await readJson(c);
        if (typeof body === "symbol") return refuse(c, "invalid_request", body === Symbol.for("too-large") ? "the body is too large" : "the body is not JSON");
      }
      return answer(c, await run(p, body, c), created);
    };
  }

  app.get("/health", (c) => c.json({ ok: true, service: "candor" }));
  app.get("/.well-known/admetos-app.json", (c) => c.json(deps.manifest as object));

  app.get("/v1/me", route("person_or_agent", (caller) => service.me(caller)));
  app.get("/v1/settings", route("person", (caller) => service.getSettings(caller)));
  app.put("/v1/settings", route("person", (caller, body) => service.putSettings(caller, body)));

  // Evidence (ADR 0078 decision 4): metadata here, bytes in Candor's app space in Drive.
  app.get("/v1/evidence", route("person", (caller, _b, c) => evidence.list(caller, c.req.query())));
  app.post("/v1/evidence/uploads", route("person", (caller, body) => evidence.startUpload(caller, body), true));
  app.post("/v1/evidence", route("person", (caller, body) => evidence.add(caller, body), true));
  app.get("/v1/evidence/:id", route("person", async (caller, _b, c) => {
    const out = await evidence.get(caller, c.req.param("id"));
    return out.ok ? { ok: true, value: { evidence: out.value } } : out;
  }));
  app.patch("/v1/evidence/:id", route("person", (caller, body, c) => evidence.update(caller, c.req.param("id"), body)));
  app.post("/v1/evidence/:id/withdraw", route("person", (caller, _b, c) => evidence.withdraw(caller, c.req.param("id"))));

  /**
   * A member's preview of the bytes, through the same gate the portal uses (M4): proxied from Drive, never a
   * redirect, never a URL. Served inline only as a PDF or a raster image, in a sandbox; anything else is an
   * attachment. Not a disclosure: members' reads are not in the disclosure log, which records outsiders.
   */
  app.get("/v1/evidence/:id/content", async (c) => {
    const p = await authenticate(c);
    if (p instanceof Response) return p;
    if (p.kind !== "person") return refuse(c, "person_required", "this is for the workspace's people");
    if (!hasScope(p.scopes, PERSON_SCOPE)) return refuse(c, "forbidden", `this needs the ${PERSON_SCOPE} scope`);
    const limited = await byPrincipal(p, "member");
    if (limited) return limited;
    const out = await evidence.open(p.org, c.req.param("id"));
    if (!out.ok) return refuse(c, out.code, out.message);
    const { bytes } = out.value;
    const type = bytes.mediaType.split(";")[0]!.trim().toLowerCase();
    const inline = INLINE_TYPES.has(type);
    const headers: Record<string, string> = {
      "content-type": inline ? type : "application/octet-stream",
      "content-disposition": inline ? "inline" : "attachment",
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      etag: `"${bytes.versionId}"`,
    };
    if (bytes.bytes !== null) headers["content-length"] = String(bytes.bytes);
    return new Response(bytes.body, { status: 200, headers });
  });

  app.post("/mcp", async (c) => {
    const p = await authenticate(c);
    if (p instanceof Response) return p;
    // The gateway calls with an agent's token or a person's carrying installation scopes; a product's own token has no business here.
    if (p.kind === "app") return refuse(c, "forbidden", "products use the HTTP API");
    if (!hasScope(p.scopes, AGENT_SCOPE)) return refuse(c, "forbidden", `this needs the ${AGENT_SCOPE} scope`);
    const limited = await byPrincipal(p, "mcp");
    if (limited) return limited;
    const body = await readJson(c);
    if (typeof body === "symbol" || !body || typeof body !== "object" || Array.isArray(body)) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
    const out = await handleMcp({ evidence }, { caller: p, receipt: receiptOf(c.req.header(RECEIPT_ID_HEADER)) }, body as Record<string, unknown>);
    return out ? c.json(out) : c.body(null, 202);
  });
  app.get("/mcp", (c) => refuse(c, "method_not_allowed", "POST JSON-RPC to this endpoint"));
  app.delete("/mcp", (c) => refuse(c, "method_not_allowed", "POST JSON-RPC to this endpoint"));

  /**
   * The bus's deliveries (specs/events.md): signed with the secret of a
   * subscription Candor holds in the envelope's org, fresh (five minutes),
   * applied once per (org, event id). An event Candor does not act on is
   * acknowledged, so the bus does not retry it.
   */
  app.post("/v1/webhooks/events", async (c) => {
    const limited = await byAddress(c, "inbound");
    if (limited) return limited;
    const text = await c.req.text();
    if (text.length > MAX_BODY_BYTES) return refuse(c, "invalid_request", "the body is too large");
    let parsed: ReturnType<typeof EventEnvelope.safeParse>;
    try {
      parsed = EventEnvelope.safeParse(JSON.parse(text));
    } catch {
      return refuse(c, "unauthorized", "bad signature");
    }
    // An unparseable envelope names no org whose secret could have signed it: refused as unsigned.
    if (!parsed.success) return refuse(c, "unauthorized", "bad signature");
    const e = parsed.data;
    const signature = c.req.header("admetos-signature");
    const nowSeconds = Math.floor(now() / 1000);
    let signed = false;
    for (const secret of await deps.webhookSecrets(e.orgid, e.type)) {
      try {
        await verifyWebhook(secret, text, signature, { nowSeconds });
        signed = true;
        break;
      } catch {
        // try the next subscription's secret
      }
    }
    if (!signed) return refuse(c, "unauthorized", "bad signature");

    const seen = await deps.db.prepare("SELECT 1 AS hit FROM received_events WHERE org_id = ? AND event_id = ?").bind(e.orgid, e.id).first();
    if (seen) return c.json({ ok: true, duplicate: true });
    const plan: { statements: D1PreparedStatement[]; retiredKid?: string; ignored?: string } = (DRIVE_SUBSCRIBED_TYPES as readonly string[]).includes(e.type)
      ? await driveStatements(deps.db, e, now())
      : await lifecycleStatements(deps.db, e, now());
    const mark = deps.db.prepare("INSERT INTO received_events (org_id, event_id, type, received_at) VALUES (?, ?, ?, ?)").bind(e.orgid, e.id, e.type, iso(now()));
    try {
      await deps.db.batch([...plan.statements, mark]);
    } catch (err) {
      // A concurrent delivery of the same event won the dedupe row: this one is a duplicate.
      const again = await deps.db.prepare("SELECT 1 AS hit FROM received_events WHERE org_id = ? AND event_id = ?").bind(e.orgid, e.id).first();
      if (again) return c.json({ ok: true, duplicate: true });
      log.error("applying a delivery failed; the bus retries it", { eventId: e.id, type: e.type, orgId: e.orgid, ...errorFields(err) });
      return refuse(c, "service_unavailable", "try again");
    }
    if (plan.retiredKid) deps.verifier.forget(plan.retiredKid);
    if (plan.ignored) log.info("delivery acknowledged without change", { eventId: e.id, type: e.type, orgId: e.orgid, why: plan.ignored });
    return c.json({ ok: true });
  });

  /** OIDC back-channel logout from Accounts: end the sessions the token names. */
  app.post("/auth/backchannel-logout", async (c) => {
    const limited = await byAddress(c, "inbound");
    if (limited) return limited;
    const text = await c.req.text();
    if (text.length > 16 * 1024) return refuse(c, "invalid_request", "the body is too large");
    const token = new URLSearchParams(text).get("logout_token");
    if (!token) return refuse(c, "invalid_request", "logout_token is required");
    try {
      const claims = await deps.verifier.verifyLogout(token);
      await endSessions(deps.db, claims);
    } catch {
      return refuse(c, "invalid_request", "the logout token is not valid here");
    }
    return c.body(null, 200);
  });

  app.notFound((c) => refuse(c, "not_found", "no such route"));
  app.onError((err, c) => {
    log.error("unhandled", errorFields(err));
    return refuse(c, "candor_unavailable", "something went wrong");
  });

  return { app, service, evidence };
}
