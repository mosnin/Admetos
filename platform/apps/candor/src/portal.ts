import { addressBucket, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { Hono, type Context } from "hono";
import { checkGrant, normalizeEmail, type GrantOutcome } from "./core/access.js";
import { b64url, keyedHash, randomBytes, sha256Hex, timingSafeEqual } from "./core/crypto.js";
import { defaultFlow, resolveCurrent, type FlowState } from "./core/flows.js";
import { themeSchema, themeToCss, type Theme } from "./core/theme.js";
import type { DriveBytes, DrivePort } from "./drive.js";
import { fileIdOf } from "./drive.js";
import { ERROR_STATUS, PORTAL_ERROR_STATUS, type ErrorCode, type PortalErrorCode } from "./errors.js";
import { type Evidence, type EvidenceService } from "./evidence.js";
import { ACCESS_EVENT_TYPES, PORTAL_EVENT_TYPES } from "./events.js";
import { addressAllowed, companyName, countRead, domainRules, heldBack, issueGrant, raiseSignal, readGrant, readRequest, requestEvent, SYSTEM, type GrantRow, type RequestRow } from "./grants.js";
import { BYTES_CSP, clientAddress, esc, newNonce, pageCsp, PORTAL_HEADERS, readBody, sameOrigin } from "./http.js";
import { iso, isId, newId } from "./ids.js";
import { appendLog } from "./log.js";
import { codeMail, type GuestMailer } from "./mailer.js";
import { enqueueIf } from "./outbox.js";
import { publishedPage, type TrustPageContent } from "./trustpage.js";
import { ensureViewer, ipHash, viewerEmail, type GuestKeys } from "./viewers.js";
import { MAX_WATERMARK_BYTES, watermark, WATERMARKABLE } from "./watermark.js";

const log = createLogger("candor");

/**
 * The reviewer portal at `/p/<slug>` (ADR 0078 decisions 3, 9, 10 and 11;
 * specs/candor.md "Routes"). Written new for Candor: server-rendered pages
 * with no script at all, each answering JSON as well when asked.
 *
 * - `GET /p/<slug>`: the published trust page; `public` evidence opens here
 *   with no sign-in, the rest can be requested.
 * - `POST /request`: an address and the items wanted. A code is emailed; an
 *   address the workspace's lists refuse gets the same answer and a decoy
 *   code nobody holds, so the portal never says whether an address is
 *   allowed (decision 9, ADR 0014).
 * - `POST /code`: the code. Proven, the guest gets a viewer, a request and a
 *   session cookie for this portal only.
 * - `POST /nda`: the NDA's current revision accepted, recorded (append-only)
 *   and logged. `nda`-tier items are then granted; `approval`-tier items
 *   wait for a person, as a `work` card in the Inbox.
 * - `GET /e/<id>` and `/e/<id>/bytes`: the viewer page and the bytes, through
 *   the grant gate, the evidence gate, a view cap counted atomically with
 *   the disclosure log entry, the signals, and a watermarked copy where one
 *   is required.
 * - `POST /logout`.
 *
 * A guest holds no Admetos token (decision 3): the session is an opaque
 * random value, stored as a keyed hash, in an `HttpOnly`, `Secure`,
 * `SameSite=Strict` cookie scoped to this portal's path, bound to one org and
 * one request. A request carrying a bearer token is refused here.
 */
export interface PortalDeps {
  db: D1Database;
  drive: DrivePort;
  evidence: EvidenceService;
  limiter: RateLimiter;
  now: () => number;
  publicUrl: string;
  /** Both, or the portal takes no requests (the trust page still shows). */
  keys?: GuestKeys;
  mailer?: GuestMailer;
}

export const SESSION_COOKIE = "cnd_g";
export const SESSION_MS = 12 * 3600_000;
export const CODE_MS = 15 * 60_000;
export const CODE_TRIES = 5;
/** ADR 0014's code limits and the portal's own (specs/candor.md, "Limits"). */
export const PORTAL_LIMITS = {
  perAddressMinute: 60,
  perOrgMinute: 600,
  codePerAddressMinute: 1,
  codePerAddressHour: 10,
  codePerNetworkHour: 100,
  /** Code guesses per network address, each counted before it is checked. */
  guessesPerNetworkMinute: 60,
} as const;

const INLINE_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);

type Code = ErrorCode | PortalErrorCode;
const statusOf = (code: Code): number => (code in PORTAL_ERROR_STATUS ? PORTAL_ERROR_STATUS[code as PortalErrorCode] : ERROR_STATUS[code as ErrorCode]);

const MESSAGES: Partial<Record<Code, string>> = {
  code_expired: "That code has expired or was already used. Ask for a new one.",
  wrong_code: "That code is not right. Check the email and try again.",
  too_many_attempts: "Too many tries. Ask for a new code in a minute.",
  nda_required: "Accept the NDA to continue.",
  awaiting_approval: "Your request is waiting for the company to approve it. You will get an email when it is decided.",
  access_ended: "This access has ended.",
  unauthorized: "Ask for access first.",
  not_found: "Not found.",
  rate_limited: "Too many requests. Wait a minute and try again.",
};

interface Org {
  id: string;
  slug: string;
  ndaRevision: number;
  ndaHash: string | null;
}

interface Session {
  idHash: string;
  viewerId: string;
  requestId: string;
  pseudonym: string;
}

/** Six digits, uniformly drawn. */
function sixDigits(): string {
  const max = 4_294_967_296 - (4_294_967_296 % 1_000_000);
  for (;;) {
    const n = new DataView(randomBytes(4).buffer).getUint32(0);
    if (n < max) return String(n % 1_000_000).padStart(6, "0");
  }
}

const RequestBody = {
  parse(v: Record<string, unknown>): { email: string; evidenceIds: string[]; reason: string | null } | null {
    const email = typeof v.email === "string" ? normalizeEmail(v.email) : "";
    if (!/^[^\s@]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,63}$/.test(email) || email.length > 254) return null;
    const raw = v.evidenceIds ?? v.evidenceId;
    const ids = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).filter((x): x is string => typeof x === "string");
    if (ids.length === 0 || ids.length > 50 || !ids.every((id) => isId("evidence", id))) return null;
    const reason = typeof v.reason === "string" && v.reason.trim() ? v.reason.trim().slice(0, 500) : null;
    return { email, evidenceIds: [...new Set(ids)], reason };
  },
};

