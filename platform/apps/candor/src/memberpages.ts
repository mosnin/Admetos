import { Hono, type Context } from "hono";
import type { Principal } from "./auth.js";
import { themeSchema, themeToCss, themeWarnings } from "./core/theme.js";
import { ERROR_STATUS, type Outcome } from "./errors.js";
import { EVIDENCE_TIERS, MAX_PAGE_UPLOAD_BYTES, type Evidence, type EvidenceService } from "./evidence.js";
import type { Grants } from "./grants.js";
import { esc, newNonce, pageCsp, readBody } from "./http.js";
import { candorUrn, DECLARED_NOUNS, isId, type DeclaredNoun } from "./ids.js";
import type { DisclosureLog } from "./disclosurelog.js";
import { MAX_EXPORT } from "./log.js";
import { BASE_CSS, paragraphs } from "./portal.js";
import type { ReviewService } from "./reviews.js";
import type { Service, Settings } from "./service.js";
import { csrfField, htmlPage, MEMBER_PAGE_HEADERS, seeOther } from "./shell.js";
import type { Member, SignIn } from "./signin.js";
import { TrustPageContent, type TrustPages } from "./trustpage.js";
import { editorContent, trustEditor } from "./trust-editor.js";
import { QUESTIONNAIRE_LIMITS } from "./core/questionnaire.js";
import { METERS, PRICES } from "./meter.js";

/**
 * Candor's own pages for the workspace's people, at `/app` (ADR 0078 decisions 7 and 15; specs/candor.md "Member sign-in and pages"): what a
 * person does that only a person may do, reached with a browser session from `/auth/login` instead of a bearer
 * token. Server-rendered, no script at all, one nonce'd style block (`pageCsp`); every value is escaped, and a
 * question or a reviewer's reason (the counterparty's words) is shown as text, never acted on.
 *
 * Every page reads and writes through the same services the `/v1` routes call, with the session's principal,
 * so the rules are the same ones (owners and admins decide, publish, approve and submit; cite or reject; at
 * most once). Every form posts `application/x-www-form-urlencoded` with the session's CSRF token, from
 * Candor's own origin, and answers with a 303 back to the page (post/redirect/get) or a page naming the refusal.
 *
 * - `/app`: what waits for a person, and the access review CSV.
 * - `/app/access`: access requests (grant with terms, or deny) and grants (suspend, resume, revoke).
 * - `/app/trust-page`: the page's state, proposals (preview, publish), a new proposal, roll back, withdraw;
 *   `/app/trust-page/preview` renders the content as reviewers would see it, with the page's theme.
 * - `/app/reviews`, `/app/reviews/:id`: draft, approve an item's draft as shown, reject it by answering in
 *   one's own words with citations, name the recipient, submit; the answers CSV.
 * - `/app/log`: verify the disclosure log's chain and anchors; `POST /app/log/export.json`: an owner's or admin's
 *   export of the whole chain, a page at a time, itself logged.
 * - `/app/evidence`, `/app/evidence/:id`: the evidence with its ids and URNs (what trust page content and
 *   citations name); an owner or admin uploads a file into Candor's space in Drive and adds it, adds a file
 *   already there, changes an item, confirms a new Drive version after looking at it, withdraws; a preview of
 *   the confirmed bytes.
 * - `/app/settings`: the portal address and its URL, the NDA text (a new text is the next revision), retention,
 *   domain lists and the drafting opt-in.
 * - `/o/<kind>/<id>` (app.ts): a declared object's page for a signed-in browser.
 */
export interface MemberPagesDeps {
  db: D1Database;
  signin: SignIn;
  grants: Grants;
  trustPages: TrustPages;
  reviews: ReviewService;
  evidence: EvidenceService;
  service: Service;
  log: DisclosureLog;
  /** Candor's own origin: the portal's address is `<publicUrl>/p/<slug>`. */
  publicUrl: string;
  /** The member route limit (per person and workspace); a Response when it refuses. */
  limit(p: Principal): Promise<Response | undefined>;
}

type Env = { Variables: { member: Member } };

/** Body limit for native member forms. */
const MAX_FORM_BYTES = 128 * 1024;

const price = (micros: number) => (micros / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const isAdmin = (p: Principal) => p.role === "owner" || p.role === "admin";

/** Notices after a form succeeded, by a fixed key: nothing from the request is reflected. */
const DONE: Record<string, string> = {
  granted: "Access granted.",
  denied: "Request denied.",
  revoked: "Access revoked: the reviewer's sessions ended and their watermarked copies were deleted.",
  suspended: "Access suspended.",
  resumed: "Access resumed.",
  proposed: "Change proposed.",
  published: "Trust page published.",
  rolled_back: "Trust page rolled back.",
  withdrawn: "Trust page withdrawn.",
  imported: "Questionnaire imported.",
  drafted: "Drafting finished.",
  approved: "Answer approved.",
  recipient: "Recipient saved.",
  submitted: "Review submitted.",
  evidence_added: "Evidence added.",
  evidence_updated: "Evidence changed.",
  evidence_confirmed: "The file's current version is confirmed and served.",
  evidence_withdrawn: "Evidence withdrawn: it is no longer served to anyone.",
  settings: "Settings saved.",
};

/** Media types a member's preview shows in the page; everything else downloads. Never SVG or HTML. */
const INLINE_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Read at most `max` bytes of a body; null when it is longer. */
async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) (out.set(c, at), (at += c.length));
  return out;
}

