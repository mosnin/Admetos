import { toolDeclarations } from "./tools.js";
import { productAdapter, productRpc } from "@admetos/sdk/mcp-wire";
import { EventEnvelope, hasScope, RECEIPT_ID_HEADER } from "@admetos/contracts";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { addressBucket, memoryLimiter, rateLimitedResponse, tierFor, type RateDecision, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { verifyWebhook } from "@admetos/sdk/webhooks";
import { Hono, type Context } from "hono";
import type { Principal, TokenVerifier } from "./auth.js";
import { unavailableDrive, type DrivePort } from "./drive.js";
import { ERROR_STATUS, fail, ok, type ErrorCode, type Outcome } from "./errors.js";
import { createEvidence, driveStatements, DRIVE_SUBSCRIBED_TYPES } from "./evidence.js";
import { candorUrn, DECLARED_NOUNS, iso, isId, type DeclaredNoun } from "./ids.js";
import { lifecycleStatements } from "./lifecycle.js";
import { DEFAULT_CANDOR_LIMITS, type CandorLimitClass, type CandorLimits } from "./limits.js";
import { handleMcp, receiptOf } from "./mcp.js";
import { admit, endSessions } from "./members.js";
import { createService } from "./service.js";
import { createGrants } from "./grants.js";
import { createDisclosureLog } from "./disclosurelog.js";
import type { GuestMailer } from "./mailer.js";
import { createPortal } from "./portal.js";
import { actorOf, createTrustPages } from "./trustpage.js";
import { eraseViewer, exportViewer, findViewer, type GuestKeys } from "./viewers.js";
import type { Drafter } from "./drafting.js";
import { unavailableWallet, type WalletPort } from "./meter.js";
import { companyOsStatements, COMPANY_OS_SUBSCRIBED_TYPES, createReviews } from "./reviews.js";
import { createSignIn, type SignInConfig } from "./signin.js";
import { createMemberPages, objectPage } from "./memberpages.js";
import { htmlPage, seeOther } from "./shell.js";

const mcpAdapter = productAdapter("candor", toolDeclarations(), { readLedger: "organization" });


const log = createLogger("candor");

/**
 * Candor's HTTP surface (specs/candor.md, "Routes"). M1: health, the
 * manifest, who-am-I, the workspace's settings, the MCP endpoint, the bus's
 * deliveries and back-channel logout. M3: evidence on Drive (list, upload,
 * add, change, withdraw, a member's preview of the bytes) and the
 * `evidence_*` tools. M4: the trust page, the reviewer portal at `/p/*`,
 * access requests and grants, disclosures, viewers' data rights, the
 * access review and log verification. M5: security reviews (import, draft,
 * per-item approval, submit, export), the answer library, Company OS's
 * commits, and the review tools. Sign-in and the member pages: `/auth/login`,
 * `/auth/callback`, `/auth/logout` (src/signin.ts) and `/app` (src/memberpages.ts), and
 * `/o/<kind>/<id>` as a page for a signed-in browser. Every answer carries the platform's
 * security headers and `no-store`; every refusal is one of the closed codes in errors.ts.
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
  /** CANDOR_HMAC_KEY and CANDOR_KEK: guests' identities. Absent, the portal takes no requests. */
  keys?: GuestKeys;
  /** How guests get codes and notices (ADR 0078 decision 9). Absent, the portal takes no requests. */
  mailer?: GuestMailer;
  /** Public keys that check the disclosure log's anchors, by key id. */
  anchorKeys?: ReadonlyMap<string, CryptoKey>;
  /** Candor's own origin, for the portal's same-origin check. */
  publicUrl?: string;
  /** The workspace wallet (decision 15). Absent: every charge waits in the meter outbox. */
  wallet?: WalletPort;
  /** The LLM drafter (decision 13), used only for an opted-in workspace that asks. */
  drafter?: Drafter;
  /** Members' browser sign-in with Accounts (src/signin.ts). Absent: `/auth/login` answers that it is not set up, and `/app` has no way in. */
  signin?: SignInConfig;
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
  const service = createService({ db: deps.db, now, ...(deps.keys ? { keys: deps.keys } : {}) });
  const drive = deps.drive ?? unavailableDrive;
  const evidence = createEvidence({ db: deps.db, drive, now });
  const trustPages = createTrustPages({ db: deps.db, now });
  const reviews = createReviews({ db: deps.db, drive, wallet: deps.wallet ?? unavailableWallet, now, ...(deps.drafter ? { drafter: deps.drafter } : {}) });
  const grants = createGrants({ db: deps.db, drive, now, ...(deps.keys ? { keys: deps.keys } : {}), ...(deps.mailer ? { mailer: deps.mailer } : {}) });
  const portal = createPortal({
    db: deps.db,
    drive,
    evidence,
    limiter,
    now,
    publicUrl: deps.publicUrl ?? "https://candor.sh",
    ...(deps.keys ? { keys: deps.keys } : {}),
    ...(deps.mailer ? { mailer: deps.mailer } : {}),
  });
  const disclosureLog = createDisclosureLog({ db: deps.db, anchorKeys: deps.anchorKeys ?? new Map(), now });
  const logExport = (caller: Principal, query: Record<string, string>) => {
    const num = (v: string | undefined) => (v === undefined ? undefined : /^[0-9]{1,12}$/.test(v) ? Number(v) : NaN);
    return disclosureLog.export(caller, { from: num(query.from), limit: num(query.limit) });
  };
  const signin = createSignIn({ db: deps.db, verifier: deps.verifier, config: deps.signin, publicUrl: deps.publicUrl ?? "https://candor.sh", now });
  const app = new Hono<Env>();

  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
    c.res.headers.set("cache-control", "no-store");
  });

  const refuse = (c: Context, code: ErrorCode, message: string) => c.json({ error: code, message }, ERROR_STATUS[code] as 400);

  function answer<T>(c: Context, out: Outcome<T>, created = false): Response {
    if (out.ok) return c.json(out.value as object, created ? 201 : 200);
    // Billing's refusal passes through unchanged: its status and body, the x402 challenge included.
    if (out.code === "billing_refused" && out.billing) return c.json((out.billing.body ?? { error: out.code, message: out.message }) as object, out.billing.status);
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
  async function byPrincipal(p: Principal, cls: CandorLimitClass, rpc?: { id: string | number | null }): Promise<Response | undefined> {
    const tier = tierFor(limits, cls, p.org);
    try {
      const d = await limiter.take(`org:${p.org}`, [
        { key: `candor:${cls}:p:${p.org}:${p.kind}:${p.id}`, max: tier.principal, windowSeconds: limits.windowSeconds },
        { key: `candor:${cls}:org:${p.org}`, max: tier.org, windowSeconds: limits.windowSeconds },
      ]);
      // A JSON-RPC request is refused in JSON-RPC (ADR 0062): code -32029 with `data.retryAfter`, and its id.
      return d.ok ? undefined : rateLimitedResponse(d.retryAfterSeconds, rpc ? { rpc } : {});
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
      verified = await deps.verifier.verify(token, c.req.path === "/mcp" ? c.req.raw : undefined);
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

  // Members' browser sign-in (src/signin.ts) and their pages (src/memberpages.ts).
  app.get("/", async (c) => {
    if (await signin.member(c.req.raw)) return seeOther("/app");
    return htmlPage(200, "Candor", `<h1>Candor</h1><p>Share security evidence under NDA, prove who saw it, and answer security reviews from approved sources.</p><p><a class="action" href="/auth/login">Sign in with Admetos</a></p>`);
  });
  app.get("/auth/login", async (c) => (await byAddress(c, "unauthenticated")) ?? signin.login(c.req.raw));
  app.get("/auth/callback", async (c) => (await byAddress(c, "unauthenticated")) ?? signin.callback(c.req.raw));
  app.post("/auth/logout", async (c) => (await byAddress(c, "unauthenticated")) ?? signin.logout(c.req.raw));
  app.route(
    "/app",
    createMemberPages({ db: deps.db, signin, grants, trustPages, reviews, evidence, service, log: disclosureLog, publicUrl: deps.publicUrl ?? "https://candor.sh", limit: (p) => byPrincipal(p, "member") }),
  );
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

  // Access requests and grants (decisions 7 and 10). Deciding, revoking and suspending are a person's.
  app.get("/v1/access_requests", route("person", (caller, _b, c) => grants.listRequests(caller, c.req.query())));
  app.post("/v1/access_requests/:id/decide", route("person", (caller, body, c) => grants.decide(caller, (c.req.param("id") ?? ""), body)));
  app.post("/v1/grants/:id/revoke", route("person", (caller, _b, c) => grants.revoke(caller, (c.req.param("id") ?? ""))));
  app.post("/v1/grants/:id/suspend", route("person", (caller, _b, c) => grants.suspend(caller, (c.req.param("id") ?? ""))));
  app.post("/v1/grants/:id/resume", route("person", (caller, _b, c) => grants.resume(caller, (c.req.param("id") ?? ""))));
  app.get("/v1/disclosures", route("person", (caller, _b, c) => grants.disclosures(caller, c.req.query())));

  /** The quarterly access review as CSV: members' roles and outside reviewers' grants (by pseudonym and domain). */
  app.get("/v1/access_review.csv", async (c) => {
    const p = await authenticate(c);
    if (p instanceof Response) return p;
    if (p.kind !== "person") return refuse(c, "person_required", "a person exports the access review");
    if (!hasScope(p.scopes, PERSON_SCOPE)) return refuse(c, "forbidden", `this needs the ${PERSON_SCOPE} scope`);
    const limited = await byPrincipal(p, "member");
    if (limited) return limited;
    const out = await grants.accessReviewCsv(p);
    if (!out.ok) return refuse(c, out.code, out.message);
    return new Response(out.value, { status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="candor-access-review.csv"' } });
  });

  // The trust page: anyone proposes, an owner or admin publishes or rolls back.
  app.get("/v1/trust_page", route("person", (caller) => trustPages.get(caller)));
  app.get("/v1/trust_page/preview", route("person", async (caller, _b, c) => {
    const content = await trustPages.previewContent(caller, c.req.query("changeset"));
    if (!content.ok) return content;
    const items = [];
    for (const id of content.value.evidence) {
      const e = await evidence.find(caller.org, id);
      if (e) items.push({ id: e.id, title: e.title, tier: e.tier, status: e.status, listedOnPortal: e.status === "active" });
    }
    return { ok: true, value: { content: content.value, evidence: items } };
  }));
  app.post("/v1/trust_page/changesets", route("person", (caller, body) => trustPages.propose(caller, body), true));
  app.post("/v1/trust_page/publish", route("person", (caller, body) => trustPages.publish(caller, body)));
  app.post("/v1/trust_page/rollback", route("person", (caller, body) => trustPages.rollback(caller, body)));
  app.post("/v1/trust_page/withdraw", route("person", (caller) => trustPages.withdraw(caller)));

  // Security reviews (decisions 7, 12, 13, 16): import, draft, a person approves each item, a person submits.
  app.get("/v1/reviews", route("person", (caller, _b, c) => reviews.list(caller, c.req.query())));
  app.post("/v1/reviews", route("person", (caller, body) => reviews.import(caller, body), true));
  app.get("/v1/reviews/:id", route("person", (caller, _b, c) => reviews.get(caller, c.req.param("id"))));
  app.post("/v1/reviews/:id/draft", route("person", (caller, body, c) => reviews.draft(caller, c.req.param("id"), body)));
  app.post("/v1/reviews/:id/items/:item/approve", route("person", (caller, body, c) => reviews.approveItem(caller, c.req.param("id"), c.req.param("item"), body)));
  app.patch("/v1/reviews/:id", route("person", (caller, body, c) => reviews.setRecipient(caller, c.req.param("id"), body)));
  app.post("/v1/reviews/:id/submit", route("person", (caller, body, c) => reviews.submit(caller, c.req.param("id"), body)));
  app.post("/v1/reviews/:id/archive", route("person", (caller, _b, c) => reviews.archive(caller, c.req.param("id"))));
  app.get("/v1/reviews/:id/answers.csv", async (c) => {
    const p = await authenticate(c);
    if (p instanceof Response) return p;
    if (p.kind !== "person") return refuse(c, "person_required", "a person exports a review");
    if (!hasScope(p.scopes, PERSON_SCOPE)) return refuse(c, "forbidden", `this needs the ${PERSON_SCOPE} scope`);
    const limited = await byPrincipal(p, "member");
    if (limited) return limited;
    const out = await reviews.exportCsv(p, c.req.param("id"));
    if (!out.ok) return refuse(c, out.code, out.message);
    return new Response(out.value, { status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="candor-review-answers.csv"' } });
  });

  // The answer library (decision 12): proposals by anyone, approval and retirement by an owner or admin, as a person.
  app.get("/v1/answers", route("person", (caller, _b, c) => reviews.listAnswers(caller, c.req.query())));
  app.post("/v1/answers", route("person", (caller, body) => reviews.propose(caller, body), true));
  app.post("/v1/answers/:id/approve", route("person", (caller, body, c) => reviews.approveAnswer(caller, c.req.param("id"), body)));
  app.post("/v1/answers/:id/retire", route("person", (caller, _b, c) => reviews.retireAnswer(caller, c.req.param("id"))));

  // Guests' data rights (ADR 0020): find by address, export, erase. Both export and erasure are logged.
  const admin = (caller: Principal) => caller.kind === "person" && (caller.role === "owner" || caller.role === "admin");
  app.get("/v1/viewers", route("person", async (caller, _b, c) => {
    if (!admin(caller)) return fail("forbidden", "an owner or admin answers data requests");
    if (!deps.keys) return fail("service_unavailable", "guest keys are not configured");
    const email = c.req.query("email") ?? "";
    if (!email.includes("@") || email.length > 254) return fail("invalid_request", "email: an address");
    return ok({ viewer: await findViewer(deps.db, deps.keys, caller.org, email) });
  }));
  app.get("/v1/viewers/:id/export", route("person", async (caller, _b, c) => {
    if (!admin(caller)) return fail("forbidden", "an owner or admin answers data requests");
    if (!deps.keys) return fail("service_unavailable", "guest keys are not configured");
    const id = (c.req.param("id") ?? "");
    const out = isId("viewer", id) ? await exportViewer(deps.db, deps.keys, caller.org, id, actorOf(caller), now()) : null;
    return out ? ok(out) : fail("not_found", "no such viewer");
  }));
  app.post("/v1/viewers/:id/erase", route("person", async (caller, _b, c) => {
    if (!admin(caller)) return fail("forbidden", "an owner or admin answers data requests");
    const id = (c.req.param("id") ?? "");
    const erased = isId("viewer", id) ? await eraseViewer(deps.db, caller.org, id, actorOf(caller), now()) : false;
    if (!erased) return fail("not_found", "no such viewer");
    const { results } = await deps.db.prepare("SELECT id FROM grants WHERE org_id = ? AND viewer_id = ?").bind(caller.org, id).all<{ id: string }>();
    for (const g of results) await grants.deleteRenditions(caller.org, g.id);
    return ok({ erased: true });
  }));

  app.get("/v1/log/verify", route("person", async (caller, _b, c) => {
    const num = (v: string | undefined) => (v === undefined ? undefined : /^[0-9]{1,12}$/.test(v) ? Number(v) : NaN);
    return disclosureLog.verify(caller, { from: num(c.req.query("from")), to: num(c.req.query("to")) });
  }));

  /**
   * The whole disclosure log, a page at a time (specs/candor.md, "Disclosure log"): an owner or admin, as a person.
   * Each page is itself logged (`log.exported`) before it is returned.
   */
  app.get("/v1/log/export", route("person", async (caller, _b, c) => logExport(caller, c.req.query())));

  // A declared object's URL (the manifest's `objects`, ADR 0015): what Accounts' resolver opens for an Inbox card.
  // A member's token reads where the record lives in Candor's API; the record must be in the caller's workspace.
  // A browser (no bearer token) with a member's session gets the record's page; without one, a page request signs in first.
  app.get("/o/:kind/:id", async (c, next) => {
    if (c.req.header("authorization")) return next();
    const m = await signin.member(c.req.raw);
    if (m) {
      const limited = await byPrincipal(m.principal, "member");
      return limited ?? objectPage(deps.db, m, c.req.param("kind"), c.req.param("id"));
    }
    if ((c.req.header("accept") ?? "").includes("text/html")) return seeOther(`/auth/login?${new URLSearchParams({ return_to: new URL(c.req.url).pathname })}`);
    return next();
  });
  app.get("/o/:kind/:id", route("person", async (caller, _b, c) => {
    const kind = c.req.param("kind") as DeclaredNoun;
    const id = c.req.param("id") ?? "";
    const at = OBJECT_ROWS[kind];
    if (!(DECLARED_NOUNS as readonly string[]).includes(kind) || !at || !isId(kind, id)) return fail("not_found", "no such record");
    const row = await deps.db.prepare(`SELECT ${at.select} AS ref FROM ${at.table} WHERE org_id = ? AND ${at.column} = ?`).bind(caller.org, id).first<{ ref: string | null }>();
    if (!row) return fail("not_found", "no such record");
    return ok({ object: { kind, id, urn: candorUrn(kind, id) }, href: at.href(id, row.ref) });
  }));

  // The reviewer portal (decision 3): guests and the public, never a token.
  app.route("/p", portal);

  app.post("/mcp", async (c) => {
    const p = await authenticate(c);
    if (p instanceof Response) {
      // An MCP client learns from the challenge that it needs a bearer token (RFC 6750, the MCP check's auth.missing-token-401).
      if (p.status === 401) p.headers.set("www-authenticate", 'Bearer error="invalid_token"');
      return p;
    }
    // The gateway calls with an agent's token or a person's carrying installation scopes; a product's own token has no business here.
    if (p.kind === "app") return refuse(c, "forbidden", "products use the HTTP API");
    if (!hasScope(p.scopes, AGENT_SCOPE)) return refuse(c, "forbidden", `this needs the ${AGENT_SCOPE} scope`);
    // The body (already capped) is read first, so a refusal for rate can name the request's id.
    const body = await readJson(c);
    const rpcId = body && typeof body === "object" && !Array.isArray(body) ? (body as { id?: unknown }).id : undefined;
    const limited = await byPrincipal(p, "mcp", { id: typeof rpcId === "string" || typeof rpcId === "number" ? rpcId : null });
    if (limited) return limited;
    if (typeof body === "symbol" || !body || typeof body !== "object" || Array.isArray(body)) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
    const services = { evidence, reviews, grants, trustPages, log: disclosureLog };
    const caller = { caller: p, receipt: receiptOf(c.req.header(RECEIPT_ID_HEADER)) };
    return productRpc(c.req.raw, body, mcpAdapter, deps.db,
      () => handleMcp(services, caller, body as Record<string, unknown>),
      list => handleMcp(services, caller, list));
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
      : (COMPANY_OS_SUBSCRIBED_TYPES as readonly string[]).includes(e.type)
        ? await companyOsStatements(deps.db, e, now())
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
    if (plan.retiredKid) {
      deps.verifier.forget(plan.retiredKid);
      deps.signin?.idTokenKeys.forget?.(plan.retiredKid);
    }
    if (plan.ignored) log.info("delivery acknowledged without change", { eventId: e.id, type: e.type, orgId: e.orgid, why: plan.ignored });
    return c.json({ ok: true });
  });

  /** OIDC back-channel logout from Accounts: end the sessions the token names (by `sid`, which sign-in stored), so `/app` lets them in no more. */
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

  return { app, service, evidence, grants, trustPages, reviews };
}

/** Where each declared noun's record lives, and the API path that reads it. */
const OBJECT_ROWS: Record<DeclaredNoun, { table: string; column: string; select: string; href: (id: string, ref: string | null) => string }> = {
  trust_page: { table: "trust_pages", column: "id", select: "id", href: () => "/v1/trust_page" },
  changeset: { table: "changesets", column: "id", select: "id", href: () => "/v1/trust_page" },
  evidence: { table: "evidence", column: "id", select: "id", href: (id) => `/v1/evidence/${id}` },
  answer: { table: "answers", column: "id", select: "id", href: () => "/v1/answers" },
  review: { table: "reviews", column: "id", select: "id", href: (id) => `/v1/reviews/${id}` },
  review_item: { table: "review_items", column: "item_id", select: "review_id", href: (_id, review) => `/v1/reviews/${review}` },
  access_request: { table: "access_requests", column: "id", select: "id", href: () => "/v1/access_requests" },
  disclosure: { table: "disclosures", column: "id", select: "id", href: () => "/v1/disclosures" },
};
