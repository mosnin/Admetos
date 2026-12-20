import { Hono, type Context } from "hono";
import type { Principal } from "./auth.js";
import { themeSchema, themeToCss } from "./core/theme.js";
import { ERROR_STATUS, type Outcome } from "./errors.js";
import type { EvidenceService } from "./evidence.js";
import type { Grants } from "./grants.js";
import { esc, newNonce, pageCsp, readBody } from "./http.js";
import { candorUrn, DECLARED_NOUNS, isId, type DeclaredNoun } from "./ids.js";
import type { DisclosureLog } from "./disclosurelog.js";
import { MAX_EXPORT } from "./log.js";
import { BASE_CSS, paragraphs } from "./portal.js";
import type { ReviewService } from "./reviews.js";
import { csrfField, htmlPage, MEMBER_PAGE_HEADERS, seeOther } from "./shell.js";
import type { Member, SignIn } from "./signin.js";
import type { TrustPages } from "./trustpage.js";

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
 * - `/app/log`: verify the disclosure log's chain and anchors; `/app/log/export.json`: an owner's or admin's
 *   export of the whole chain, a page at a time, itself logged.
 * - `/o/<kind>/<id>` (app.ts): a declared object's page for a signed-in browser.
 */
export interface MemberPagesDeps {
  db: D1Database;
  signin: SignIn;
  grants: Grants;
  trustPages: TrustPages;
  reviews: ReviewService;
  evidence: EvidenceService;
  log: DisclosureLog;
  /** The member route limit (per person and workspace); a Response when it refuses. */
  limit(p: Principal): Promise<Response | undefined>;
}

type Env = { Variables: { member: Member } };

/** Trust page content is JSON in a textarea; the content schema caps it well below this. */
const MAX_FORM_BYTES = 128 * 1024;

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
  drafted: "Drafting finished.",
  approved: "Answer approved.",
  recipient: "Recipient saved.",
  submitted: "Review submitted.",
};

