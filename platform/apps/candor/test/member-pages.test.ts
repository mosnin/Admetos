import { describe, expect, it } from "vitest";
import { ACCESS_EVENT_TYPES } from "../src/events.js";
import { browser, type Browser } from "./browser-kit.js";
import type { Person } from "./fake-accounts.js";
import { ADA, BOB, ORG_A, ORG_B, world, type World } from "./harness.js";
import { guest, setUpPortal, type Portal } from "./portal-kit.js";
import { getReview, importReview, outbox, POLICY } from "./review-kit.js";

/**
 * The member pages at `/app` (src/memberpages.ts): a person signed in with a browser does what only a person
 * may do, through the same services and rules as `/v1`: decide access requests, suspend, resume and revoke
 * grants, propose, preview and publish the trust page, approve or reject review items and submit, verify the
 * log, download the access review; and `/o/<kind>/<id>` is a page for a signed-in browser. Pages carry a strict
 * CSP with no script, escape what outsiders wrote, and every form needs the session's CSRF token.
 */
const ADA_ADMIN = { sub: ADA, org: ORG_A, role: "admin" as const, name: "Ada Lovelace" };
const BOB_MEMBER = { sub: BOB, org: ORG_A, role: "member" as const, name: "Bob Member" };

async function signedIn(w: World, person: Person = ADA_ADMIN): Promise<Browser> {
  const b = browser(w);
  expect((await b.signIn(person)).status).toBe(303);
  return b;
}

/** A guest who asked for the approval-tier item, proved the code and accepted the NDA: a pending request. */
async function waiting(w: World, p: Portal, email = "rev@customer.example", reason?: string) {
  const g = guest(w, p.slug);
  const r1 = await g.req("POST", "/request", { email, evidenceIds: [p.approval.id], ...(reason ? { reason } : {}) });
  expect(r1.status).toBe(202);
  const code = [...w.mailer.sent].reverse().find((m) => m.to === email && m.tag === "guest-code")!.text.match(/code is ([0-9]{6})/)![1]!;
  const r2 = await g.req("POST", "/code", { email, code });
  const r3 = await g.req("POST", "/nda", { accept: true, revision: r2.body.nda.revision });
  expect(r3.body.error).toBe("awaiting_approval");
  const id = w.rows("SELECT id FROM access_requests WHERE state = 'pending' ORDER BY created_at DESC")[0].id as string;
  return { g, id };
}