export function createPortal(deps: PortalDeps) {
  const { db, now } = deps;
  const app = new Hono();

  // ---- small helpers -------------------------------------------------------------------

  const wantsJson = (c: Context) => (c.req.header("content-type") ?? "").startsWith("application/json") || (c.req.header("accept") ?? "").includes("application/json");

  function page(c: Context, status: number, title: string, body: string, theme?: Theme) {
    const nonce = newNonce();
    const t = theme ?? themeSchema.parse({});
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title><style nonce="${nonce}">${themeToCss(t)}${BASE_CSS}</style></head><body><main>${body}</main><footer><p>${esc(t.copy.footer)}</p><p class="muted">Watermarks on these documents deter and trace copying; they do not prevent it.</p></footer></body></html>`;
    return new Response(html, { status, headers: { ...PORTAL_HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": pageCsp(nonce) } });
  }

  function refuse(c: Context, code: Code, org?: Org, theme?: Theme): Response {
    const message = MESSAGES[code] ?? "That did not work.";
    if (wantsJson(c)) return new Response(JSON.stringify({ error: code, message }), { status: statusOf(code), headers: { ...PORTAL_HEADERS, "content-type": "application/json" } });
    const back = org ? `<p><a href="/p/${esc(org.slug)}">Back</a></p>` : "";
    return page(c, statusOf(code), "Candor", `<h1>${esc(message)}</h1>${back}`, theme);
  }

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...PORTAL_HEADERS, "content-type": "application/json", ...headers } });

  /**
   * Work that must not shape the answer's timing (a code mail goes out only for an allowed address): handed to
   * the runtime to finish after the response, or awaited where there is no runtime context (tests, a script).
   */
  async function background(c: Context, task: () => Promise<void>): Promise<void> {
    let ctx: { waitUntil(p: Promise<unknown>): void } | undefined;
    try {
      ctx = c.executionCtx;
    } catch {
      ctx = undefined;
    }
    const run = task().catch((err) => log.error("background work failed", { event: "candor.portal_background_failed", ...errorFields(err) }));
    if (ctx) ctx.waitUntil(run);
    else await run;
  }

  async function orgOf(slug: string): Promise<Org | null> {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return null;
    const r = await db
      .prepare("SELECT s.org_id, s.slug, s.nda_revision, s.nda_text_hash FROM org_settings s WHERE s.slug = ? AND NOT EXISTS (SELECT 1 FROM ended_orgs e WHERE e.org_id = s.org_id)")
      .bind(slug)
      .first<{ org_id: string; slug: string; nda_revision: number; nda_text_hash: string | null }>();
    return r ? { id: r.org_id, slug: r.slug, ndaRevision: r.nda_revision, ndaHash: r.nda_text_hash } : null;
  }

  async function limited(scope: string, limits: { key: string; max: number; windowSeconds: number }[], failClosed: boolean): Promise<number | null> {
    try {
      const d = await deps.limiter.take(scope, limits);
      return d.ok ? null : d.retryAfterSeconds;
    } catch (err) {
      log.error("rate limiter unavailable", { event: "candor.ratelimit_unavailable", class: "portal", failed: failClosed ? "closed" : "open", ...errorFields(err) });
      return failClosed ? 5 : null;
    }
  }

  function rateLimited(c: Context, retryAfter: number) {
    if (wantsJson(c)) return json(429, { error: "rate_limited", retryAfter }, { "retry-after": String(retryAfter) });
    const r = page(c, 429, "Candor", `<h1>${esc(MESSAGES.rate_limited)}</h1>`);
    r.headers.set("retry-after", String(retryAfter));
    return r;
  }

  const cookiePath = (org: Org) => `/p/${org.slug}`;
  function sessionCookie(org: Org, token: string, maxAgeSeconds: number) {
    return `${SESSION_COOKIE}=${token}; Path=${cookiePath(org)}; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
  }

  async function session(c: Context, org: Org): Promise<Session | null> {
    if (!deps.keys) return null;
    const raw = (c.req.header("cookie") ?? "").split(/;\s*/).find((p) => p.startsWith(`${SESSION_COOKIE}=`));
    const token = raw?.slice(SESSION_COOKIE.length + 1) ?? "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const idHash = await keyedHash(deps.keys.hmac, "session", `${org.id}/${token}`);
    const r = await db
      .prepare(
        `SELECT s.id_hash, s.viewer_id, s.request_id, v.pseudonym FROM viewer_sessions s JOIN viewers v ON v.org_id = s.org_id AND v.id = s.viewer_id
         WHERE s.id_hash = ? AND s.org_id = ? AND s.ended_at IS NULL AND s.expires_at > ? AND v.erased_at IS NULL`,
      )
      .bind(idHash, org.id, iso(now()))
      .first<{ id_hash: string; viewer_id: string; request_id: string | null; pseudonym: string }>();
    if (!r || !r.request_id) return null;
    return { idHash: r.id_hash, viewerId: r.viewer_id, requestId: r.request_id, pseudonym: r.pseudonym };
  }

  /** Where a request stands, by the default access flow (`src/core/flows.ts`). */
  async function standing(org: Org, r: RequestRow): Promise<{ step: "nda" | "approval" | "granted" | "ended"; grant: GrantRow | null }> {
    if (r.state === "denied" || r.state === "expired") return { step: "ended", grant: null };
    if (r.state === "granted") {
      const g = await readGrant(db, org.id, r.grant_id);
      return { step: g && g.state === "active" && g.expires_at > iso(now()) ? "granted" : "ended", grant: g };
    }
    const s: FlowState = { requested: true, emailVerified: true, ndaAccepted: r.nda_accepted_at ? (r.nda_revision ?? 0) : 0, ndaRevision: org.ndaRevision, approved: false, tier: r.tier, emailDomain: null };
    const at = resolveCurrent(defaultFlow(), s).node;
    return { step: at.type === "agreement" ? "nda" : "approval", grant: null };
  }

  async function pageContent(org: Org): Promise<{ content: TrustPageContent; theme: Theme } | null> {
    const p = await publishedPage(db, org.id);
    if (!p) return null;
    return { content: p.content, theme: themeSchema.parse(p.content.theme) };
  }

  /** The published page's items that are in service now, in the page's order. */
  async function listed(org: Org, content: TrustPageContent): Promise<{ id: string; title: string; tier: string; allowDownload: boolean }[]> {
    if (!content.evidence.length) return [];
    const marks = content.evidence.map(() => "?").join(", ");
    const at = iso(now());
    const { results } = await db
      .prepare(
        `SELECT id, title, tier, allow_download FROM evidence WHERE org_id = ? AND id IN (${marks}) AND status = 'active'
         AND (valid_from IS NULL OR valid_from <= ?) AND (valid_until IS NULL OR valid_until > ?)`,
      )
      .bind(org.id, ...content.evidence, at, at)
      .all<{ id: string; title: string; tier: string; allow_download: number }>();
    const byId = new Map(results.map((r) => [r.id, r]));
    return content.evidence.flatMap((id) => {
      const r = byId.get(id);
      return r ? [{ id: r.id, title: r.title, tier: r.tier, allowDownload: r.allow_download === 1 }] : [];
    });
  }

  // ---- routes ------------------------------------------------------------------------

  app.use("/:slug/*", async (c, next) => {
    // A member's or an agent's token has no business here (decision 3); members preview at /v1/trust_page/preview.
    if (c.req.header("authorization")) return refuse(c, "forbidden");
    if (c.req.method === "POST" && !sameOrigin(c.req.raw, deps.publicUrl)) return refuse(c, "forbidden");
    const ip = addressBucket(clientAddress(c.req.raw));
    const wait = await limited(`portal:${ip}`, [{ key: `candor:portal:ip:${ip}`, max: PORTAL_LIMITS.perAddressMinute, windowSeconds: 60 }], c.req.method === "POST");
    if (wait) return rateLimited(c, wait);
    await next();
  });
  app.use("/:slug", async (c, next) => {
    if (c.req.header("authorization")) return refuse(c, "forbidden");
    await next();
  });

  async function trustPage(c: Context) {
    const org = await orgOf(c.req.param("slug")!);
    if (!org) return refuse(c, "not_found");
    const p = await pageContent(org);
    if (!p) return refuse(c, "not_found", undefined);
    const items = await listed(org, p.content);
    const s = await session(c, org);
    let mine: { step: string; evidenceIds: string[] } | null = null;
    if (s) {
      const r = await readRequest(db, org.id, s.requestId);
      if (r) mine = { step: (await standing(org, r)).step, evidenceIds: JSON.parse(r.evidence_ids_json) as string[] };
    }
    const open = org.ndaRevision > 0 && Boolean(deps.keys && deps.mailer);
    if (wantsJson(c)) return json(200, { company: p.content.company, sections: p.content.sections, evidence: items.map((i) => ({ id: i.id, title: i.title, tier: i.tier })), requests: open ? "open" : "closed", session: mine });
    const { content, theme } = p;
    const pub = items.filter((i) => i.tier === "public");
    const gated = items.filter((i) => i.tier !== "public");
    const body = [
      `<header><h1>${esc(theme.copy.headline)}</h1><p class="company">${esc(content.company)}</p>${theme.copy.subheadline ? `<p class="muted">${esc(theme.copy.subheadline)}</p>` : ""}</header>`,
      ...content.sections.map((sec) => `<section id="${esc(sec.id)}"><h2>${esc(sec.title)}</h2>${paragraphs(sec.body)}</section>`),
      pub.length ? `<section><h2>Public documents</h2><ul>${pub.map((i) => `<li><a href="/p/${esc(org.slug)}/e/${esc(i.id)}">${esc(i.title)}</a></li>`).join("")}</ul></section>` : "",
      mine ? sessionBlock(org, mine, items) : "",
      gated.length
        ? open
          ? `<section><h2>Documents under NDA</h2><form method="post" action="/p/${esc(org.slug)}/request"><ul class="plain">${gated
              .map((i) => `<li><label><input type="checkbox" name="evidenceIds" value="${esc(i.id)}"> ${esc(i.title)}${i.tier === "approval" ? ' <span class="muted">(needs approval)</span>' : ""}</label></li>`)
              .join("")}</ul><label>Work email <input type="email" name="email" required maxlength="254" autocomplete="email"></label><label>Why you need them (optional) <textarea name="reason" maxlength="500"></textarea></label><button type="submit">Email me a code</button></form></section>`
          : `<section><h2>Documents under NDA</h2><p class="muted">Requests are not open yet.</p></section>`
        : "",
    ].join("");
    return page(c, 200, content.company, body, theme);
  }
  app.get("/:slug", trustPage);
  app.get("/:slug/", trustPage);

  /** A guest's request: answers the same whatever the address, and sends a code only to one the lists allow. */
  app.post("/:slug/request", async (c) => {
    const org = await orgOf(c.req.param("slug"));
    if (!org) return refuse(c, "not_found");
    if (!deps.keys || !deps.mailer || org.ndaRevision === 0) return refuse(c, "service_unavailable", org);
    const keys = deps.keys;
    const b = await readBody(c.req.raw);
    if (!b.ok) return refuse(c, "invalid_request", org);
    const input = RequestBody.parse(b.value);
    if (!input) return refuse(c, "invalid_request", org);
    const p = await pageContent(org);
    const gated = p ? (await listed(org, p.content)).filter((i) => i.tier !== "public").map((i) => i.id) : [];
    if (!input.evidenceIds.every((id) => gated.includes(id))) return refuse(c, "invalid_request", org);

    const emailHmac = await keyedHash(keys.hmac, "email", `${org.id}/${input.email}`);
    const ip = clientAddress(c.req.raw);
    const ipH = await ipHash(keys, org.id, ip);
    // A limiter keeps one set of counters per scope, so the network's hourly limit has a scope of its own: it holds
    // across every workspace, not once in each (specs/candor.md, Limits).
    const bucket = addressBucket(ip);
    const wait =
      (await limited(`portal:codeip:${bucket}`, [{ key: `candor:code:ip60:${bucket}`, max: PORTAL_LIMITS.codePerNetworkHour, windowSeconds: 3600 }], true)) ??
      (await limited(
        `portal:code:${org.id}`,
        [
          { key: `candor:code:addr1:${emailHmac}`, max: PORTAL_LIMITS.codePerAddressMinute, windowSeconds: 60 },
          { key: `candor:code:addr60:${emailHmac}`, max: PORTAL_LIMITS.codePerAddressHour, windowSeconds: 3600 },
          { key: `candor:portal:org:${org.id}`, max: PORTAL_LIMITS.perOrgMinute, windowSeconds: 60 },
        ],
        true,
      ));
    if (wait) return rateLimited(c, wait);

    const allowed = await addressAllowed(db, keys, org.id, input.email);
    // A refused address gets a decoy code nobody holds: every later answer reads the same (decision 9).
    const code = sixDigits();
    const stored = allowed ? code : sixDigits() + b64url(randomBytes(8));
    const at = now();
    await db
      .prepare(
        `INSERT INTO otp_codes (org_id, email_hmac, code_hash, expires_at, attempts, ip_hmac, created_at, evidence_ids_json, reason) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)
         ON CONFLICT (org_id, email_hmac) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, ip_hmac = excluded.ip_hmac,
           created_at = excluded.created_at, evidence_ids_json = excluded.evidence_ids_json, reason = excluded.reason`,
      )
      .bind(org.id, emailHmac, await keyedHash(keys.hmac, "otp", `${org.id}/${emailHmac}/${stored}`), iso(at + CODE_MS), ipH, iso(at), JSON.stringify(input.evidenceIds), input.reason)
      .run();
    // The mail goes out after the answer, so how long the answer takes says nothing about the address (decision 9).
    const mailer = deps.mailer;
    if (allowed) {
      await background(c, async () => {
        try {
          await mailer.send(codeMail(input.email, p!.content.company, code));
        } catch (err) {
          log.error("a guest code was not sent", { event: "candor.guest_code_unsent", orgId: org.id, ...errorFields(err) });
        }
      });
    }
    if (wantsJson(c)) return json(202, { status: "code_sent" });
    return page(
      c,
      202,
      "Check your email",
      `<h1>Check your email</h1><p>If the address can be given access, a six-digit code is on its way. It expires in 15 minutes.</p><form method="post" action="/p/${esc(org.slug)}/code"><input type="hidden" name="email" value="${esc(input.email)}"><label>Code <input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code"></label><button type="submit">Continue</button></form>`,
      p?.theme,
    );
  });

  /** The code: proven once, within 15 minutes and 5 tries. The guest's request is made only now. */
  app.post("/:slug/code", async (c) => {
    const org = await orgOf(c.req.param("slug"));
    if (!org) return refuse(c, "not_found");
    if (!deps.keys) return refuse(c, "service_unavailable", org);
    const keys = deps.keys;
    const b = await readBody(c.req.raw);
    if (!b.ok) return refuse(c, "invalid_request", org);
    const email = typeof b.value.email === "string" ? normalizeEmail(b.value.email) : "";
    const code = typeof b.value.code === "string" ? b.value.code.trim() : "";
    if (!email || !/^[0-9]{6}$/.test(code)) return refuse(c, "invalid_request", org);
    const ip = clientAddress(c.req.raw);
    const emailHmac = await keyedHash(keys.hmac, "email", `${org.id}/${email}`);
    // Every guess counts against its network's limit before it is checked, right or wrong, so the limit bounds
    // guessing itself rather than only the answers to wrong guesses.
    const bucket = addressBucket(ip);
    const wait = await limited(`portal:guess:${bucket}`, [{ key: `candor:codeguess:ip:${bucket}`, max: PORTAL_LIMITS.guessesPerNetworkMinute, windowSeconds: 60 }], true);
    if (wait) return rateLimited(c, wait);
    // One of the code's tries is claimed atomically before the comparison: guesses sent at once cannot share a try,
    // so a code is compared at most CODE_TRIES times whatever the concurrency.
    const at0 = iso(now());
    const row = await db
      .prepare("UPDATE otp_codes SET attempts = attempts + 1 WHERE org_id = ? AND email_hmac = ? AND attempts < ? AND expires_at > ? RETURNING code_hash, attempts, evidence_ids_json, reason")
      .bind(org.id, emailHmac, CODE_TRIES, at0)
      .first<{ code_hash: string; attempts: number; evidence_ids_json: string; reason: string | null }>();
    if (!row) {
      const spent = await db.prepare("SELECT attempts, expires_at FROM otp_codes WHERE org_id = ? AND email_hmac = ?").bind(org.id, emailHmac).first<{ attempts: number; expires_at: string }>();
      if (spent) await db.prepare("DELETE FROM otp_codes WHERE org_id = ? AND email_hmac = ? AND (attempts >= ? OR expires_at <= ?)").bind(org.id, emailHmac, CODE_TRIES, at0).run();
      return refuse(c, spent && spent.expires_at > at0 ? "too_many_attempts" : "code_expired", org);
    }
    const given = await keyedHash(keys.hmac, "otp", `${org.id}/${emailHmac}/${code}`);
    if (!timingSafeEqual(given, row.code_hash)) {
      if (row.attempts < CODE_TRIES) return refuse(c, "wrong_code", org);
      await db.prepare("DELETE FROM otp_codes WHERE org_id = ? AND email_hmac = ? AND code_hash = ?").bind(org.id, emailHmac, row.code_hash).run();
      return refuse(c, "too_many_attempts", org);
    }
    // Single use: whoever deletes the row proved it, and only within the tries it claimed.
    const used = await db.prepare("DELETE FROM otp_codes WHERE org_id = ? AND email_hmac = ? AND code_hash = ? AND attempts <= ?").bind(org.id, emailHmac, row.code_hash, CODE_TRIES).run();
    if (!used.meta.changes) return refuse(c, "code_expired", org);

    const evidenceIds = JSON.parse(row.evidence_ids_json) as string[];
    const tiers = await db
      .prepare(`SELECT tier FROM evidence WHERE org_id = ? AND id IN (${evidenceIds.map(() => "?").join(", ")}) AND status = 'active'`)
      .bind(org.id, ...evidenceIds)
      .all<{ tier: string }>();
    if (tiers.results.length !== evidenceIds.length || tiers.results.some((t) => t.tier === "public")) return refuse(c, "not_found", org);
    const viewer = await ensureViewer(db, keys, org.id, email, now());
    const token = b64url(randomBytes(32));
    const at = iso(now());
    const idHash = await keyedHash(keys.hmac, "session", `${org.id}/${token}`);
    const cookie = sessionCookie(org, token, SESSION_MS / 1000);
    const ipH = await ipHash(keys, org.id, ip);
    const openSession = (requestId: string) =>
      db
        .prepare("INSERT INTO viewer_sessions (org_id, id_hash, viewer_id, grant_id, request_id, ip_hmac, expires_at, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)")
        .bind(org.id, idHash, viewer.id, requestId, ipH, iso(now() + SESSION_MS), at);

    // A reviewer who signs in again reaches what they already have: a live grant, or a request still in progress,
    // that covers every item asked for. Sessions are short and grants are long, so without this a reviewer whose
    // session ended could never reach their grant again, nor one a person approved after it ended.
    const prior = await reusableRequest(org, viewer.id, evidenceIds);
    if (prior) {
      await openSession(prior).run();
      const s: Session = { idHash, viewerId: viewer.id, requestId: prior, pseudonym: viewer.pseudonym };
      const res = await afterStep(c, org, s);
      res.headers.set("set-cookie", cookie);
      return res;
    }

    // A reviewer whose access was revoked or suspended does not get `nda`-tier access back by asking again: a person decides.
    const tier = tiers.results.some((t) => t.tier === "approval") || (await heldBack(db, org.id, viewer.id)) ? "approval" : "nda";
    const requestId = newId("access_request");
    await db.batch([
      db
        .prepare("INSERT INTO access_requests (org_id, id, viewer_id, evidence_ids_json, reason, state, grant_id, tier, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)")
        .bind(org.id, requestId, viewer.id, JSON.stringify(evidenceIds), row.reason, newId("grant"), tier, at),
      openSession(requestId),
    ]);
    if (wantsJson(c)) return json(200, { status: "nda_required", nda: await ndaOf(org) }, { "set-cookie": cookie });
    const res = await ndaPage(c, org);
    res.headers.set("set-cookie", cookie);
    return res;
  });

  /**
   * The viewer's request a new session should continue, if any: an active, unexpired grant covering every item
   * asked for, else the newest pending request covering them. A suspended, revoked or expired grant is not
   * continued; asking again then goes to a person.
   */
  async function reusableRequest(org: Org, viewerId: string, asked: readonly string[]): Promise<string | null> {
    const at = iso(now());
    const { results } = await db
      .prepare(
        `SELECT r.id, r.state, coalesce(g.evidence_ids_json, r.evidence_ids_json) AS covers FROM access_requests r
         LEFT JOIN grants g ON g.org_id = r.org_id AND g.id = r.grant_id
         WHERE r.org_id = ? AND r.viewer_id = ? AND (r.state = 'pending' OR (r.state = 'granted' AND g.state = 'active' AND g.expires_at > ?))
         ORDER BY CASE r.state WHEN 'granted' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 50`,
      )
      .bind(org.id, viewerId, at)
      .all<{ id: string; state: string; covers: string }>();
    for (const r of results) {
      const covers = new Set(JSON.parse(r.covers) as string[]);
      if (asked.every((id) => covers.has(id))) return r.id;
    }
    return null;
  }

  async function ndaOf(org: Org) {
    const r = await db.prepare("SELECT revision, text, text_hash FROM nda_texts WHERE org_id = ? AND revision = ?").bind(org.id, org.ndaRevision).first<{ revision: number; text: string; text_hash: string }>();
    return r ? { revision: r.revision, text: r.text, hash: r.text_hash } : null;
  }

  async function ndaPage(c: Context, org: Org) {
    const nda = await ndaOf(org);
    const p = await pageContent(org);
    if (!nda) return refuse(c, "service_unavailable", org);
    return page(
      c,
      200,
      "Non-disclosure agreement",
      `<h1>Non-disclosure agreement</h1><p class="muted">Revision ${nda.revision}</p><div class="nda">${paragraphs(nda.text)}</div><form method="post" action="/p/${esc(org.slug)}/nda"><input type="hidden" name="revision" value="${nda.revision}"><label><input type="checkbox" name="accept" value="true" required> I accept this agreement</label><button type="submit">Accept</button></form>`,
      p?.theme,
    );
  }

  /** The NDA, accepted at the current revision: recorded, logged, then the request moves on. */
  app.post("/:slug/nda", async (c) => {
    const org = await orgOf(c.req.param("slug"));
    if (!org) return refuse(c, "not_found");
    const s = await session(c, org);
    if (!s) return refuse(c, "unauthorized", org);
    const b = await readBody(c.req.raw);
    if (!b.ok) return refuse(c, "invalid_request", org);
    const accept = b.value.accept === true || b.value.accept === "true";
    const revision = Number(b.value.revision);
    const nda = await ndaOf(org);
    if (!nda) return refuse(c, "service_unavailable", org);
    if (!accept || revision !== nda.revision) {
      if (wantsJson(c)) return json(PORTAL_ERROR_STATUS.nda_required, { error: "nda_required", message: MESSAGES.nda_required, nda });
      return ndaPage(c, org);
    }
    const r = await readRequest(db, org.id, s.requestId);
    if (!r) return refuse(c, "access_ended", org);
    // A pending request accepts the current revision: the first time, or again after the workspace published a newer one.
    if (r.state === "pending" && (!r.nda_accepted_at || (r.nda_revision ?? 0) < nda.revision)) {
      const at = iso(now());
      const ip = clientAddress(c.req.raw);
      const country = /^[A-Z]{2}$/.test(c.req.header("cf-ipcountry") ?? "") ? c.req.header("cf-ipcountry")! : null;
      const guard = { sql: "EXISTS (SELECT 1 FROM access_requests WHERE org_id = ? AND id = ? AND state = 'pending' AND (nda_accepted_at IS NULL OR coalesce(nda_revision, 0) < ?))", args: [org.id, r.id, nda.revision] as (string | number)[] };
      const accepted = requestEvent(PORTAL_EVENT_TYPES.ndaAccepted, r, "active", `nda:${nda.revision}`, { grantId: r.grant_id, ndaHash: nda.hash });
      await appendLog(
        db,
        org.id,
        { action: "nda.accepted", actor: { type: "guest", id: s.pseudonym }, subject: r.grant_id, data: { request: r.id, revision: nda.revision, ndaHash: nda.hash } },
        {
          now: now(),
          guard,
          with: [
            enqueueIf(db, accepted, now(), guard),
            db
              .prepare(`INSERT INTO nda_acceptances (org_id, grant_id, viewer_id, nda_hash, nda_revision, at, ip_hmac, country) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`)
              .bind(org.id, r.grant_id, s.viewerId, nda.hash, nda.revision, at, deps.keys ? await ipHash(deps.keys, org.id, ip) : null, country, ...guard.args),
            db
              .prepare("UPDATE access_requests SET nda_revision = ?, nda_accepted_at = ? WHERE org_id = ? AND id = ? AND state = 'pending' AND (nda_accepted_at IS NULL OR coalesce(nda_revision, 0) < ?)")
              .bind(nda.revision, at, org.id, r.id, nda.revision),
          ],
        },
      );
      await moveOn(org, s, r.id);
    }
    return afterStep(c, org, s);
  });

  /**
   * After the NDA: the request's items are read again as they stand now (still on the published page, still
   * active, at their current tier), so an item raised to `approval` or delisted meanwhile is not granted on the
   * tier the code was proven at. `nda`-tier items are then granted at once when the lists allow the address and
   * the reviewer has no revoked or suspended grant; a revoked or suspended reviewer, or an `approval` item, goes
   * to a person as a work card; an address the lists now refuse is denied, so no request waits unseen.
   */
  async function moveOn(org: Org, s: Session, requestId: string) {
    let r = await readRequest(db, org.id, requestId);
    if (!r || r.state !== "pending" || !r.nda_accepted_at) return;
    const pendingGuard = { sql: "EXISTS (SELECT 1 FROM access_requests WHERE org_id = ? AND id = ? AND state = 'pending')", args: [org.id, r.id] as (string | number)[] };
    const p = await pageContent(org);
    const gated = new Map((p ? await listed(org, p.content) : []).filter((i) => i.tier !== "public").map((i) => [i.id, i.tier]));
    const wanted = JSON.parse(r.evidence_ids_json) as string[];
    const keep = wanted.filter((id) => gated.has(id));
    if (!keep.length) {
      // Nothing asked for is on offer any more: the request ends, said once.
      await db.batch([
        enqueueIf(db, requestEvent(ACCESS_EVENT_TYPES.expired, r, "canceled", "expired"), now(), pendingGuard),
        db.prepare("UPDATE access_requests SET state = 'expired', decided_at = ? WHERE org_id = ? AND id = ? AND state = 'pending'").bind(iso(now()), org.id, r.id),
      ]);
      return;
    }
    const tier: RequestRow["tier"] = r.tier === "approval" || keep.some((id) => gated.get(id) === "approval") ? "approval" : "nda";
    if (keep.length !== wanted.length || tier !== r.tier) {
      await db.prepare("UPDATE access_requests SET evidence_ids_json = ?, tier = ? WHERE org_id = ? AND id = ? AND state = 'pending'").bind(JSON.stringify(keep), tier, org.id, r.id).run();
      r = await readRequest(db, org.id, r.id);
      if (!r || r.state !== "pending") return;
    }
    let toPerson = r.tier === "approval";
    if (!toPerson) {
      const email = deps.keys ? await viewerEmail(db, deps.keys, org.id, s.viewerId) : null;
      if (!email || !(await addressAllowed(db, deps.keys, org.id, email))) {
        // The lists no longer allow this address: denied now, rather than left waiting with no card.
        await db.batch([
          enqueueIf(db, requestEvent(ACCESS_EVENT_TYPES.denied, r, "canceled", "denied"), now(), pendingGuard),
          db.prepare("UPDATE access_requests SET state = 'denied', decided_by = ?, decided_at = ? WHERE org_id = ? AND id = ? AND state = 'pending'").bind(SYSTEM.id, iso(now()), org.id, r.id),
        ]);
        return;
      }
      if (await heldBack(db, org.id, s.viewerId)) toPerson = true;
      else if (await issueGrant(db, r, SYSTEM, "candor", {}, now())) return;
    }
    // A person decides: the work card goes to the Inbox from the outbox, once.
    const now2 = await readRequest(db, org.id, r.id);
    if (!toPerson || !now2 || now2.state !== "pending") return;
    const guardCard = { sql: "EXISTS (SELECT 1 FROM access_requests WHERE org_id = ? AND id = ? AND state = 'pending' AND work_urn IS NULL)", args: [org.id, r.id] as (string | number)[] };
    await db.batch([
      enqueueIf(db, requestEvent(ACCESS_EVENT_TYPES.requested, now2, "open", "requested", { evidenceCount: (JSON.parse(now2.evidence_ids_json) as string[]).length }), now(), guardCard),
      db.prepare("UPDATE access_requests SET tier = 'approval', work_urn = ? WHERE org_id = ? AND id = ? AND state = 'pending' AND work_urn IS NULL").bind(`urn:admetos:candor:access_request:${r.id}`, org.id, r.id),
    ]);
  }

  /** Answer where the guest's request stands now. */
  async function afterStep(c: Context, org: Org, s: Session) {
    const r = await readRequest(db, org.id, s.requestId);
    if (!r) return refuse(c, "access_ended", org);
    const st = await standing(org, r);
    if (st.step === "nda") return wantsJson(c) ? json(PORTAL_ERROR_STATUS.nda_required, { error: "nda_required", message: MESSAGES.nda_required, nda: await ndaOf(org) }) : ndaPage(c, org);
    if (st.step === "approval") return refuse(c, "awaiting_approval", org, (await pageContent(org))?.theme);
    if (st.step === "ended") return refuse(c, "access_ended", org);
    const ids = JSON.parse(st.grant!.evidence_ids_json) as string[];
    if (wantsJson(c)) return json(200, { status: "granted", evidenceIds: ids, expiresAt: st.grant!.expires_at });
    return new Response(null, { status: 303, headers: { ...PORTAL_HEADERS, location: `/p/${org.slug}` } });
  }

  app.get("/:slug/state", async (c) => {
    const org = await orgOf(c.req.param("slug"));
    if (!org) return refuse(c, "not_found");
    const s = await session(c, org);
    if (!s) return refuse(c, "unauthorized", org);
    return afterStep(c, org, s);
  });

  app.post("/:slug/logout", async (c) => {
    const org = await orgOf(c.req.param("slug"));
    if (!org) return refuse(c, "not_found");
    const s = await session(c, org);
    if (s) await db.prepare("UPDATE viewer_sessions SET ended_at = ? WHERE id_hash = ? AND org_id = ? AND ended_at IS NULL").bind(iso(now()), s.idHash, org.id).run();
    const clear = `${SESSION_COOKIE}=; Path=${cookiePath(org)}; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
    if (wantsJson(c)) return json(200, { status: "signed_out" }, { "set-cookie": clear });
    return new Response(null, { status: 303, headers: { ...PORTAL_HEADERS, location: `/p/${org.slug}`, "set-cookie": clear } });
  });

  // ---- reading evidence ------------------------------------------------------------------

  type Gate = { ok: true; evidence: Evidence; grant: GrantRow | null; session: Session | null } | { ok: false; res: Response };

  /** Who may read item `id` now, before any byte moves: a public listed item, or a grant that passes the gate. */
  async function gate(c: Context, org: Org, id: string, download: boolean): Promise<Gate> {
    if (!isId("evidence", id)) return { ok: false, res: refuse(c, "not_found", org) };
    const p = await pageContent(org);
    const ev = await db.prepare("SELECT tier, allow_download FROM evidence WHERE org_id = ? AND id = ?").bind(org.id, id).first<{ tier: string; allow_download: number }>();
    if (!ev) return { ok: false, res: refuse(c, "not_found", org) };
    if (ev.tier === "public") {
      // Public means listed on the published page; an unlisted item is not public yet.
      if (!p || !p.content.evidence.includes(id)) return { ok: false, res: refuse(c, "not_found", org) };
      if (download && !ev.allow_download) return { ok: false, res: refuse(c, "forbidden", org) };
      const found = await deps.evidence.find(org.id, id);
      return found ? { ok: true, evidence: found, grant: null, session: null } : { ok: false, res: refuse(c, "not_found", org) };
    }
    const s = await session(c, org);
    if (!s || !deps.keys) return { ok: false, res: refuse(c, "unauthorized", org) };
    const r = await readRequest(db, org.id, s.requestId);
    if (!r) return { ok: false, res: refuse(c, "access_ended", org) };
    if (r.state !== "granted") {
      const st = await standing(org, r);
      return { ok: false, res: refuse(c, st.step === "nda" ? "nda_required" : st.step === "approval" ? "awaiting_approval" : "access_ended", org) };
    }
    const g = await readGrant(db, org.id, r.grant_id);
    if (!g) return { ok: false, res: refuse(c, "access_ended", org) };
    const email = await viewerEmail(db, deps.keys, org.id, s.viewerId);
    if (!email) return { ok: false, res: refuse(c, "access_ended", org) };
    // An address the workspace refused, singly or by domain, reads nothing more, whatever its grant says.
    if (!(await addressAllowed(db, deps.keys, org.id, email))) return { ok: false, res: refuse(c, "access_ended", org) };
    const out: GrantOutcome = checkGrant(
      await domainRules(db, org.id),
      { state: g.state, email, evidenceIds: JSON.parse(g.evidence_ids_json) as string[], expiresAt: Date.parse(g.expires_at), maxViews: g.max_views, allowDownload: g.allow_download === 1 && ev.allow_download === 1, ndaRevision: g.nda_revision },
      { now: now(), evidenceId: id, verifiedEmail: email, ndaAccepted: r.nda_revision ?? 0, views: g.views, download },
    );
    if (out.status === "needs") return { ok: false, res: refuse(c, out.requirement === "agreement" ? "nda_required" : "unauthorized", org) };
    if (out.status === "denied") return { ok: false, res: refuse(c, out.reason === "not_covered" ? "not_found" : out.reason === "download_off" ? "forbidden" : "access_ended", org) };
    const found = await deps.evidence.find(org.id, id);
    return found ? { ok: true, evidence: found, grant: g, session: s } : { ok: false, res: refuse(c, "not_found", org) };
  }

  /** The viewer page: the document in a frame from Candor's own origin; a download link only where allowed. */
  app.get("/:slug/e/:id", async (c) => {
    const org = await orgOf(c.req.param("slug"));
    if (!org) return refuse(c, "not_found");
    const id = c.req.param("id");
    const g = await gate(c, org, id, false);
    if (!g.ok) return g.res;
    const canDownload = g.evidence.allowDownload && (g.grant ? g.grant.allow_download === 1 : true);
    if (wantsJson(c)) return json(200, { evidence: { id: g.evidence.id, title: g.evidence.title, tier: g.evidence.tier }, download: canDownload, watermarked: g.grant ? g.grant.watermark === 1 || g.evidence.watermark : false });
    const p = await pageContent(org);
    const base = `/p/${esc(org.slug)}/e/${esc(id)}/bytes`;
    return page(
      c,
      200,
      g.evidence.title,
      `<p><a href="/p/${esc(org.slug)}">Back</a></p><h1>${esc(g.evidence.title)}</h1>${g.grant && (g.grant.watermark === 1 || g.evidence.watermark) ? '<p class="muted">This copy is watermarked for you. Watermarks deter and trace copying.</p>' : ""}<iframe class="doc" src="${base}" title="${esc(g.evidence.title)}"></iframe>${canDownload ? `<p><a href="${base}?download=1">Download</a></p>` : ""}`,
      p?.theme,
    );
  });

  /** The bytes, once the gates pass: proxied from Drive, watermarked where required, and logged before they leave. */
  app.get("/:slug/e/:id/bytes", async (c) => {
    const org = await orgOf(c.req.param("slug"));
    if (!org) return refuse(c, "not_found");
    const id = c.req.param("id");
    let download = c.req.query("download") === "1";
    let g = await gate(c, org, id, download);
    if (!g.ok) return g.res;
    const opened = await deps.evidence.open(org.id, id);
    if (!opened.ok) return refuse(c, opened.code === "drive_unavailable" ? "drive_unavailable" : "not_found", org);
    const { evidence, bytes } = opened.value;
    // A type a browser cannot show inline leaves as a file whatever the query says, so it is a download: it passes
    // the download switch and counts as one. A copy that is watermarked becomes a PDF and is shown, not saved.
    const willStamp = g.grant ? g.grant.watermark === 1 || evidence.watermark : false;
    if (!download && !willStamp && !INLINE_TYPES.has(bytes.mediaType.split(";")[0]!.trim().toLowerCase())) {
      download = true;
      g = await gate(c, org, id, true);
      if (!g.ok) {
        await bytes.body.cancel().catch(() => undefined);
        return g.res;
      }
    }

    // Public evidence: no grant, no guest, nothing to record about anyone.
    if (!g.grant || !g.session) return serve(bytes.body, bytes.mediaType, bytes.versionId, download, bytes.bytes);

    const grant = g.grant;
    const s = g.session;
    const keys = deps.keys!;
    const ipH = await ipHash(keys, org.id, clientAddress(c.req.raw));
    const signal = await countRead(db, org.id, grant.id, download, ipH, now());
    if (signal) {
      await bytes.body.cancel().catch(() => undefined);
      await raiseSignal(db, org.id, grant.id, signal, now());
      return refuse(c, "access_ended", org);
    }

    let body: ReadableStream | Uint8Array = bytes.body;
    let mediaType = bytes.mediaType;
    let length = bytes.bytes;
    if (grant.watermark === 1 || evidence.watermark) {
      const stamped = await renditionFor(org, grant, s, evidence, bytes);
      if (!stamped) return refuse(c, "not_found", org);
      body = stamped;
      mediaType = "application/pdf";
      length = stamped.length;
    }

    // The read is recorded before it is served: one log entry, the disclosure row and the view count, together,
    // and only while the grant is still active, unexpired and under its cap.
    const at = iso(now());
    const existing = await db
      .prepare("SELECT id FROM disclosures WHERE org_id = ? AND session_hash = ? AND evidence_id = ? AND evidence_version = ? AND ip_hmac = ?")
      .bind(org.id, s.idHash, id, evidence.driveVersionId ?? "", ipH)
      .first<{ id: string }>();
    const disclosureId = existing?.id ?? newId("disclosure");
    const guard = {
      sql: "EXISTS (SELECT 1 FROM grants WHERE org_id = ? AND id = ? AND state = 'active' AND expires_at > ? AND (max_views IS NULL OR views < max_views))",
      args: [org.id, grant.id, at] as (string | number)[],
    };
    const recorded = await appendLog(
      db,
      org.id,
      { action: download ? "evidence.downloaded" : "evidence.viewed", actor: { type: "guest", id: s.pseudonym }, subject: id, data: { grant: grant.id, version: evidence.driveVersionId ?? "", disclosure: disclosureId, watermarked: body instanceof Uint8Array } },
      {
        now: now(),
        guard,
        with: [
          db
            .prepare(
              `INSERT INTO disclosures (org_id, id, grant_id, evidence_id, evidence_version, viewer_id, session_hash, ip_hmac, views, downloads, first_at, last_at)
               SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}
               ON CONFLICT (org_id, session_hash, evidence_id, evidence_version, ip_hmac) DO UPDATE SET views = views + excluded.views, downloads = downloads + excluded.downloads, last_at = max(last_at, excluded.last_at), reported_at = NULL`,
            )
            .bind(org.id, disclosureId, grant.id, id, evidence.driveVersionId ?? "", s.viewerId, s.idHash, ipH, download ? 0 : 1, download ? 1 : 0, at, at, ...guard.args),
          db.prepare("UPDATE grants SET views = views + 1 WHERE org_id = ? AND id = ? AND state = 'active' AND expires_at > ? AND (max_views IS NULL OR views < max_views)").bind(org.id, grant.id, at),
        ],
      },
    );
    if (!recorded.appended) {
      if (body instanceof ReadableStream) await body.cancel().catch(() => undefined);
      return refuse(c, "access_ended", org);
    }
    return serve(body, mediaType, evidence.driveVersionId ?? "", download, length);
  });

  function serve(body: ReadableStream | Uint8Array, mediaType: string, versionId: string, download: boolean, length: number | null) {
    const type = mediaType.split(";")[0]!.trim().toLowerCase();
    const inline = !download && INLINE_TYPES.has(type);
    const headers: Record<string, string> = {
      ...PORTAL_HEADERS,
      "content-type": inline || download ? type || "application/octet-stream" : "application/octet-stream",
      "content-disposition": inline ? "inline" : "attachment",
      "content-security-policy": BYTES_CSP,
      "x-frame-options": "SAMEORIGIN",
      "x-content-type-options": "nosniff",
      etag: `"${versionId}"`,
    };
    if (length !== null) headers["content-length"] = String(length);
    return new Response(body as BodyInit, { status: 200, headers });
  }

  /**
   * The watermarked copy of `evidence` for this grant: the one already in Drive for this evidence version, or a
   * new one, stamped, written to Candor's app space, recorded and logged. Null when the item cannot be stamped.
   */
  async function renditionFor(org: Org, grant: GrantRow, s: Session, evidence: Evidence, original: DriveBytes): Promise<Uint8Array | null> {
    const version = evidence.driveVersionId ?? "";
    const have = await db
      .prepare("SELECT drive_urn, rendition_version FROM renditions WHERE org_id = ? AND grant_id = ? AND evidence_id = ? AND evidence_version = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1")
      .bind(org.id, grant.id, evidence.id, version)
      .first<{ drive_urn: string; rendition_version: string | null }>();
    if (have?.rendition_version) {
      const fileId = fileIdOf(have.drive_urn);
      const read = fileId ? await deps.drive.read(org.id, fileId, have.rendition_version) : null;
      if (read?.ok) {
        await original.body.cancel().catch(() => undefined);
        return new Uint8Array(await new Response(read.value.body).arrayBuffer());
      }
    }
    const type = original.mediaType.split(";")[0]!.trim().toLowerCase();
    if (!WATERMARKABLE.has(type) || (original.bytes !== null && original.bytes > MAX_WATERMARK_BYTES)) {
      await original.body.cancel().catch(() => undefined);
      return null;
    }
    const raw = new Uint8Array(await new Response(original.body).arrayBuffer());
    let stamped: Uint8Array;
    try {
      stamped = await watermark(raw, type, { pseudonym: s.pseudonym, company: await companyName(db, org.id), at: iso(now()) });
    } catch (err) {
      log.error("watermarking failed; not served", { event: "candor.watermark_failed", orgId: org.id, ...errorFields(err) });
      return null;
    }
    const renditionId = newId("rendition");
    const up = await deps.drive.upload(org.id, { name: `candor-${renditionId}.pdf`, data: stamped, mediaType: "application/pdf" });
    if (up.ok) {
      await appendLog(db, org.id, { action: "rendition.created", actor: { type: "system", id: "candor" }, subject: renditionId, data: { grant: grant.id, evidence: evidence.id, version, digest: (await sha256Hex(stamped)).slice(0, 32) } }, {
        now: now(),
        with: [
          db
            .prepare("INSERT INTO renditions (org_id, id, grant_id, evidence_id, drive_urn, evidence_version, rendition_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(org.id, renditionId, grant.id, evidence.id, up.value.urn, version, up.value.versionId, iso(now())),
        ],
      });
    }
    // A copy Drive did not take is served from memory and never stored, so there is nothing left to delete.
    return stamped;
  }

  return app;
}

// ---- markup --------------------------------------------------------------------------------

/** Paragraphs of a section's body, escaped; the member pages' preview renders sections the same way. */
export function paragraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function sessionBlock(org: Org, mine: { step: string; evidenceIds: string[] }, items: { id: string; title: string }[]): string {
  const titles = new Map(items.map((i) => [i.id, i.title]));
  const signOut = `<form method="post" action="/p/${esc(org.slug)}/logout"><button type="submit">Sign out</button></form>`;
  if (mine.step === "granted") {
    return `<section class="mine"><h2>Your access</h2><ul>${mine.evidenceIds.map((id) => `<li><a href="/p/${esc(org.slug)}/e/${esc(id)}">${esc(titles.get(id) ?? "Document")}</a></li>`).join("")}</ul>${signOut}</section>`;
  }
  const text = mine.step === "nda" ? `<a href="/p/${esc(org.slug)}/state">Accept the NDA</a> to continue.` : mine.step === "approval" ? "Your request is waiting for approval." : "This access has ended.";
  return `<section class="mine"><h2>Your request</h2><p>${text}</p>${signOut}</section>`;
}

/** The portal's stylesheet over the theme's variables; the member pages' preview of the trust page uses it too. */
export const BASE_CSS =
  "*{box-sizing:border-box}body{margin:0;background:var(--cnd-bg);color:var(--cnd-text);font-family:var(--cnd-font);line-height:1.5}" +
  "main{max-width:52rem;margin:0 auto;padding:calc(var(--cnd-pad)*3) var(--cnd-pad)}footer{max-width:52rem;margin:0 auto;padding:var(--cnd-pad);font-size:.85rem}" +
  "h1{margin:0 0 .25rem}h2{margin-top:2rem}.muted{color:var(--cnd-muted)}.company{font-weight:600}" +
  "section{background:var(--cnd-surface);border-radius:var(--cnd-radius);padding:var(--cnd-pad);margin:var(--cnd-pad) 0}" +
  "a{color:var(--cnd-primary)}ul.plain{list-style:none;padding:0}label{display:block;margin:.5rem 0}" +
  "input[type=email],input[name=code],textarea{display:block;width:100%;padding:.5rem;border:1px solid var(--cnd-muted);border-radius:var(--cnd-radius);font:inherit}" +
  "button{background:var(--cnd-primary);color:var(--cnd-on-primary);border:0;border-radius:var(--cnd-radius);padding:.6rem 1rem;font:inherit;cursor:pointer}" +
  "iframe.doc{width:100%;height:80vh;border:1px solid var(--cnd-muted);border-radius:var(--cnd-radius)}.nda{max-height:50vh;overflow:auto;background:var(--cnd-bg);padding:var(--cnd-pad)}";