export function createMemberPages(deps: MemberPagesDeps) {
  const { db, signin } = deps;
  const app = new Hono<Env>();
  const portalUrl = (slug: string) => `${deps.publicUrl.replace(/\/+$/, "")}/p/${slug}`;

  const page = (c: Context<Env>, title: string, body: string, status = 200) => {
    const m = c.get("member");
    const done = DONE[c.req.query("done") ?? ""];
    return htmlPage(status, title, `${done ? `<p class="notice" role="status">${esc(done)}</p>` : ""}${body}`, { nav: { csrf: m.csrf, name: m.session.name, role: m.principal.role, path: c.req.path } });
  };

  const refusal = (c: Context<Env>, out: { code: keyof typeof ERROR_STATUS; message: string }, back: string) =>
    page(c, "That did not work", `<h1>That did not work</h1><p class="error" role="alert">${esc(out.message)}</p><p><a href="${esc(back)}">Back</a></p>`, ERROR_STATUS[out.code]);

  /** A form post's outcome: back to the page with a notice, or the refusal. */
  const after = (c: Context<Env>, out: Outcome<unknown>, back: string, done: string) => (out.ok ? seeOther(`${back}${back.includes("?") ? "&" : "?"}done=${done}`) : refusal(c, out, back));

  // Who: a live session, admitted now. A page without one goes to sign-in and comes back; a form is refused.
  app.use("*", async (c, next) => {
    const m = await signin.member(c.req.raw);
    if (!m) {
      if (c.req.method === "GET" || c.req.method === "HEAD") {
        const u = new URL(c.req.url);
        return seeOther(`/auth/login?${new URLSearchParams({ return_to: u.pathname + u.search })}`);
      }
      return htmlPage(401, "Sign in", `<h1>Your session has ended</h1><p><a href="/auth/login">Sign in again</a></p>`);
    }
    const limited = await deps.limit(m.principal);
    if (limited) return limited;
    c.set("member", m);
    await next();
  });

  /** The form of a post that came from this session's own page; a Response when it did not. */
  async function form(c: Context<Env>): Promise<Record<string, unknown> | Response> {
    if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) return htmlPage(415, "That did not work", "<h1>Send the page's form</h1>");
    const b = await readBody(c.req.raw, MAX_FORM_BYTES);
    if (!b.ok) return htmlPage(b.status, "That did not work", `<h1>${esc(b.message)}</h1>`);
    if (!signin.formAllowed(c.req.raw, c.get("member"), b.value)) return htmlPage(403, "That did not work", "<h1>This form did not come from Candor's own page</h1><p>Reload the page and try again.</p>");
    return b.value;
  }
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const intOrNothing = (v: unknown) => (str(v).trim() === "" ? undefined : /^[0-9]{1,6}$/.test(str(v).trim()) ? Number(str(v).trim()) : Number.NaN);

  // ---- overview --------------------------------------------------------------------------------

  app.get("/", async (c) => {
    const p = c.get("member").principal;
    const counts = await db
      .prepare(
        `SELECT (SELECT count(*) FROM access_requests WHERE org_id = ?1 AND state = 'pending' AND nda_accepted_at IS NOT NULL) AS requests,
                (SELECT count(*) FROM reviews WHERE org_id = ?1 AND state IN ('received', 'drafting', 'in_review', 'approved')) AS reviews,
                (SELECT count(*) FROM changesets WHERE org_id = ?1 AND target_kind = 'trust_page' AND state = 'proposed') AS proposals`,
      )
      .bind(p.org)
      .first<{ requests: number; reviews: number; proposals: number }>();
    const waiting = await db.prepare("SELECT count(*) AS n FROM evidence WHERE org_id = ? AND status = 'needs_confirmation'").bind(p.org).first<{ n: number }>();
    const s = await deps.service.getSettings(p);
    const settings = s.ok ? s.value.settings : null;
    const admin = isAdmin(p);
    const queue = [
      ["/app/access", counts?.requests, "Access requests", "Review accepted NDAs"],
      ["/app/reviews", counts?.reviews, "Open reviews", "Prepare answers"],
      ["/app/trust-page", counts?.proposals, "Page proposals", "Preview changes"],
      ["/app/evidence?status=needs_confirmation", waiting?.n, "New versions", "Check Drive updates"],
    ] as const;
    const checklist = (ready: boolean, label: string, note: string, url: string) =>
      `<li><a href="${esc(url)}" class="check-row"><span aria-hidden="true" class="check"${ready ? " data-checked" : ""}>${ready ? "✓" : ""}</span>
        <span><strong>${label}</strong><small>${esc(note)}</small></span><span aria-hidden="true">→</span></a></li>`;
    const body = [
      `<div class="workspace-heading">
        <div><span class="eyebrow">Candor</span><h1>Security reviews</h1></div>
        <a class="action" href="/app/evidence${admin ? "#upload" : ""}">${admin ? "Add evidence" : "View evidence"}</a>
      </div>`,
      `<section class="inbox" aria-label="Review queues">${queue.map(([url,count,title,note]) =>
        `<a href="${url}"${count ? " data-pending" : ""}><strong>${title}</strong><span>${count ?? "—"}</span><small>${note} →</small></a>`
      ).join("")}</section>`,
      `<div class="workspace-columns">
        <section><h2>Reviewer portal</h2>
          ${!settings ? '<p class="error" role="alert">Portal settings are unavailable. Try again later.</p>' : `
          <ul class="checklist" data-orbit-bencho="checklist">
          ${checklist(!!settings.slug, "Portal address", settings.slug ? portalUrl(settings.slug) : "Choose the address reviewers will use.", "/app/settings")}
          ${checklist(settings.ndaRevision > 0, "Nondisclosure agreement", settings.ndaRevision > 0 ? "Revision " + settings.ndaRevision : "Set the terms before taking requests.", "/app/settings")}
          </ul>`}
          <div class="actions"><a class="action" data-variant="outline" href="/app/trust-page">Edit trust page</a>${settings?.slug ? `<a href="${esc(portalUrl(settings.slug))}">Open portal →</a>` : ""}</div>
        </section>
        <aside class="ledger"><div class="evidence-stack" aria-hidden="true"><i></i><i></i><i></i></div>
          <h2>Disclosure log</h2><p>Trace who received a document and verify the history of each disclosure.</p>
          <div class="actions"><a href="/app/log">Verify log →</a>
          ${admin ? '<a href="/app/access-review.csv">Download access review (CSV)</a>' : ""}</div>
        </aside>
      </div>`,
    ].join("");
    return page(c, "Candor", body);
  });

  // ---- access requests and grants -------------------------------------------------------------

  async function titles(org: string, ids: readonly string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const { results } = await db
      .prepare(`SELECT id, title FROM evidence WHERE org_id = ? AND id IN (${ids.map(() => "?").join(", ")})`)
      .bind(org, ...ids)
      .all<{ id: string; title: string }>();
    return new Map(results.map((r) => [r.id, r.title]));
  }

  app.get("/access", async (c) => {
    const p = c.get("member").principal;
    const csrf = c.get("member").csrf;
    const listed = await deps.grants.listRequests(p, {});
    if (!listed.ok) return refusal(c, listed, "/app");
    const requests = (listed.value as { requests: { id: string; viewer: { pseudonym: string }; evidenceIds: string[]; tier: string; reason: string | null; state: string; ndaAccepted: boolean; createdAt: string }[] }).requests;
    const { results: grants } = await db
      .prepare(
        `SELECT g.id, g.state, g.expires_at, g.views, g.max_views, g.allow_download, g.suspended_reason, g.evidence_ids_json, v.pseudonym
         FROM grants g JOIN viewers v ON v.org_id = g.org_id AND v.id = g.viewer_id WHERE g.org_id = ? ORDER BY g.created_at DESC LIMIT 200`,
      )
      .bind(p.org)
      .all<{ id: string; state: string; expires_at: string; views: number; max_views: number | null; allow_download: number; suspended_reason: string | null; evidence_ids_json: string; pseudonym: string }>();
    const names = await titles(p.org, [...new Set([...requests.flatMap((r) => r.evidenceIds), ...grants.flatMap((g) => JSON.parse(g.evidence_ids_json) as string[])])]);
    const items = (ids: readonly string[]) => ids.map((id) => esc(names.get(id) ?? id)).join(", ");
    const admin = isAdmin(p);
    const pending = requests.filter((r) => r.state === "pending");
    const decided = requests.filter((r) => r.state !== "pending");
    const decideForms = (r: (typeof requests)[number]) =>
      !admin
        ? `<p class="muted">An owner or admin decides.</p>`
        : !r.ndaAccepted
          ? `<p class="muted">Waiting for the reviewer to accept the NDA.</p>`
          : `<form method="post" action="/app/access/${esc(r.id)}/decide">${csrfField(csrf)}<input type="hidden" name="decision" value="grant">` +
            `<label>Days of access <input type="number" name="expiresInDays" min="1" max="90" value="30"></label>` +
            `<label>View cap (optional) <input type="number" name="maxViews" min="1" max="10000"></label>` +
            `<label><input type="checkbox" name="allowDownload"> Allow download</label>` +
            `<label><input type="checkbox" name="watermark" checked> Watermark every item</label>` +
            `<button type="submit">Grant</button></form>` +
            `<form method="post" action="/app/access/${esc(r.id)}/decide">${csrfField(csrf)}<input type="hidden" name="decision" value="deny"><button type="submit">Deny</button></form>`;
    const grantActions = (g: (typeof grants)[number]) => {
      if (!admin || (g.state !== "active" && g.state !== "suspended")) return "";
      const f = (action: string, label: string) => `<form method="post" action="/app/grants/${esc(g.id)}/${action}" class="inline">${csrfField(csrf)}<button type="submit">${label}</button></form>`;
      return (g.state === "active" ? f("suspend", "Suspend") : f("resume", "Resume")) + " " + f("revoke", "Revoke");
    };
    const body = [
      "<h1>Access</h1>",
      `<section><h2>Requests to decide</h2>`,
      pending.length
        ? pending
            .map(
              (r) =>
                `<div class="card" id="${esc(r.id)}"><p><strong>${esc(r.viewer.pseudonym)}</strong> asks for ${items(r.evidenceIds)} <span class="muted">(${esc(r.tier)}, ${esc(r.createdAt)})</span></p>` +
                (r.reason ? `<p>Their reason, in their words: <q>${esc(r.reason)}</q></p>` : "") +
                decideForms(r) +
                `</div>`,
            )
            .join("")
        : `<p class="muted">No requests waiting for a decision.</p>`,
      "</section>",
      `<section><h2>Grants</h2>`,
      grants.length
        ? `<table><thead><tr><th>Reviewer</th><th>Items</th><th>State</th><th>Until</th><th>Views</th><th></th></tr></thead><tbody>${grants
            .map(
              (g) =>
                `<tr id="${esc(g.id)}"><td>${esc(g.pseudonym)}</td><td>${items(JSON.parse(g.evidence_ids_json) as string[])}</td><td>${esc(g.state)}${g.suspended_reason ? ` (${esc(g.suspended_reason)})` : ""}</td><td>${esc(g.expires_at)}</td><td>${g.views}${g.max_views !== null ? ` of ${g.max_views}` : ""}</td><td>${grantActions(g)}</td></tr>`,
            )
            .join("")}</tbody></table>`
        : `<p class="muted">No grants yet.</p>`,
      "</section>",
      decided.length
        ? `<section><h2>Decided requests</h2><table><tbody>${decided.map((r) => `<tr><td>${esc(r.viewer.pseudonym)}</td><td>${items(r.evidenceIds)}</td><td>${esc(r.state)}</td></tr>`).join("")}</tbody></table></section>`
        : "",
    ].join("");
    return page(c, "Access", body);
  });

  app.post("/access/:id/decide", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const decision = str(f.decision);
    const body: Record<string, unknown> = { decision };
    if (decision === "grant") {
      const days = intOrNothing(f.expiresInDays);
      const views = intOrNothing(f.maxViews);
      if (days !== undefined) body.expiresInDays = days;
      if (views !== undefined) body.maxViews = views;
      body.allowDownload = f.allowDownload === "on";
      body.watermark = f.watermark === "on";
    }
    const out = await deps.grants.decide(c.get("member").principal, c.req.param("id"), body);
    return after(c, out, "/app/access", decision === "grant" ? "granted" : "denied");
  });

  for (const [action, done] of [["revoke", "revoked"], ["suspend", "suspended"], ["resume", "resumed"]] as const) {
    app.post(`/grants/:id/${action}`, async (c) => {
      const f = await form(c);
      if (f instanceof Response) return f;
      const out = await deps.grants[action](c.get("member").principal, c.req.param("id"));
      return after(c, out, "/app/access", done);
    });
  }

  app.get("/access-review.csv", async (c) => {
    const out = await deps.grants.accessReviewCsv(c.get("member").principal);
    if (!out.ok) return refusal(c, out, "/app");
    return new Response(out.value, { status: 200, headers: { ...MEMBER_PAGE_HEADERS, "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="candor-access-review.csv"' } });
  });

  // ---- the trust page ---------------------------------------------------------------------------

  app.get("/trust-page", async (c) => {
    const p = c.get("member").principal;
    const csrf = c.get("member").csrf;
    const got = await deps.trustPages.get(p);
    if (!got.ok) return refusal(c, got, "/app");
    const { trustPage, changesets } = got.value as {
      trustPage: { id: string; currentVersion: number; publishedVersion: number | null; state: string; content: unknown } | null;
      changesets: { id: string; baseVersion: number; proposedBy: string; createdAt: string; applies: boolean }[];
    };
    const admin = isAdmin(p);
    const current = trustPage?.currentVersion ?? 0;
    const original = trustPage?.content ? TrustPageContent.safeParse(trustPage.content) : null;
    const listed = await deps.evidence.list(p, { status: "active" });
    const listable = listed.ok ? listed.value.evidence : [];
    const body = [
      `<div class="workspace-heading"><div><span class="eyebrow">Reviewer portal</span><h1>Trust page</h1></div>
        <a href="#proposal" class="action">Propose a change</a></div>`,
      `<section><h2>${trustPage ? `Version ${current} · ${esc(trustPage.state)}` : "Nothing is published yet"}</h2>
        <p class="muted">A published trust page costs ${price(PRICES[METERS.trustPageDay])} per workspace per UTC day.</p>`,
      trustPage?.publishedVersion ? `<p><a href="/app/trust-page/preview">Preview the published page</a></p>` : "",
      admin && trustPage?.state === "published" ? `<details><summary>Withdraw the page</summary><p>Reviewers will lose access to the public page.</p><form method="post" action="/app/trust-page/withdraw">${csrfField(csrf)}<button type="submit">Withdraw the page</button></form></details>` : "",
      admin && current > 1
        ? `<details><summary>Restore an earlier version</summary><form method="post" action="/app/trust-page/rollback">${csrfField(csrf)}<label>Put back version <input type="number" name="version" min="1" max="${current - 1}" required></label><button type="submit">Roll back</button></form></details>`
        : "",
      "</section>",
      `<section><h2>Proposed changes</h2>${admin && changesets.length ? '<p class="muted">Preview the document list, access levels and public text before publishing.</p>' : ""}`,
      changesets.length
        ? `<table><tbody>${changesets
            .map(
              (cs) =>
                `<tr id="${esc(cs.id)}"><td>${esc(cs.createdAt)}</td><td>Version ${cs.baseVersion}${cs.applies ? "" : " · Propose again against the current page"}</td><td><a href="/app/trust-page/preview?changeset=${esc(cs.id)}">Preview</a></td><td>${
                  admin && cs.applies ? `<form method="post" action="/app/trust-page/publish" class="inline">${csrfField(csrf)}<input type="hidden" name="changeset" value="${esc(cs.id)}"><button type="submit">Publish</button></form>` : ""
                }</td></tr>`,
            )
            .join("")}</tbody></table>`
        : `<p class="muted">No open proposals.</p>`,
      "</section>",
      original && !original.success ? `<p class="error" id="proposal" role="alert">Existing page content could not be loaded safely.</p>`
        : !listed.ok ? `<p class="error" id="proposal" role="alert">Evidence is unavailable. Reopen the page before editing.</p>`
        : trustEditor(csrf, current, original?.data ?? null, listable, Boolean(listed.value.cursor)),
    ].join("");
    return page(c, "Trust page", body);
  });

  /** The content as reviewers would see it, with the page's theme; a banner says it is a preview. Nothing here links out. */
  app.get("/trust-page/preview", async (c) => {
    const p = c.get("member").principal;
    const changeset = c.req.query("changeset");
    const content = await deps.trustPages.previewContent(p, changeset || undefined);
    if (!content.ok) return refusal(c, content, "/app/trust-page");
    const theme = themeSchema.parse(content.value.theme);
    const items: { title: string; tier: string; listed: boolean }[] = [];
    for (const id of content.value.evidence) {
      const e = await deps.evidence.find(p.org, id);
      if (e) items.push({ title: e.title, tier: e.tier, listed: e.status === "active" });
    }
    const shown = items.filter((i) => i.listed);
    const pub = shown.filter((i) => i.tier === "public");
    const gated = shown.filter((i) => i.tier !== "public");
    const hidden = items.filter((i) => !i.listed);
    const nonce = newNonce();
    const warnings = themeWarnings(theme);
    const html =
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>Preview: ${esc(content.value.company)}</title>` +
      `<style nonce="${nonce}">${themeToCss(theme)}${BASE_CSS}</style></head><body data-layout="${esc(theme.layout)}">` +
      `<div class="preview-banner" role="note"><span>${changeset ? "Proposal preview" : "Published page preview"}</span>
        <a href="/app/trust-page${changeset ? "#" + esc(changeset) : ""}">Back to the trust page</a>
        ${warnings.map(w => `<p>${esc(w)}</p>`).join("")}</div><main>` +
      `<header><h1>${esc(theme.copy.headline)}</h1><p class="company">${esc(content.value.company)}</p>${theme.copy.subheadline ? `<p class="muted">${esc(theme.copy.subheadline)}</p>` : ""}</header>` +
      content.value.sections.map((sec) => `<section id="${esc(sec.id)}"><h2>${esc(sec.title)}</h2>${paragraphs(sec.body)}</section>`).join("") +
      (pub.length ? `<section><h2>Public documents</h2><ul>${pub.map((i) => `<li>${esc(i.title)}</li>`).join("")}</ul></section>` : "") +
      (gated.length ? `<section><h2>Documents under NDA</h2><ul>${gated.map((i) => `<li>${esc(i.title)}${i.tier === "approval" ? ' <span class="muted">(needs approval)</span>' : ""}</li>`).join("")}</ul></section>` : "") +
      (hidden.length ? `<section><h2>Not shown to reviewers</h2><p class="muted">Withdrawn or not in service: ${hidden.map((i) => esc(i.title)).join(", ")}</p></section>` : "") +
      `</main><footer><p>${esc(theme.copy.footer)}</p></footer></body></html>`;
    return new Response(html, { status: 200, headers: { ...MEMBER_PAGE_HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": pageCsp(nonce) } });
  });

  app.post("/trust-page/changesets", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    let content: unknown;
    try {
      content = f.editor === "page" ? editorContent(f) : JSON.parse(str(f.content));
    } catch {
      return refusal(c, { code: "invalid_request", message: "content: not JSON" }, "/app/trust-page");
    }
    const base = intOrNothing(f.baseVersion);
    const out = await deps.trustPages.propose(c.get("member").principal, { baseVersion: base ?? Number.NaN, content });
    if (f.editor === "page" && out.ok) {
      const id = (out.value as { changeset?: { id: string } }).changeset?.id;
      if (id && isId("changeset", id)) return seeOther("/app/trust-page/preview?changeset=" + encodeURIComponent(id));
    }
    return after(c, out, "/app/trust-page", "proposed");
  });

  app.post("/trust-page/publish", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    return after(c, await deps.trustPages.publish(c.get("member").principal, { changeset: str(f.changeset) }), "/app/trust-page", "published");
  });

  app.post("/trust-page/rollback", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    return after(c, await deps.trustPages.rollback(c.get("member").principal, { version: intOrNothing(f.version) ?? Number.NaN }), "/app/trust-page", "rolled_back");
  });

  app.post("/trust-page/withdraw", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    return after(c, await deps.trustPages.withdraw(c.get("member").principal), "/app/trust-page", "withdrawn");
  });

  // ---- security reviews -------------------------------------------------------------------------

  // Both forms send a single file to the same scoped Drive space. A questionnaire
  // never calls evidence.add, and its separate import step still checks the scan,
  // excludes evidence and renditions, meters the request and deduplicates retries.
  async function upload(c: Context<Env>, back: string, bytes: number) {
    const m = c.get("member");
    if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return htmlPage(415, "That did not work", "<h1>Send the page's form</h1>");
    const raw = await readCapped(c.req.raw, bytes + 64 * 1024);
    if (!raw) return refusal(c, { code: "invalid_request", message: `file: at most ${bytes / 1024 ** 2} MiB from this page` }, back);
    let fd: FormData;
    try {
      fd = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { "content-type": c.req.header("content-type")! } }).formData();
    } catch {
      return htmlPage(400, "That did not work", "<h1>Send the page's form</h1>");
    }
    const f: Record<string, unknown> = {};
    for (const [k, v] of fd) if (typeof v === "string") f[k] = v;
    if (!signin.formAllowed(c.req.raw, m, f)) return htmlPage(403, "That did not work", "<h1>This form did not come from Candor's own page</h1><p>Reload the page and try again.</p>");
    const file = fd.get("file");
    if (!file || typeof file === "string") return refusal(c, { code: "invalid_request", message: "file: choose a file" }, back);
    if (file.size > bytes) return refusal(c, { code: "invalid_request", message: `Choose a file no larger than ${bytes / 1024 ** 2} MiB.` }, back);
    const up = await deps.evidence.uploadFile(m.principal, { name: file.name, data: new Uint8Array(await file.arrayBuffer()), mediaType: file.type });
    if (!up.ok) return refusal(c, up, back);
    return { m, up, f, filename: file.name };
  }

  const importForm = (csrf: string, key: string, source = "", domain = "") =>
    `<form method="post" action="/app/reviews/import">
      ${csrfField(csrf)}<input type="hidden" name="idempotencyKey" value="${esc(key)}">
      <label>File in Candor’s Drive space
        <input type="text" required name="sourceDriveUrn" maxlength="256"${source ? " readonly" : ""} value="${esc(source)}" placeholder="urn:admetos:drive:file:fil_…">
      </label>
      <label>Recipient domain (optional)<input type="text" name="recipientDomain" value="${esc(domain)}" maxlength="253" placeholder="company.com" autocapitalize="none" spellcheck="false"></label>
      <p class="muted">A successful import charges your workspace ${price(PRICES[METERS.review])}. No answers are sent to the recipient.</p>
      <button type="submit" name="intent" value="import">Import review · ${price(PRICES[METERS.review])}</button>
    </form>`;

  app.get("/reviews", async (c) => {
    const { principal: p, csrf } = c.get("member");
    const listed = await deps.reviews.list(p, {});
    if (!listed.ok) return refusal(c, listed, "/app");
    const rows = listed.value.reviews;
    const admin = isAdmin(p);
    const body =
      `<div class="workspace-heading"><div><span class="eyebrow">Questionnaires</span><h1>Security reviews</h1></div>
        ${admin ? '<a class="action" href="#import">Import review</a>' : ""}</div>` +
      (rows.length
        ? `<section><table class="files"><thead><tr><th>Review</th><th>State</th><th>Items</th><th>Received</th></tr></thead><tbody>${rows
            .map((r) => `<tr><td><a href="/app/reviews/${esc(r.id)}">${esc(r.recipientDomain || "Unnamed recipient")}</a>
              <small>${esc(r.id)}</small></td><td data-label="Status">${esc(r.state.replaceAll("_", " "))}</td>
              <td data-label="Items">${r.itemCount}</td><td data-label="Received">${esc(r.createdAt)}</td></tr>`)
            .join("")}</tbody></table></section>`
        : `<p class="muted">${admin ? "No reviews yet. Start with a customer questionnaire." : "An owner or admin can import the first review."}</p>`) +
      (admin ? `<section id="import">
        <h2>Import a questionnaire</h2>
        <p>Use a CSV or the first sheet of an XLSX workbook. Include a Question column and up to ${QUESTIONNAIRE_LIMITS.rows} questions. Keep evidence files separate.</p>
        <form method="post" action="/app/reviews/upload" enctype="multipart/form-data">${csrfField(csrf)}
          <label>Questionnaire (up to ${QUESTIONNAIRE_LIMITS.bytes / 1024 ** 2} MiB)
            <input type="file" name="file" accept=".csv,.xlsx" required>
          </label>
          <p class="muted">Upload to Candor’s space in Drive first. Review the ${price(PRICES[METERS.review])} import charge on the next screen.</p>
          <button type="submit">Upload to Drive</button>
        </form>
        <details><summary>Use a file already in Drive</summary>${importForm(csrf, crypto.randomUUID())}</details>
      </section>` : "");
    return page(c, "Security reviews", body);
  });

  app.post("/reviews/upload", async (c) => {
    const uploaded = await upload(c, "/app/reviews", QUESTIONNAIRE_LIMITS.bytes);
    if (uploaded instanceof Response) return uploaded;
    const { m, up, filename } = uploaded;
    return page(c, "Confirm import", `<h1>Confirm import</h1>
      <p><bdi>${esc(filename)}</bdi> was uploaded to Drive. Candor checks the file again before charging the workspace.</p>
      <section>${importForm(m.csrf, crypto.randomUUID(), up.value.file.urn)}</section>
      <p><a href="/app/reviews">Cancel and keep the file in Drive</a></p>`);
  });

  app.post("/reviews/import", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const { principal, csrf } = c.get("member");
    if (f.intent !== "import" || !str(f.idempotencyKey)) return refusal(c,
      { code: "invalid_request", message: "Reopen the questionnaire and confirm the import." }, "/app/reviews");
    const sourceDriveUrn = str(f.sourceDriveUrn).trim();
    const recipientDomain = str(f.recipientDomain).trim();
    const idempotencyKey = str(f.idempotencyKey);
    const out = await deps.reviews.import(principal, {
      sourceDriveUrn, ...(recipientDomain ? { recipientDomain } : {}), idempotencyKey,
    });
    if (out.ok) return seeOther(`/app/reviews/${encodeURIComponent(out.value.review.id)}?done=imported`);
    if (out.code === "file_not_ready" || out.code === "drive_unavailable") return page(c, "Check the file",
      `<h1>Check the file</h1><p role="alert" class="error">${esc(out.message)}</p>
        <p>If the scan is still running, retry here once it finishes. This request keeps the same import reference.</p>
        <section>${importForm(csrf, idempotencyKey, sourceDriveUrn, recipientDomain)}</section>
        <p><a href="/app/reviews">Back to reviews</a></p>`, ERROR_STATUS[out.code]);
    return refusal(c, out, "/app/reviews");
  });

  app.get("/reviews/:id", async (c) => {
    const p = c.get("member").principal;
    const csrf = c.get("member").csrf;
    const got = await deps.reviews.get(p, c.req.param("id"));
    if (!got.ok) return refusal(c, got, "/app/reviews");
    const { review, items } = got.value;
    const open = ["received", "drafting", "in_review", "approved"].includes(review.state);
    const admin = isAdmin(p);
    const base = `/app/reviews/${esc(review.id)}`;
    const itemBlock = (i: (typeof items)[number]) => {
      const head =
        `<div class="card" id="${esc(i.id)}"><p class="muted">${esc(i.section)} · row ${i.sourceRow} · ${esc(i.answerType)} · ${esc(i.state)}${i.applies ? "" : " · does not apply"}</p>` +
        `<p>Their question, in their words: <q>${esc(i.text)}</q></p>` +
        (i.draft !== null ? `<p>${i.state === "approved" ? "Approved answer" : "Draft"}: <strong>${esc(i.draft)}</strong></p>` : `<p class="muted">Nothing drafted.</p>`) +
        (i.citations.length ? `<p class="muted">Cites: ${i.citations.map(esc).join(", ")}</p>` : "");
      if (!open || !admin || i.state === "approved" || !i.applies) return `${head}</div>`;
      const approve =
        i.draft !== null
          ? `<form method="post" action="${base}/items/${esc(i.id)}/approve">${csrfField(csrf)}<input type="hidden" name="mode" value="draft"><input type="hidden" name="seen" value="${esc(i.version)}"><button type="submit">Approve this draft</button></form>`
          : "";
      const own =
        `<details><summary>${i.draft !== null ? "Reject the draft and answer in your own words" : "Answer"}</summary><form method="post" action="${base}/items/${esc(i.id)}/approve">${csrfField(csrf)}<input type="hidden" name="mode" value="own">` +
        `<label>Answer <textarea name="text" rows="3" required></textarea></label><label>Citations (evidence or Company OS URNs, one per line; at least one; <a href="/app/evidence">evidence URNs</a>) <textarea name="citations" rows="2" required></textarea></label>` +
        `<button type="submit">Approve my answer</button></form></details>`;
      return `${head}${approve}${own}</div>`;
    };
    const body = [
      `<h1>Security review</h1><section><p>${esc(review.urn)}</p><p>State: <strong>${esc(review.state)}</strong> · ${review.itemCount} item(s) · recipient ${esc(review.recipientDomain ?? "not named")}</p>`,
      `<p><a href="${base}/answers.csv">Download the approved answers (CSV)</a></p>`,
      open ? `<p class="muted">Library matches are free. When model drafting is enabled, a model draft costs ${price(PRICES[METERS.answerDraft])} per answer.</p><form method="post" action="${base}/draft" class="inline">${csrfField(csrf)}<button type="submit">Draft from the answer library</button></form>` : "",
      open && admin
        ? `<form method="post" action="${base}/recipient">${csrfField(csrf)}<label>Recipient domain <input type="text" name="recipientDomain" value="${esc(review.recipientDomain ?? "")}" required></label><button type="submit">Save</button></form>` +
          (review.recipientDomain
            ? `<form method="post" action="${base}/submit">${csrfField(csrf)}<input type="hidden" name="recipientDomain" value="${esc(review.recipientDomain)}"><input type="hidden" name="itemCount" value="${review.itemCount}"><button type="submit">Submit ${review.itemCount} item(s) to ${esc(review.recipientDomain)}</button></form>`
            : `<p class="muted">Name the recipient domain before submitting.</p>`)
        : "",
      "</section>",
      items.map(itemBlock).join(""),
    ].join("");
    return page(c, "Security review", body);
  });

  app.get("/reviews/:id/answers.csv", async (c) => {
    const out = await deps.reviews.exportCsv(c.get("member").principal, c.req.param("id"));
    if (!out.ok) return refusal(c, out, "/app/reviews");
    return new Response(out.value, { status: 200, headers: { ...MEMBER_PAGE_HEADERS, "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="candor-review-answers.csv"' } });
  });

  app.post("/reviews/:id/draft", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const id = c.req.param("id");
    return after(c, await deps.reviews.draft(c.get("member").principal, id, {}), `/app/reviews/${encodeURIComponent(id)}`, "drafted");
  });

  app.post("/reviews/:id/items/:item/approve", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const id = c.req.param("id");
    const body =
      str(f.mode) === "own"
        ? {
            text: str(f.text),
            citations: str(f.citations)
              .split(/[\s,]+/)
              .map((s) => s.trim())
              .filter(Boolean),
          }
        : { seen: str(f.seen) };
    return after(c, await deps.reviews.approveItem(c.get("member").principal, id, c.req.param("item"), body), `/app/reviews/${encodeURIComponent(id)}`, "approved");
  });

  app.post("/reviews/:id/recipient", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const id = c.req.param("id");
    return after(c, await deps.reviews.setRecipient(c.get("member").principal, id, { recipientDomain: str(f.recipientDomain).trim().toLowerCase() }), `/app/reviews/${encodeURIComponent(id)}`, "recipient");
  });

  app.post("/reviews/:id/submit", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const id = c.req.param("id");
    const back = `/app/reviews/${encodeURIComponent(id)}`;
    // The facts the person saw on the button (recipient and item count) must still be the review's.
    const recipientDomain = str(f.recipientDomain).trim();
    if (!recipientDomain) return refusal(c, { code: "invalid_request", message: "recipientDomain: name the recipient domain before submitting" }, back);
    const itemCount = intOrNothing(f.itemCount);
    return after(c, await deps.reviews.submit(c.get("member").principal, id, { recipientDomain, ...(itemCount !== undefined ? { itemCount } : {}) }), back, "submitted");
  });

  // ---- evidence ---------------------------------------------------------------------------------

  const tierOptions = (selected: string) => EVIDENCE_TIERS.map((t) => `<option value="${t}"${t === selected ? " selected" : ""}>${t}</option>`).join("");
  const dateOf = (v: string | null) => (v ? v.slice(0, 10) : "");
  /** A date field as the service's timestamp: the start of that day in UTC. Empty is nothing. */
  const dayOrNothing = (v: unknown): string | null | undefined => {
    const t = str(v).trim();
    if (!t) return undefined;
    return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(t) && !Number.isNaN(Date.parse(`${t}T00:00:00.000Z`)) ? `${t}T00:00:00.000Z` : null;
  };
  const lines = (v: unknown) =>
    str(v)
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter(Boolean);

  /** The fields an item is described by, filled from `e` (or the defaults for a new one). */
  const itemFields = (e: Partial<Pick<Evidence, "title" | "tier" | "validUntil" | "watermark" | "allowDownload" | "citations">> = {}) =>
    `<label>Title <input type="text" name="title" maxlength="200" value="${esc(e.title ?? "")}" required></label>` +
    `<label>Who may see it <select name="tier">${tierOptions(e.tier ?? "nda")}</select></label>` +
    `<p class="muted">public: anyone at the portal; nda: a reviewer who proved their address and accepted the NDA; approval: also needs an owner's or admin's grant.</p>` +
    `<label>Valid until (optional) <input type="date" name="validUntil" value="${esc(dateOf(e.validUntil ?? null))}"></label>` +
    `<label><input type="checkbox" name="watermark"${e.watermark ?? true ? " checked" : ""}> Watermark copies with the reviewer's pseudonym</label>` +
    `<label><input type="checkbox" name="allowDownload"${e.allowDownload ? " checked" : ""}> Allow download</label>` +
    `<label>Company OS documents it is evidence of (URNs, one per line; optional) <textarea name="citations" rows="2">${esc((e.citations ?? []).join("\n"))}</textarea></label>`;

  /** The service's body for an item from a form; a refusal message when a field does not parse. */
  function itemBody(f: Record<string, unknown>, opts: { clearable: boolean }): Record<string, unknown> | string {
    const body: Record<string, unknown> = { title: str(f.title), tier: str(f.tier), watermark: f.watermark === "on", allowDownload: f.allowDownload === "on", citations: lines(f.citations) };
    const until = dayOrNothing(f.validUntil);
    if (until === null) return "validUntil: a date";
    if (until !== undefined) body.validUntil = until;
    else if (opts.clearable) body.validUntil = null;
    return body;
  }

  /** The upload's add form again, for a file Drive has not finished scanning, or a field to put right. */
  const addAgain = (c: Context<Env>, driveUrn: string, f: Record<string, unknown>, note: string, status = 200) => {
    const csrf = c.get("member").csrf;
    const e = { title: str(f.title), tier: (EVIDENCE_TIERS as readonly string[]).includes(str(f.tier)) ? (str(f.tier) as Evidence["tier"]) : "nda", watermark: f.watermark === "on", allowDownload: f.allowDownload === "on", citations: lines(f.citations) };
    return page(
      c,
      "Add evidence",
      `<h1>Add evidence</h1><p class="notice" role="status">${esc(note)}</p><section><p>File: <code>${esc(driveUrn)}</code></p>` +
        `<form method="post" action="/app/evidence/add">${csrfField(csrf)}<input type="hidden" name="driveUrn" value="${esc(driveUrn)}">${itemFields(e)}<button type="submit">Add as evidence</button></form></section><p><a href="/app/evidence">Back to evidence</a></p>`,
      status,
    );
  };

  app.get("/evidence", async (c) => {
    const p = c.get("member").principal;
    const csrf = c.get("member").csrf;
    const status = c.req.query("status");
    const cursor = c.req.query("cursor");
    const listed = await deps.evidence.list(p, { ...(status ? { status } : {}), ...(cursor ? { cursor } : {}) });
    if (!listed.ok) return refusal(c, listed, "/app/evidence");
    const { evidence, cursor: next } = listed.value;
    const admin = isAdmin(p);
    const body = [
      `<div class="workspace-heading"><div><span class="eyebrow">Library</span><h1>Evidence</h1></div>
        ${admin ? '<a class="action" href="#upload">Add evidence</a>' : ""}</div>
        <nav class="filters" aria-label="Evidence status">${[["","All files"],["active","Active"],["needs_confirmation","Needs review"],["expired","Expired"],["withdrawn","Withdrawn"]].map(([key,label]) =>
          `<a href="/app/evidence${key ? "?status=" + key : ""}"${(status ?? "") === key ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`,
      `<section><p class="muted">Each file lives in Candor’s space in Drive. Open a file to check its current version and access rules.</p>`,
      evidence.length
        ? `<table class="files"><thead><tr><th>Document</th><th>Access</th><th>Status</th><th>Valid until</th></tr></thead><tbody>${evidence
            .map(
              (e) =>
                `<tr id="${esc(e.id)}"><td><a href="/app/evidence/${esc(e.id)}">${esc(e.title)}</a><details><summary>Reference</summary><code>${esc(e.id)}</code><br><code>${esc(e.urn)}</code></details></td><td data-label="Access">${esc(e.tier)}</td><td data-label="Status"><span class="pill" data-state="${esc(e.status)}">${esc(e.status.replaceAll("_", " "))}</span></td><td data-label="Valid until">${esc(e.validUntil ?? "—")}</td></tr>`,
            )
            .join("")}</tbody></table>`
        : `<p class="muted">${status ? "Nothing in that state." : "No evidence yet."}</p>`,
      next ? `<p><a href="/app/evidence?${esc(new URLSearchParams({ ...(status ? { status } : {}), cursor: next }).toString())}">Older items</a></p>` : "",
      "</section>",
      admin
        ? `<section id="upload"><h2>Upload a file</h2><form method="post" action="/app/evidence/upload" enctype="multipart/form-data">${csrfField(csrf)}` +
          `<label>File (at most ${MAX_PAGE_UPLOAD_BYTES / 1024 ** 2} MiB) <input type="file" name="file" required></label>${itemFields()}<button type="submit">Upload and add</button></form>` +
          `<p class="muted">The file goes to Candor's space in your Drive. Drive scans it before Candor serves it.</p></section>` +
          `<section><h2>Use a file in Candor’s Drive space</h2><form method="post" action="/app/evidence/add">${csrfField(csrf)}` +
          `<label>Drive file URN <input type="text" name="driveUrn" placeholder="urn:admetos:drive:file:fil_..." required></label>${itemFields()}<button type="submit">Add as evidence</button></form></section>`
        : `<p class="muted">An owner or admin adds and changes evidence.</p>`,
    ].join("");
    return page(c, "Evidence", body);
  });

  app.post("/evidence/upload", async (c) => {
    const uploaded = await upload(c, "/app/evidence", MAX_PAGE_UPLOAD_BYTES);
    if (uploaded instanceof Response) return uploaded;
    const { m, up, f } = uploaded;
    const body = itemBody(f, { clearable: false });
    if (typeof body === "string") return addAgain(c, up.value.file.urn, f, `The file is uploaded. ${body}`, 400);
    const added = await deps.evidence.add(m.principal, { driveUrn: up.value.file.urn, ...body });
    if (added.ok) return seeOther(`/app/evidence/${encodeURIComponent(added.value.evidence.id)}?done=evidence_added`);
    if (added.code === "file_not_ready") return addAgain(c, up.value.file.urn, f, "The file is uploaded. Drive has not finished scanning it: add it once the scan is done.", 202);
    return addAgain(c, up.value.file.urn, f, `The file is uploaded, but was not added: ${added.message}`, ERROR_STATUS[added.code]);
  });

  app.post("/evidence/add", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const body = itemBody(f, { clearable: false });
    if (typeof body === "string") return refusal(c, { code: "invalid_request", message: body }, "/app/evidence");
    const added = await deps.evidence.add(c.get("member").principal, { driveUrn: str(f.driveUrn).trim(), ...body });
    if (added.ok) return seeOther(`/app/evidence/${encodeURIComponent(added.value.evidence.id)}?done=evidence_added`);
    if (added.code === "file_not_ready" && str(f.driveUrn).trim()) return addAgain(c, str(f.driveUrn).trim(), f, added.message, 409);
    return refusal(c, added, "/app/evidence");
  });

  app.get("/evidence/:id", async (c) => {
    const p = c.get("member").principal;
    const csrf = c.get("member").csrf;
    const got = await deps.evidence.get(p, c.req.param("id"));
    if (!got.ok) return refusal(c, got, "/app/evidence");
    const e = got.value;
    const base = `/app/evidence/${esc(e.id)}`;
    const admin = isAdmin(p) && e.status !== "withdrawn";
    const body = [
      `<h1>${esc(e.title)}</h1><section><dl>`,
      `<dt>Id</dt><dd><code>${esc(e.id)}</code></dd><dt>URN</dt><dd><code>${esc(e.urn)}</code></dd>`,
      `<dt>Drive file</dt><dd><code>${esc(e.driveUrn)}</code>, confirmed version <code>${esc(e.driveVersionId ?? "none")}</code></dd>`,
      `<dt>Tier</dt><dd>${esc(e.tier)}</dd><dt>Status</dt><dd>${esc(e.status)}${e.withdrawnReason ? ` (${esc(e.withdrawnReason)})` : ""}</dd>`,
      `<dt>Valid</dt><dd>${esc(e.validFrom ?? "from now")} to ${esc(e.validUntil ?? "no end")}</dd>`,
      `<dt>Watermark</dt><dd>${e.watermark ? "yes" : "no"}</dd><dt>Download</dt><dd>${e.allowDownload ? "allowed" : "not allowed"}</dd>`,
      e.citations.length ? `<dt>Evidence of</dt><dd>${e.citations.map((u) => `<code>${esc(u)}</code>`).join(", ")}</dd>` : "",
      `</dl>`,
      e.status === "active" ? `<p><a href="${base}/content">Open the confirmed version</a></p>` : "",
      "</section>",
      admin && e.status === "needs_confirmation"
        ? `<section><h2>A new version waits</h2><p>The file changed in Drive. Reviewers see nothing of it until a person confirms the current version.</p>` +
          `<form method="post" action="${base}/confirm">${csrfField(csrf)}<button type="submit">Confirm Drive's current version</button></form></section>`
        : "",
      admin
        ? `<section><h2>Change</h2><form method="post" action="${base}/edit">${csrfField(csrf)}${itemFields(e)}<button type="submit">Save</button></form></section>` +
          `<section><h2>Withdraw</h2><p>Withdrawing is for good: the item is served to no one again.</p><form method="post" action="${base}/withdraw">${csrfField(csrf)}<button type="submit">Withdraw</button></form></section>`
        : "",
      `<p><a href="/app/evidence">Back to evidence</a></p>`,
    ].join("");
    return page(c, e.title, body);
  });

  app.post("/evidence/:id/edit", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const id = c.req.param("id");
    const back = `/app/evidence/${encodeURIComponent(id)}`;
    const body = itemBody(f, { clearable: true });
    if (typeof body === "string") return refusal(c, { code: "invalid_request", message: body }, back);
    return after(c, await deps.evidence.update(c.get("member").principal, id, body), back, "evidence_updated");
  });

  app.post("/evidence/:id/confirm", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const id = c.req.param("id");
    return after(c, await deps.evidence.update(c.get("member").principal, id, { confirmVersion: true }), `/app/evidence/${encodeURIComponent(id)}`, "evidence_confirmed");
  });

  app.post("/evidence/:id/withdraw", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const id = c.req.param("id");
    return after(c, await deps.evidence.withdraw(c.get("member").principal, id), `/app/evidence/${encodeURIComponent(id)}`, "evidence_withdrawn");
  });

  /** A member's preview of the confirmed bytes, through the same gate as the portal; inline only as a PDF or a raster image, in a sandbox. */
  app.get("/evidence/:id/content", async (c) => {
    const out = await deps.evidence.open(c.get("member").principal.org, c.req.param("id"));
    if (!out.ok) return refusal(c, out, "/app/evidence");
    const { bytes } = out.value;
    const type = bytes.mediaType.split(";")[0]!.trim().toLowerCase();
    const inline = INLINE_TYPES.has(type);
    const headers: Record<string, string> = {
      ...MEMBER_PAGE_HEADERS,
      "content-type": inline ? type : "application/octet-stream",
      "content-disposition": inline ? "inline" : "attachment",
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
    };
    if (bytes.bytes !== null) headers["content-length"] = String(bytes.bytes);
    return new Response(bytes.body, { status: 200, headers });
  });

  // ---- settings ---------------------------------------------------------------------------------

  app.get("/settings", async (c) => {
    const p = c.get("member").principal;
    const csrf = c.get("member").csrf;
    const got = await deps.service.getSettings(p);
    if (!got.ok) return refusal(c, got, "/app");
    const s: Settings = got.value.settings;
    const nda = s.ndaRevision > 0 ? await db.prepare("SELECT text FROM nda_texts WHERE org_id = ? AND revision = ?").bind(p.org, s.ndaRevision).first<{ text: string }>() : null;
    const admin = isAdmin(p);
    const body = [
      "<h1>Settings</h1><section><dl>",
      `<dt>Portal</dt><dd>${s.slug ? `<a href="${esc(portalUrl(s.slug))}">${esc(portalUrl(s.slug))}</a>` : "No address yet: reviewers have nowhere to go."}</dd>`,
      `<dt>NDA</dt><dd>${s.ndaRevision > 0 ? `revision ${s.ndaRevision}` : "No NDA text yet: the portal takes no requests until there is one."}</dd>`,
      `<dt>Retention</dt><dd>${s.retentionDays} days</dd>`,
      `<dt>Refused single addresses</dt><dd>${s.deniedEmails}</dd>`,
      "</dl></section>",
      admin
        ? `<section><h2>Change</h2><form method="post" action="/app/settings">${csrfField(csrf)}` +
          `<label>Portal address (lower-case letters, digits and hyphens) <input type="text" name="slug" value="${esc(s.slug ?? "")}" maxlength="63"></label>` +
          `<label>NDA text (saving a changed text makes it the next revision; reviewers accept the current one) <textarea name="ndaText" rows="10">${esc(nda?.text ?? "")}</textarea></label>` +
          `<label>Keep the disclosure log and NDA acceptances for (days, 365 to 3650) <input type="number" name="retentionDays" min="365" max="3650" value="${s.retentionDays}"></label>` +
          `<label>Only these reviewer domains may ask (one per line; empty for any) <textarea name="domainAllow" rows="3">${esc(s.domainAllow.join("\n"))}</textarea></label>` +
          `<label>These reviewer domains may not ask (one per line) <textarea name="domainDeny" rows="3">${esc(s.domainDeny.join("\n"))}</textarea></label>` +
          `<label><input type="checkbox" name="llmOptIn"${s.llmOptIn ? " checked" : ""}> Let a model draft answers (question text and citation URNs only, through Govern's gateway)</label>` +
          `<button type="submit">Save</button></form></section>`
        : `<p class="muted">An owner or admin changes the settings.</p>`,
    ].join("");
    return page(c, "Settings", body);
  });

  app.post("/settings", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const p = c.get("member").principal;
    const got = await deps.service.getSettings(p);
    if (!got.ok) return refusal(c, got, "/app/settings");
    const current = got.value.settings;
    const body: Record<string, unknown> = {
      domainAllow: lines(f.domainAllow).map((d) => d.toLowerCase()),
      domainDeny: lines(f.domainDeny).map((d) => d.toLowerCase()),
      llmOptIn: f.llmOptIn === "on",
    };
    const slug = str(f.slug).trim().toLowerCase();
    if (slug && slug !== current.slug) body.slug = slug;
    if (!slug && current.slug) return refusal(c, { code: "invalid_request", message: "slug: a portal address cannot be removed, only changed" }, "/app/settings");
    const days = intOrNothing(f.retentionDays);
    if (days !== undefined) body.retentionDays = days;
    // Only a changed text is a new revision: saving the page as it was does not ask every reviewer to accept again.
    const ndaText = str(f.ndaText).replace(/\r\n/g, "\n").trim();
    if (ndaText) {
      const nda = current.ndaRevision > 0 ? await db.prepare("SELECT text FROM nda_texts WHERE org_id = ? AND revision = ?").bind(p.org, current.ndaRevision).first<{ text: string }>() : null;
      if (ndaText !== nda?.text) body.nda = { text: ndaText };
    }
    return after(c, await deps.service.putSettings(p, body), "/app/settings", "settings");
  });

  // ---- the disclosure log -----------------------------------------------------------------------

  app.get("/log", async (c) => {
    const p = c.get("member").principal;
    const v = await deps.log.verify(p, {});
    if (!v.ok) return refusal(c, v, "/app");
    const r = v.value;
    const body = [
      "<h1>Disclosure log</h1><section>",
      r.ok ? `<p class="ok"><strong>The chain verifies.</strong></p>` : `<p class="bad"><strong>The chain does not verify</strong> at entry ${r.firstBad ?? "?"}: ${esc(r.reason ?? "")}</p>`,
      `<p>Entries ${r.from} to ${r.to}${r.head ? `; head ${r.head.seq}, <code>${esc(r.head.hash)}</code>` : ""}.</p>`,
      r.anchor ? `<p>Latest signed anchor: entry ${r.anchor.seq}, key ${esc(r.anchor.kid)}, ${r.anchor.ok ? '<span class="ok">signature and chain match</span>' : '<span class="bad">does not match</span>'}.</p>` : `<p class="muted">No signed anchor yet.</p>`,
      r.prunedThrough ? `<p class="muted">Entries up to ${r.prunedThrough} were removed by retention.</p>` : "",
      r.next ? `<p class="muted">Verified the first part; the chain continues from entry ${r.next} (the API's /v1/log/verify takes a range).</p>` : "",
      `<p><a href="/app/log">Verify again</a></p></section>`,
      isAdmin(p)
        ? `<section><h2>Export</h2><p>The whole chain as JSON, with its hashes and signed anchors, ${MAX_EXPORT} entries a file; each export is itself recorded in the log.</p><form method="post" action="/app/log/export.json">${csrfField(c.get("member").csrf)}<label>From entry <input type="number" name="from" min="0" placeholder="the first"></label> <button type="submit">Download ${MAX_EXPORT} entries</button></form></section>`
        : "",
    ].join("");
    return page(c, "Disclosure log", body);
  });

  /**
   * One page of the log as a JSON download, an owner's or admin's, logged before it is returned; `next` names the
   * entry the following page starts from (post it as `from`). A POST of the page's form, with the session's CSRF
   * token: every export writes a `log.exported` entry that can never be removed, so another site must not be able to
   * cause one by sending an admin's browser to a link.
   */
  app.get("/log/export.json", (c) => page(c, "Export the disclosure log", `<h1>Export the disclosure log</h1><p>Export from the <a href="/app/log">disclosure log</a> page.</p>`, 405));
  app.post("/log/export.json", async (c) => {
    const f = await form(c);
    if (f instanceof Response) return f;
    const q = str(f.from).trim();
    const from = q === "" ? undefined : /^[0-9]{1,12}$/.test(q) ? Number(q) : Number.NaN;
    const out = await deps.log.export(c.get("member").principal, { from });
    if (!out.ok) return refusal(c, out, "/app/log");
    const name = `candor-disclosure-log-${out.value.from}-${out.value.to}.json`;
    return new Response(JSON.stringify(out.value, null, 2), {
      status: 200,
      headers: { ...MEMBER_PAGE_HEADERS, "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${name}"` },
    });
  });

  app.notFound((c) => page(c, "Not found", "<h1>Not found</h1><p><a href=\"/app\">Back to Candor</a></p>", 404));

  return app;
}

// ---- object pages (`/o/<kind>/<id>` for a browser) -----------------------------------------------------

/** What a declared object's page shows, and where its actions live. Every query filters by the workspace. */
const OBJECT_PAGES: Record<DeclaredNoun, { label: string; sql: string; fields(r: Record<string, unknown>): [string, string][]; href(id: string, r: Record<string, unknown>): string }> = {
  trust_page: { label: "Trust page", sql: "SELECT state, current_version FROM trust_pages WHERE org_id = ? AND id = ?", fields: (r) => [["State", String(r.state)], ["Version", String(r.current_version)]], href: () => "/app/trust-page" },
  changeset: { label: "Proposed trust page change", sql: "SELECT state, base_version FROM changesets WHERE org_id = ? AND id = ?", fields: (r) => [["State", String(r.state)], ["Proposed on version", String(r.base_version)]], href: (id) => `/app/trust-page/preview?changeset=${id}` },
  evidence: { label: "Evidence", sql: "SELECT title, tier, status FROM evidence WHERE org_id = ? AND id = ?", fields: (r) => [["Title", String(r.title)], ["Tier", String(r.tier)], ["Status", String(r.status)]], href: (id) => `/app/evidence/${id}` },
  answer: { label: "Library answer", sql: "SELECT state FROM answers WHERE org_id = ? AND id = ?", fields: (r) => [["State", String(r.state)]], href: () => "/app/reviews" },
  review: { label: "Security review", sql: "SELECT id AS review_id, state, item_count FROM reviews WHERE org_id = ? AND id = ?", fields: (r) => [["State", String(r.state)], ["Items", String(r.item_count)]], href: (id) => `/app/reviews/${id}` },
  review_item: { label: "Review item", sql: "SELECT review_id, state FROM review_items WHERE org_id = ? AND item_id = ?", fields: (r) => [["State", String(r.state)]], href: (id, r) => `/app/reviews/${String(r.review_id)}#${id}` },
  access_request: { label: "Access request", sql: "SELECT state, tier FROM access_requests WHERE org_id = ? AND id = ?", fields: (r) => [["State", String(r.state)], ["Tier", String(r.tier)]], href: (id) => `/app/access#${id}` },
  disclosure: { label: "Disclosure", sql: "SELECT views, downloads, first_at, last_at FROM disclosures WHERE org_id = ? AND id = ?", fields: (r) => [["Views", String(r.views)], ["Downloads", String(r.downloads)], ["First read", String(r.first_at)], ["Last read", String(r.last_at)]], href: () => "/app/access" },
};

/** A declared object's page for a signed-in member: its kind, URN, a summary and where to act on it. */
export async function objectPage(db: D1Database, m: Member, kind: string, id: string): Promise<Response> {
  const nav = { nav: { csrf: m.csrf, name: m.session.name, role: m.principal.role } };
  const missing = () => htmlPage(404, "Not found", `<h1>Not found</h1><p>No such record in this workspace.</p><p><a href="/app">Back to Candor</a></p>`, nav);
  if (!(DECLARED_NOUNS as readonly string[]).includes(kind) || !isId(kind as DeclaredNoun, id)) return missing();
  const at = OBJECT_PAGES[kind as DeclaredNoun];
  const row = await db.prepare(at.sql).bind(m.principal.org, id).first<Record<string, unknown>>();
  if (!row) return missing();
  const body =
    `<h1>${esc(at.label)}</h1><section><dl><dt>URN</dt><dd><code>${esc(candorUrn(kind as DeclaredNoun, id))}</code></dd>` +
    at.fields(row).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("") +
    `</dl><p><a href="${esc(at.href(id, row))}">Open in Candor</a></p></section>`;
  return htmlPage(200, at.label, body, nav);
}