describe("the pages", () => {
  it("are server-rendered with a strict CSP: no script, one nonce'd style, no framing, forms only to Candor", async () => {
    const w = await world();
    const b = await signedIn(w);
    for (const path of ["/app", "/app/access", "/app/trust-page", "/app/reviews", "/app/log", "/app/evidence", "/app/settings"]) {
      const r = await b.get(path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
      const csp = r.headers.get("content-security-policy")!;
      expect(csp).toMatch(/^default-src 'none'; style-src 'nonce-[A-Za-z0-9_-]+'; img-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'$/);
      expect(csp).not.toContain("unsafe");
      expect(csp).not.toContain("script-src");
      expect(r.text).not.toMatch(/<script/i);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("x-frame-options")).toBe("DENY");
      const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
      expect(r.text).toContain(`<style nonce="${nonce}">`);
    }
  });

  it("refuse a form without the session's CSRF token, from another origin, or from another site", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { id } = await waiting(w, p);
    const b = await signedIn(w);
    await b.get("/app/access");
    const path = `/app/access/${id}/decide`;
    expect((await b.post(path, { decision: "grant", csrf: "" })).status).toBe(403);
    expect((await b.post(path, { decision: "grant", csrf: "f".repeat(64) })).status).toBe(403);
    expect((await b.post(path, { decision: "grant" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await b.post(path, { decision: "grant" }, { origin: null, headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    const json = await b.req("POST", path, { headers: { "content-type": "application/json", origin: "https://candor.sh" } });
    expect(json.status).toBe(415);
    expect(w.rows("SELECT state FROM access_requests WHERE id = ?", id)).toEqual([{ state: "pending" }]);
    // Without a session at all, a form is refused, not redirected.
    const anon = browser(w);
    expect((await anon.post(path, { decision: "grant" })).status).toBe(401);
  });

  it("are limited per person like every member route", async () => {
    const { memoryLimiter } = await import("@admetos/sdk/ratelimit");
    const { DEFAULT_CANDOR_LIMITS } = await import("../src/limits.js");
    const w = await world({ limiter: memoryLimiter(), limits: { ...DEFAULT_CANDOR_LIMITS, defaults: { ...DEFAULT_CANDOR_LIMITS.defaults, member: { principal: 3, org: 100 } } } });
    const b = await signedIn(w);
    // The sign-in already loaded /app once.
    expect((await b.get("/app")).status).toBe(200);
    expect((await b.get("/app")).status).toBe(200);
    expect((await b.get("/app")).status).toBe(429);
  });
});

describe("access requests and grants", () => {
  it("an admin grants a request with terms from the page: one grant, logged, access.granted queued", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { id } = await waiting(w, p);
    const b = await signedIn(w);
    const page = await b.get("/app/access");
    expect(page.text).toContain("Penetration test letter");
    expect(page.text).toContain(`action="/app/access/${id}/decide"`);
    const r = await b.post(`/app/access/${id}/decide`, { decision: "grant", expiresInDays: "7", maxViews: "5", allowDownload: "on" });
    expect(r.status).toBe(303);
    expect(r.location).toBe("/app/access?done=granted");
    expect((await b.get(r.location!)).text).toContain("Access granted.");
    const g = w.rows("SELECT state, max_views, allow_download, watermark, created_by, expires_at, created_at FROM grants");
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ state: "active", max_views: 5, allow_download: 1, watermark: 0, created_by: ADA });
    expect(Date.parse(g[0].expires_at) - Date.parse(g[0].created_at)).toBe(7 * 86_400_000);
    expect(outbox(w, ACCESS_EVENT_TYPES.granted)).toHaveLength(1);
    // Twice: the second is refused, as on the API.
    const again = await b.post(`/app/access/${id}/decide`, { decision: "grant" });
    expect(again.status).toBe(409);
    expect(again.text).toContain("already decided");
    expect(w.rows("SELECT count(*) AS n FROM grants")).toEqual([{ n: 1 }]);
  });

  it("an admin denies a request", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { id } = await waiting(w, p);
    const b = await signedIn(w);
    await b.get("/app/access");
    expect((await b.post(`/app/access/${id}/decide`, { decision: "deny" })).location).toBe("/app/access?done=denied");
    expect(w.rows("SELECT state, decided_by FROM access_requests WHERE id = ?", id)).toEqual([{ state: "denied", decided_by: ADA }]);
    expect(outbox(w, ACCESS_EVENT_TYPES.denied)).toHaveLength(1);
  });

  it("a member sees requests but cannot decide them", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { id } = await waiting(w, p);
    const b = await signedIn(w, BOB_MEMBER);
    const page = await b.get("/app/access");
    expect(page.status).toBe(200);
    expect(page.text).toContain("An owner or admin decides.");
    expect(page.text).not.toContain(`action="/app/access/${id}/decide"`);
    const r = await b.post(`/app/access/${id}/decide`, { decision: "grant" });
    expect(r.status).toBe(403);
    expect(w.rows("SELECT count(*) AS n FROM grants")).toEqual([{ n: 0 }]);
  });

  it("shows a reviewer's reason as text, never markup", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    await waiting(w, p, "rev@customer.example", `<script>alert(1)</script><img src=x onerror=alert(2)>"'`);
    const b = await signedIn(w);
    const page = await b.get("/app/access");
    expect(page.text).not.toContain("<script>alert(1)");
    expect(page.text).not.toContain("<img src=x");
    expect(page.text).toContain("&#60;script&#62;alert(1)&#60;/script&#62;");
  });

  it("suspends, resumes and revokes a grant; revoking ends the reviewer's session at once", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { g, id } = await waiting(w, p);
    const b = await signedIn(w);
    await b.get("/app/access");
    await b.post(`/app/access/${id}/decide`, { decision: "grant" });
    const grantId = w.rows("SELECT id FROM grants")[0].id as string;
    expect((await g.req("GET", `/e/${p.approval.id}`)).status).toBe(200);

    expect((await b.post(`/app/grants/${grantId}/suspend`)).location).toBe("/app/access?done=suspended");
    expect(w.rows("SELECT state FROM grants")).toEqual([{ state: "suspended" }]);
    expect((await b.post(`/app/grants/${grantId}/resume`)).location).toBe("/app/access?done=resumed");
    expect(w.rows("SELECT state FROM grants")).toEqual([{ state: "active" }]);

    const page = await b.get("/app/access");
    expect(page.text).toContain(`action="/app/grants/${grantId}/revoke"`);
    expect((await b.post(`/app/grants/${grantId}/revoke`)).location).toBe("/app/access?done=revoked");
    expect(w.rows("SELECT state FROM grants")).toEqual([{ state: "revoked" }]);
    expect(outbox(w, ACCESS_EVENT_TYPES.revoked)).toHaveLength(1);
    expect((await g.req("GET", `/e/${p.approval.id}`)).status).not.toBe(200);
    // Nothing to revoke twice, and no button for it.
    expect((await b.get("/app/access")).text).not.toContain(`action="/app/grants/${grantId}/revoke"`);
  });

  it("downloads the access review as CSV for an owner or admin, and refuses a member", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { id } = await waiting(w, p);
    const b = await signedIn(w);
    await b.get("/app/access");
    await b.post(`/app/access/${id}/decide`, { decision: "grant" });
    const csv = await b.get("/app/access-review.csv");
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csv.headers.get("content-disposition")).toBe('attachment; filename="candor-access-review.csv"');
    expect(csv.text.split("\r\n")[0]).toBe(["kind", "id", "who", "domain", "role_or_state", "evidence", "created_by", "created_at", "expires_at", "views", "max_views", "download", "removed_or_ended"].map((h) => `"${h}"`).join(","));
    expect(csv.text).toContain(`,"customer.example","active",`);
    expect(csv.text).not.toContain("rev@customer.example");
    expect((await (await signedIn(w, BOB_MEMBER)).get("/app/access-review.csv")).status).toBe(403);
  });
});