export function createMemberPages(deps: MemberPagesDeps) {
  const { db, signin } = deps;
  const app = new Hono<Env>();

  const page = (c: Context<Env>, title: string, body: string, status = 200) => {
    const m = c.get("member");
    const done = DONE[c.req.query("done") ?? ""];
    return htmlPage(status, title, `${done ? `<p class="notice" role="status">${esc(done)}</p>` : ""}${body}`, { nav: { csrf: m.csrf, name: m.session.name, role: m.principal.role } });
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
    const body = [
      "<h1>Candor</h1>",
      `<section><h2>Waiting for a person</h2><ul>`,
      `<li><a href="/app/access">${counts?.requests ?? 0} access request(s)</a> to decide</li>`,
      `<li><a href="/app/reviews">${counts?.reviews ?? 0} open security review(s)</a></li>`,
      `<li><a href="/app/trust-page">${counts?.proposals ?? 0} proposed trust page change(s)</a></li></ul></section>`,
      `<section><h2>Records</h2><ul><li><a href="/app/log">Verify the disclosure log</a></li>`,
      isAdmin(p) ? `<li><a href="/app/access-review.csv">Download the access review (CSV)</a></li>` : "",
      "</ul></section>",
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
        : `<p class="muted">Nothing waits.</p>`,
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
    const draft = JSON.stringify(trustPage?.content ?? { company: "", sections: [], evidence: [] }, null, 2);
    const body = [
      "<h1>Trust page</h1>",
      `<section><p>${trustPage ? `Version ${current}, ${esc(trustPage.state)}.` : "Nothing is published yet."}</p>`,
      trustPage?.publishedVersion ? `<p><a href="/app/trust-page/preview">Preview the published page</a></p>` : "",
      admin && trustPage?.state === "published" ? `<form method="post" action="/app/trust-page/withdraw">${csrfField(csrf)}<button type="submit">Withdraw the page</button></form>` : "",
      admin && current > 1
        ? `<form method="post" action="/app/trust-page/rollback">${csrfField(csrf)}<label>Put back version <input type="number" name="version" min="1" max="${current - 1}" required></label><button type="submit">Roll back</button></form>`
        : "",
      "</section>",
      `<section><h2>Proposed changes</h2>`,
      changesets.length
        ? `<table><tbody>${changesets
            .map(
              (cs) =>
                `<tr id="${esc(cs.id)}"><td>${esc(cs.createdAt)}</td><td>on version ${cs.baseVersion}${cs.applies ? "" : " (the page moved on; propose again)"}</td><td><a href="/app/trust-page/preview?changeset=${esc(cs.id)}">Preview</a></td><td>${
                  admin && cs.applies ? `<form method="post" action="/app/trust-page/publish" class="inline">${csrfField(csrf)}<input type="hidden" name="changeset" value="${esc(cs.id)}"><button type="submit">Publish</button></form>` : ""
                }</td></tr>`,
            )
            .join("")}</tbody></table>`
        : `<p class="muted">No open proposals.</p>`,
      "</section>",
      `<section><h2>Propose a change</h2><form method="post" action="/app/trust-page/changesets">${csrfField(csrf)}<input type="hidden" name="baseVersion" value="${current}">` +
        `<label>Content (JSON: company, theme, sections, evidence ids) <textarea name="content" rows="16">${esc(draft)}</textarea></label><button type="submit">Propose</button></form></section>`,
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
    const html =
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>Preview: ${esc(content.value.company)}</title>` +
      `<style nonce="${nonce}">${themeToCss(theme)}${BASE_CSS}.preview-banner{background:#fff3c4;color:#1a1a1a;padding:.5rem 1rem;text-align:center}</style></head><body>` +
      `<p class="preview-banner" role="note">Preview${changeset ? " of a proposed change" : " of the published page"}: reviewers see this page at your portal address. <a href="/app/trust-page">Back to the trust page</a></p><main>` +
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
      content = JSON.parse(str(f.content));
    } catch {
      return refusal(c, { code: "invalid_request", message: "content: not JSON" }, "/app/trust-page");
    }
    const base = intOrNothing(f.baseVersion);
    const out = await deps.trustPages.propose(c.get("member").principal, { baseVersion: base ?? Number.NaN, content });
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

  app.get("/reviews", async (c) => {
    const p = c.get("member").principal;
    const listed = await deps.reviews.list(p, {});
    if (!listed.ok) return refusal(c, listed, "/app");
    const rows = listed.value.reviews;
    const body =
      "<h1>Security reviews</h1>" +
      (rows.length
        ? `<table><thead><tr><th>Review</th><th>State</th><th>Items</th><th>Recipient</th><th>Received</th></tr></thead><tbody>${rows
            .map((r) => `<tr><td><a href="/app/reviews/${esc(r.id)}">${esc(r.id)}</a></td><td>${esc(r.state)}</td><td>${r.itemCount}</td><td>${esc(r.recipientDomain ?? "")}</td><td>${esc(r.createdAt)}</td></tr>`)
            .join("")}</tbody></table>`
        : `<p class="muted">No reviews yet. Import one from Drive through the API or an agent.</p>`);
    return page(c, "Security reviews", body);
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
        `<label>Answer <textarea name="text" rows="3" required></textarea></label><label>Citations (evidence or Company OS URNs, one per line; at least one) <textarea name="citations" rows="2" required></textarea></label>` +
        `<button type="submit">Approve my answer</button></form></details>`;
      return `${head}${approve}${own}</div>`;
    };
    const body = [
      `<h1>Security review</h1><section><p>${esc(review.urn)}</p><p>State: <strong>${esc(review.state)}</strong> · ${review.itemCount} item(s) · recipient ${esc(review.recipientDomain ?? "not named")}</p>`,
      `<p><a href="${base}/answers.csv">Download the approved answers (CSV)</a></p>`,
      open ? `<form method="post" action="${base}/draft" class="inline">${csrfField(csrf)}<button type="submit">Draft from the answer library</button></form>` : "",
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
        ? `<section><h2>Export</h2><p>The whole chain as JSON, with its hashes and signed anchors, ${MAX_EXPORT} entries a file; each export is itself recorded in the log.</p><p><a href="/app/log/export.json">Download the first ${MAX_EXPORT} entries</a></p></section>`
        : "",
    ].join("");
    return page(c, "Disclosure log", body);
  });

  /** One page of the log as a JSON download, an owner's or admin's, logged before it is returned; `next` names the following page. */
  app.get("/log/export.json", async (c) => {
    const q = c.req.query("from");
    const from = q === undefined ? undefined : /^[0-9]{1,12}$/.test(q) ? Number(q) : Number.NaN;
    const out = await deps.log.export(c.get("member").principal, { from });
    if (!out.ok) return refusal(c, out, "/app/log");
    const name = `candor-disclosure-log-${out.value.from}-${out.value.to}.json`;
    return new Response(JSON.stringify({ ...out.value, nextUrl: out.value.next === null ? null : `/app/log/export.json?from=${out.value.next}` }, null, 2), {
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
  evidence: { label: "Evidence", sql: "SELECT title, tier, status FROM evidence WHERE org_id = ? AND id = ?", fields: (r) => [["Title", String(r.title)], ["Tier", String(r.tier)], ["Status", String(r.status)]], href: () => "/app/trust-page" },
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