describe("the trust page", () => {
  const content = (company: string, evidence: string[]) => JSON.stringify({ company, theme: { copy: { headline: "Trust at Acme" } }, sections: [{ id: "enc", title: "Encryption <b>", body: "At rest and in transit.\n\nKeys rotate." }], evidence });

  it("proposes from the page, previews the proposal as rendered HTML, then publishes it to the portal", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const b = await signedIn(w);
    const page = await b.get("/app/trust-page");
    expect(page.text).toContain("Version 1, published.");
    const proposed = await b.post("/app/trust-page/changesets", { baseVersion: "1", content: content("Acme Corp", [p.pub.id, p.nda.id]) });
    expect(proposed.location).toBe("/app/trust-page?done=proposed");
    const cs = w.rows("SELECT id FROM changesets WHERE state = 'proposed'")[0].id as string;

    const preview = await b.get(`/app/trust-page/preview?changeset=${cs}`);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(preview.headers.get("content-security-policy")).not.toContain("script");
    expect(preview.text).not.toMatch(/<script/i);
    expect(preview.text).toContain("Preview of a proposed change");
    expect(preview.text).toContain("<h1>Trust at Acme</h1>");
    expect(preview.text).toContain("Acme Corp");
    expect(preview.text).toContain("Encryption &#60;b&#62;");
    expect(preview.text).toContain("<p>At rest and in transit.</p><p>Keys rotate.</p>");
    expect(preview.text).toContain("Security overview");
    expect(preview.text).toContain("SOC 2 Type II report");
    expect(preview.text).not.toContain("Penetration test letter");
    // The portal still shows the published version.
    expect((await guest(w, "acme").req("GET", "", undefined, { accept: "text/html" })).body).toContain("Acme Inc");

    expect((await b.get("/app/trust-page")).text).toContain(`name="changeset" value="${cs}"`);
    expect((await b.post("/app/trust-page/publish", { changeset: cs })).location).toBe("/app/trust-page?done=published");
    expect(w.rows("SELECT current_version, published_version, state FROM trust_pages")).toEqual([{ current_version: 2, published_version: 2, state: "published" }]);
    expect((await guest(w, "acme").req("GET", "", undefined, { accept: "text/html" })).body).toContain("Acme Corp");
    const published = await b.get("/app/trust-page/preview");
    expect(published.text).toContain("Preview of the published page");
    expect(published.text).toContain("Acme Corp");
  });

  it("refuses content that is not JSON, or does not fit, with the reason", async () => {
    const w = await world();
    await setUpPortal(w);
    const b = await signedIn(w);
    await b.get("/app/trust-page");
    const notJson = await b.post("/app/trust-page/changesets", { baseVersion: "1", content: "{nope" });
    expect(notJson.status).toBe(400);
    expect(notJson.text).toContain("content: not JSON");
    const stale = await b.post("/app/trust-page/changesets", { baseVersion: "0", content: content("Acme", []) });
    expect(stale.status).toBe(409);
    expect(w.rows("SELECT count(*) AS n FROM changesets WHERE state = 'proposed'")).toEqual([{ n: 0 }]);
  });

  it("a member proposes but cannot publish, roll back or withdraw", async () => {
    const w = await world();
    await setUpPortal(w);
    const b = await signedIn(w, BOB_MEMBER);
    const page = await b.get("/app/trust-page");
    expect(page.text).not.toContain('action="/app/trust-page/withdraw"');
    expect((await b.post("/app/trust-page/changesets", { baseVersion: "1", content: content("Acme Corp", []) })).status).toBe(303);
    const cs = w.rows("SELECT id FROM changesets WHERE state = 'proposed'")[0].id as string;
    expect((await b.post("/app/trust-page/publish", { changeset: cs })).status).toBe(403);
    expect((await b.post("/app/trust-page/withdraw")).status).toBe(403);
    expect(w.rows("SELECT state, current_version FROM trust_pages")).toEqual([{ state: "published", current_version: 1 }]);
  });

  it("an admin withdraws the page and rolls it back", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    await p.publish([p.pub.id]);
    const b = await signedIn(w);
    await b.get("/app/trust-page");
    expect((await b.post("/app/trust-page/rollback", { version: "1" })).location).toBe("/app/trust-page?done=rolled_back");
    expect(w.rows("SELECT current_version FROM trust_pages")).toEqual([{ current_version: 3 }]);
    expect((await b.post("/app/trust-page/withdraw")).location).toBe("/app/trust-page?done=withdrawn");
    expect((await guest(w, "acme").req("GET", "")).status).toBe(404);
  });
});

describe("security reviews", () => {
  it("drafts, rejects a draft by answering in one's own words, approves drafts as shown, names the recipient and submits", async () => {
    const w = await world();
    const b = await signedIn(w);
    // A first review builds the library: each item answered in the person's own words, with a citation.
    const first = (await importReview(w)).res.body.review.id as string;
    await b.get(`/app/reviews/${first}`);
    for (const i of (await getReview(w, first)).items.filter((x) => x.applies)) {
      const r = await b.post(`/app/reviews/${first}/items/${i.id}/approve`, { mode: "own", text: i.rowId === "enc" ? "Yes, AES-256." : "Every 90 days.", citations: POLICY });
      expect(r.location, JSON.stringify(r.text)).toBe(`/app/reviews/${first}?done=approved`);
    }

    // A second review of the same questions: the matcher drafts from the library.
    const id = (await importReview(w)).res.body.review.id as string;
    await b.get(`/app/reviews/${id}`);
    expect((await b.post(`/app/reviews/${id}/draft`)).location).toBe(`/app/reviews/${id}?done=drafted`);
    const page = await b.get(`/app/reviews/${id}`);
    expect(page.text).toContain("Yes, AES-256.");
    const items = (await getReview(w, id)).items;
    const encItem = items.find((i) => i.rowId === "enc")!;
    const rotItem = items.find((i) => i.rowId === "rot")!;
    expect(encItem.state).toBe("drafted");

    // Approve the enc draft as shown (the page carries the version it showed).
    const version = new RegExp(`action="/app/reviews/${id}/items/${encItem.id}/approve"><input type="hidden" name="csrf" value="[0-9a-f]+"><input type="hidden" name="mode" value="draft"><input type="hidden" name="seen" value="([^"]+)">`).exec(page.text)![1]!;
    expect((await b.post(`/app/reviews/${id}/items/${encItem.id}/approve`, { mode: "draft", seen: version })).location).toBe(`/app/reviews/${id}?done=approved`);
    // Reject the rot draft: answer in one's own words. Without a citation it is refused (cite or reject).
    const uncited = await b.post(`/app/reviews/${id}/items/${rotItem.id}/approve`, { mode: "own", text: "Quarterly.", citations: "" });
    expect(uncited.status).toBe(422);
    const bogus = await b.post(`/app/reviews/${id}/items/${rotItem.id}/approve`, { mode: "own", text: "Quarterly.", citations: "urn:admetos:candor:evidence:ev_0000000000000000000009" });
    expect(bogus.status).toBe(422);
    expect((await b.post(`/app/reviews/${id}/items/${rotItem.id}/approve`, { mode: "own", text: "Quarterly.", citations: POLICY })).status).toBe(303);
    const after = (await getReview(w, id)).items;
    expect(after.find((i) => i.rowId === "rot")).toMatchObject({ state: "approved", draft: "Quarterly.", citations: [POLICY] });
    expect(after.find((i) => i.rowId === "enc")).toMatchObject({ state: "approved", draft: "Yes, AES-256." });

    // Submit needs a recipient; then it is submitted once and logged.
    expect((await b.get(`/app/reviews/${id}`)).text).toContain("Name the recipient domain before submitting.");
    expect((await b.post(`/app/reviews/${id}/submit`)).status).toBe(400);
    expect((await b.post(`/app/reviews/${id}/recipient`, { recipientDomain: "Customer.Example" })).location).toBe(`/app/reviews/${id}?done=recipient`);
    const ready = await b.get(`/app/reviews/${id}`);
    expect(ready.text).toContain("Submit 3 item(s) to customer.example");
    // The facts on the button must be the review's own.
    expect((await b.post(`/app/reviews/${id}/submit`, { recipientDomain: "other.example", itemCount: "3" })).status).toBe(400);
    expect((await b.post(`/app/reviews/${id}/submit`, { recipientDomain: "customer.example", itemCount: "3" })).location).toBe(`/app/reviews/${id}?done=submitted`);
    expect((await getReview(w, id)).review.state).toBe("submitted");
    expect(w.rows("SELECT entry_json FROM disclosure_log WHERE org_id = ?", ORG_A).map((r) => JSON.parse(r.entry_json).action)).toContain("review.submitted");
    expect((await b.post(`/app/reviews/${id}/submit`, { recipientDomain: "customer.example", itemCount: "3" })).status).toBe(409);
    const done = await b.get(`/app/reviews/${id}`);
    expect(done.text).not.toContain(`action="/app/reviews/${id}/submit"`);
    const csv = await b.get(`/app/reviews/${id}/answers.csv`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain("Quarterly.");
  });

  it("a draft that changed since the page showed it is not approved", async () => {
    const w = await world();
    const b = await signedIn(w);
    const id = (await importReview(w)).res.body.review.id as string;
    const item = (await getReview(w, id)).items.find((i) => i.rowId === "enc")!;
    await b.get(`/app/reviews/${id}`);
    const r = await b.post(`/app/reviews/${id}/items/${item.id}/approve`, { mode: "draft", seen: "2000-01-01T00:00:00.000Z" });
    expect(r.status).toBe(409);
    expect((await getReview(w, id)).items.find((i) => i.rowId === "enc")!.state).not.toBe("approved");
  });

  it("shows the counterparty's questions as text, and a member gets no approve or submit forms", async () => {
    const w = await world();
    const csv = ["id,section,question,type", `x1,General,"<script>alert(1)</script> Do you <b>encrypt</b>?",yes/no`].join("\n");
    const id = (await importReview(w, { csv })).res.body.review.id as string;
    const admin = await signedIn(w);
    const page = await admin.get(`/app/reviews/${id}`);
    expect(page.text).not.toContain("<script>alert(1)");
    expect(page.text).toContain("&#60;script&#62;alert(1)&#60;/script&#62; Do you &#60;b&#62;encrypt&#60;/b&#62;?");
    const member = await signedIn(w, BOB_MEMBER);
    const seen = await member.get(`/app/reviews/${id}`);
    expect(seen.status).toBe(200);
    expect(seen.text).not.toContain("/approve");
    expect(seen.text).not.toContain(`action="/app/reviews/${id}/submit"`);
    const item = (await getReview(w, id)).items[0]!;
    expect((await member.post(`/app/reviews/${id}/items/${item.id}/approve`, { mode: "own", text: "Yes.", citations: POLICY })).status).toBe(403);
  });

  it("a review in another workspace is not found", async () => {
    const w = await world();
    const id = (await importReview(w, { org: ORG_B, token: await w.personToken(BOB, "admin", ORG_B) })).res.body.review.id as string;
    const b = await signedIn(w);
    expect((await b.get(`/app/reviews/${id}`)).status).toBe(404);
  });
});

describe("the disclosure log", () => {
  it("verifies the chain and its anchors, and says when it does not verify", async () => {
    const w = await world();
    await setUpPortal(w);
    const b = await signedIn(w);
    const ok = await b.get("/app/log");
    expect(ok.status).toBe(200);
    expect(ok.text).toContain("The chain verifies.");
    w.raw.exec("DROP TRIGGER IF EXISTS disclosure_log_no_update");
    for (const t of w.rows("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'disclosure_log'")) w.raw.exec(`DROP TRIGGER "${t.name}"`);
    w.raw.prepare("UPDATE disclosure_log SET entry_json = replace(entry_json, 'trust_page', 'trust_pagx') WHERE org_id = ? AND seq = 1").run(ORG_A);
    const bad = await b.get("/app/log");
    expect(bad.text).toContain("The chain does not verify");
  });
});

describe("/o/<kind>/<id>", () => {
  it("is a page for a signed-in browser, JSON for a bearer token, and sends a browser without a session to sign in", async () => {
    const w = await world();
    const id = (await importReview(w)).res.body.review.id as string;
    const anon = browser(w);
    const to = await anon.get(`/o/review/${id}`);
    expect(to.status).toBe(303);
    expect(to.location).toBe(`/auth/login?return_to=${encodeURIComponent(`/o/review/${id}`)}`);
    const done = await anon.signIn(ADA_ADMIN, { returnTo: `/o/review/${id}` });
    expect(done.location).toBe(`/o/review/${id}`);
    const page = await anon.get(`/o/review/${id}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("content-security-policy")).not.toContain("script");
    expect(page.text).toContain(`urn:admetos:candor:review:${id}`);
    expect(page.text).toContain(`href="/app/reviews/${id}"`);
    // A bearer caller still gets JSON, and a call without either still gets 401.
    const api = await w.call("GET", `/o/review/${id}`, await w.personToken(ADA, "admin"));
    expect(api.body).toEqual({ object: { kind: "review", id, urn: `urn:admetos:candor:review:${id}` }, href: `/v1/reviews/${id}` });
    expect((await w.call("GET", `/o/review/${id}`, null)).status).toBe(401);
  });

  it("finds only the signed-in workspace's records", async () => {
    const w = await world();
    const id = (await importReview(w, { org: ORG_B, token: await w.personToken(BOB, "admin", ORG_B) })).res.body.review.id as string;
    const b = await signedIn(w);
    expect((await b.get(`/o/review/${id}`)).status).toBe(404);
    expect((await b.get(`/o/grant/${id}`)).status).toBe(404);
    expect((await b.get(`/o/review/not-an-id`)).status).toBe(404);
  });
});
