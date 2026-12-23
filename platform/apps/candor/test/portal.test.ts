import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { ACCESS_EVENT_TYPES, PORTAL_EVENT_TYPES, TRUST_PAGE_EVENT_TYPES } from "../src/events.js";
import { sweepGrants } from "../src/grants.js";
import { ADA, BOB, ORG_A, ORG_B, world, type World } from "./harness.js";
import { guest, hexOf, lastCode, NDA_TEXT, pageText, setUpPortal } from "./portal-kit.js";

/**
 * The trust page and the reviewer portal (ADR 0078 decisions 3, 9, 10 and
 * 11), end to end through the real routes, with Drive and the mailer in
 * memory: the published page, public evidence with no sign-in, the request,
 * code, NDA and grant, the watermarked copy, and the disclosure receipts.
 */

const outbox = (w: World, type: string) => w.rows("SELECT envelope FROM outbox WHERE type = ? ORDER BY created_at", type).map((r) => JSON.parse(r.envelope));
const logOf = (w: World) => w.rows("SELECT seq, entry_json FROM disclosure_log WHERE org_id = ? ORDER BY seq", ORG_A).map((r) => JSON.parse(r.entry_json));


describe("the trust page", () => {
  it("serves the published page with no script, a nonce'd style and only listed, active evidence", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const res = await w.app.request("https://candor.sh/p/acme");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toMatch(/default-src 'none'/);
    expect(csp).toMatch(/style-src 'nonce-[A-Za-z0-9_-]+'/);
    expect(csp).toMatch(/frame-ancestors 'none'/);
    expect(csp).not.toMatch(/script-src/);
    expect(html).not.toMatch(/<script/i);
    const nonce = /nonce-([A-Za-z0-9_-]+)/.exec(csp)![1];
    expect(html).toContain(`<style nonce="${nonce}">`);
    expect(html).toContain("--cnd-primary");
    for (const t of ["Acme Inc", "How we keep data safe", "Security overview", "SOC 2 Type II report", "Penetration test letter"]) expect(html).toContain(t);
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(res.headers.get("strict-transport-security")).toContain("max-age=");
    // An item withdrawn after publishing drops off the page.
    await w.call("POST", `/v1/evidence/${p.approval.id}/withdraw`, await w.personToken(ADA, "owner"));
    expect(await (await w.app.request("https://candor.sh/p/acme")).text()).not.toContain("Penetration test letter");
  });

  it("one workspace's owner can neither preview nor publish another's changeset", async () => {
    const w = await world();
    const pA = await setUpPortal(w);
    const ownerB = await w.personToken(ADA, "owner", ORG_B);
    const cs = await w.call("POST", "/v1/trust_page/changesets", ownerB, { baseVersion: 0, content: { company: "Globex", sections: [{ id: "o", title: "Globex security", body: "Globex only." }], evidence: [] } });
    expect(cs.status, JSON.stringify(cs.body)).toBe(201);
    const id = cs.body.changeset.id;
    const ownerA = await w.personToken(ADA, "owner", ORG_A);
    const before = (await w.call("GET", "/v1/trust_page", ownerA)).body;
    const preview = await w.call("GET", `/v1/trust_page/preview?changeset=${id}`, ownerA);
    expect(preview.status).toBe(404);
    expect(JSON.stringify(preview.body)).not.toContain("Globex");
    expect((await w.call("POST", "/v1/trust_page/publish", ownerA, { changeset: id })).status).toBe(404);
    expect((await w.call("GET", "/v1/trust_page", ownerA)).body).toEqual(before);
    expect((await w.call("GET", `/p/${pA.slug}`, null, undefined, { accept: "application/json" })).body.company).toBe("Acme Inc");
  });

  it("escapes what people typed", async () => {
    const w = await world();
    const owner = await w.personToken(ADA, "owner");
    await setUpPortal(w);
    const cs = await w.call("POST", "/v1/trust_page/changesets", owner, { baseVersion: 1, content: { company: "<b>Acme</b>", sections: [{ id: "x", title: "<script>alert(1)</script>", body: "\"quoted\" & <i>" }] } });
    await w.call("POST", "/v1/trust_page/publish", owner, { changeset: cs.body.changeset.id });
    const html = await (await w.app.request("https://candor.sh/p/acme")).text();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>Acme");
    expect(html).toContain("&#60;script&#62;");
  });

  it("is proposed by anyone, published and rolled back by an owner or admin, each logged and announced", async () => {
    const w = await world();
    const owner = await w.personToken(ADA, "owner");
    const member = await w.personToken(BOB, "member");
    await w.call("PUT", "/v1/settings", owner, { slug: "acme" });
    expect((await w.app.request("https://candor.sh/p/acme")).status).toBe(404);
    const cs = await w.call("POST", "/v1/trust_page/changesets", member, { baseVersion: 0, content: { company: "Acme Inc" } });
    expect(cs.status).toBe(201);
    expect((await w.call("POST", "/v1/trust_page/publish", member, { changeset: cs.body.changeset.id })).body.error).toBe("forbidden");
    expect((await w.call("POST", "/v1/trust_page/publish", await w.agentToken(), { changeset: cs.body.changeset.id })).body.error).toBe("person_required");
    expect((await w.call("POST", "/v1/trust_page/publish", owner, { changeset: cs.body.changeset.id })).body.trustPage.version).toBe(1);
    // Publishing a decided changeset again, or one made against an old version, is a conflict.
    expect((await w.call("POST", "/v1/trust_page/publish", owner, { changeset: cs.body.changeset.id })).status).toBe(409);
    const stale = await w.call("POST", "/v1/trust_page/changesets", member, { baseVersion: 0, content: { company: "Old" } });
    expect(stale.status).toBe(409);
    const v2 = await w.call("POST", "/v1/trust_page/changesets", member, { baseVersion: 1, content: { company: "Acme Two" } });
    await w.call("POST", "/v1/trust_page/publish", owner, { changeset: v2.body.changeset.id });
    expect(await (await w.app.request("https://candor.sh/p/acme")).text()).toContain("Acme Two");
    const back = await w.call("POST", "/v1/trust_page/rollback", owner, { version: 1 });
    expect(back.body.trustPage.version).toBe(3);
    expect(await (await w.app.request("https://candor.sh/p/acme")).text()).toContain("Acme Inc");
    expect(logOf(w).map((e) => e.action)).toEqual(["trust_page.published", "trust_page.published", "trust_page.rolled_back"]);
    expect(outbox(w, TRUST_PAGE_EVENT_TYPES.published)).toHaveLength(2);
    expect(outbox(w, TRUST_PAGE_EVENT_TYPES.rolledBack)[0].data).toMatchObject({ version: 3 });
    // Versions are append-only.
    expect(w.rows("SELECT version FROM trust_page_versions ORDER BY version").map((r) => r.version)).toEqual([1, 2, 3]);
  });

  it("refuses a page listing another workspace's evidence or a bad theme token", async () => {
    const w = await world();
    const owner = await w.personToken(ADA, "owner");
    for (const content of [{ company: "A", evidence: ["ev_0000000000000000000000"] }, { company: "A", theme: { colors: { primary: "red; background:url(x)" } } }, { company: "A", theme: { css: "body{}" } }]) {
      expect((await w.call("POST", "/v1/trust_page/changesets", owner, { baseVersion: 0, content })).status, JSON.stringify(content)).toBe(400);
    }
  });
});

describe("public evidence", () => {
  it("opens with no sign-in, through the evidence gate, and records nobody", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    const page = await g.req("GET", `/e/${p.pub.id}`);
    expect(page.status).toBe(200);
    const bytes = await g.req("GET", `/e/${p.pub.id}/bytes`);
    expect(bytes.status).toBe(200);
    expect(bytes.headers.get("content-type")).toBe("application/pdf");
    expect(bytes.headers.get("content-disposition")).toBe("inline");
    expect(bytes.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'self'");
    expect(bytes.body).toContain("%PDF");
    expect(w.rows("SELECT * FROM disclosures")).toEqual([]);
    expect(logOf(w).filter((e) => e.action.startsWith("evidence."))).toEqual([]);
    // Unlisted public evidence is not public yet; gated evidence needs a session.
    await p.publish([p.nda.id]);
    expect((await g.req("GET", `/e/${p.pub.id}/bytes`)).status).toBe(404);
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(401);
  });
});

describe("a reviewer's way in", () => {
  it("asks, proves a code, accepts the NDA and reads a watermarked copy that is logged before it is served", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    const r1 = await g.req("POST", "/request", { email: "Reviewer@Customer.example", evidenceIds: [p.nda.id], reason: "Vendor review" });
    expect(r1).toMatchObject({ status: 202, body: { status: "code_sent" } });
    const code = lastCode(w, "reviewer@customer.example")!;
    expect(code).toMatch(/^[0-9]{6}$/);
    const mail = w.mailer.sent.at(-1)!;
    expect(mail.text).not.toMatch(/https?:|www\./);
    // Nothing about the address is stored but a keyed hash until the code is proven.
    expect(w.rows("SELECT * FROM viewers")).toEqual([]);
    expect(JSON.stringify(w.rows("SELECT * FROM otp_codes"))).not.toContain("customer.example");

    const r2 = await g.req("POST", "/code", { email: "reviewer@customer.example", code });
    expect(r2.status).toBe(200);
    expect(r2.body).toMatchObject({ status: "nda_required", nda: { revision: 1, text: NDA_TEXT } });
    const cookie = r2.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^cnd_g=[A-Za-z0-9_-]{43}; Path=\/p\/acme; HttpOnly; Secure; SameSite=Strict; Max-Age=43200$/);
    // Before the NDA nothing opens.
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).body.error).toBe("nda_required");
    // An old or missing revision is not an acceptance.
    expect((await g.req("POST", "/nda", { accept: true, revision: 0 })).body.error).toBe("nda_required");
    const r3 = await g.req("POST", "/nda", { accept: true, revision: 1 });
    expect(r3.status, JSON.stringify(r3.body)).toBe(200);
    expect(r3.body).toMatchObject({ status: "granted", evidenceIds: [p.nda.id] });

    const viewer = w.rows("SELECT id, pseudonym FROM viewers")[0];
    const acceptance = w.rows("SELECT * FROM nda_acceptances")[0];
    expect(acceptance).toMatchObject({ viewer_id: viewer.id, nda_revision: 1 });
    expect(acceptance.ip_hmac).toMatch(/^[0-9a-f]{64}$/);
    const grant = w.rows("SELECT * FROM grants")[0];
    expect(grant).toMatchObject({ state: "active", watermark: 0, allow_download: 0, created_by: "candor" });
    expect(grant.id).toBe(acceptance.grant_id);

    const bytes = await g.req("GET", `/e/${p.nda.id}/bytes`);
    expect(bytes.status).toBe(200);
    expect(bytes.headers.get("content-type")).toBe("application/pdf");
    const doc = await PDFDocument.load(bytes.raw);
    expect(doc.getPageCount()).toBe(1);
    const stamped = await pageText(bytes.raw);
    expect(stamped).toContain(hexOf(viewer.pseudonym));
    expect(stamped).toContain(hexOf("Acme Inc"));
    expect(stamped).toContain(hexOf(viewer.pseudonym + " - "));
    // The copy lives in Candor's Drive app space, recorded and logged.
    const rendition = w.rows("SELECT * FROM renditions")[0];
    expect(rendition).toMatchObject({ grant_id: grant.id, evidence_id: p.nda.id, evidence_version: p.nda.file.versionId, deleted_at: null });
    expect(w.drive.files.get(rendition.drive_urn.split(":").pop())!.space).toBe("candor");

    const actions = logOf(w).map((e) => e.action);
    expect(actions).toEqual(["trust_page.published", "nda.accepted", "grant.issued", "rendition.created", "evidence.viewed"]);
    const viewed = logOf(w).at(-1);
    expect(viewed).toMatchObject({ actor: { type: "guest", id: viewer.pseudonym }, subject: p.nda.id, data: { grant: grant.id, version: p.nda.file.versionId, watermarked: true } });
    expect(JSON.stringify(logOf(w))).not.toMatch(/customer\.example|reviewer|203\.0\.113/i);

    // A second read reuses the stored copy and counts on the same disclosure.
    await g.req("GET", `/e/${p.nda.id}/bytes`);
    expect(w.rows("SELECT count(*) AS n FROM renditions")[0].n).toBe(1);
    expect(w.rows("SELECT views, downloads, evidence_version FROM disclosures")).toEqual([{ views: 2, downloads: 0, evidence_version: p.nda.file.versionId }]);
    expect(w.rows("SELECT views FROM grants")[0].views).toBe(2);

    // Members see the receipt: who (by pseudonym) saw which version, when.
    const d = await w.call("GET", "/v1/disclosures", await w.personToken(BOB, "member"));
    expect(d.body.disclosures).toEqual([expect.objectContaining({ evidenceId: p.nda.id, evidenceVersion: p.nda.file.versionId, viewer: { id: viewer.id, pseudonym: viewer.pseudonym }, views: 2 })]);

    // Events: NDA accepted, access granted, and the batched disclosure once the reads go quiet.
    expect(outbox(w, PORTAL_EVENT_TYPES.ndaAccepted)[0].data).toMatchObject({ grantId: grant.id, ndaHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(outbox(w, ACCESS_EVENT_TYPES.granted)[0].data).toMatchObject({ grantId: grant.id, object: { is: "work", state: "done", title: "Access request" } });
    expect(outbox(w, PORTAL_EVENT_TYPES.disclosed)).toEqual([]);
    await sweepGrants(w.d1, w.drive.port, w.now() + 31 * 60_000);
    const [disclosed] = outbox(w, PORTAL_EVENT_TYPES.disclosed);
    expect(disclosed.subject).toMatch(/^urn:admetos:candor:disclosure:dsc_/);
    expect(disclosed.data).toMatchObject({ evidenceId: p.nda.id, viewer: viewer.pseudonym, views: 2, downloads: 0, object: { is: "run" } });
    for (const e of w.rows("SELECT envelope FROM outbox")) expect(e.envelope).not.toMatch(/customer\.example|Vendor review|SOC 2 Type II/);
  });

  it("serves the HTML pages too: forms post, the NDA shows, the viewer frames the copy", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const form = (body: Record<string, string | string[]>, cookie = "") => {
      const u = new URLSearchParams();
      for (const [k, v] of Object.entries(body)) for (const x of [v].flat()) u.append(k, x);
      return { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://candor.sh", "cf-connecting-ip": "198.51.100.4", ...(cookie ? { cookie } : {}) }, body: u.toString() };
    };
    const r1 = await w.app.request("https://candor.sh/p/acme/request", form({ email: "a@customer.example", evidenceIds: [p.nda.id] }));
    expect(r1.status).toBe(202);
    expect(await r1.text()).toContain('name="code"');
    const r2 = await w.app.request("https://candor.sh/p/acme/code", form({ email: "a@customer.example", code: lastCode(w, "a@customer.example")! }));
    const cookie = r2.headers.get("set-cookie")!.split(";")[0]!;
    expect(await r2.text()).toContain("I accept this agreement");
    const r3 = await w.app.request("https://candor.sh/p/acme/nda", form({ accept: "true", revision: "1" }, cookie));
    expect(r3.status).toBe(303);
    expect(r3.headers.get("location")).toBe("/p/acme");
    const home = await (await w.app.request("https://candor.sh/p/acme", { headers: { cookie } })).text();
    expect(home).toContain("Your access");
    const viewer = await w.app.request(`https://candor.sh/p/acme/e/${p.nda.id}`, { headers: { cookie } });
    const html = await viewer.text();
    expect(html).toContain(`<iframe class="doc" src="/p/acme/e/${p.nda.id}/bytes"`);
    expect(html).toContain("deter and trace");
    expect(html).not.toMatch(/prevents? copying/);
    expect(html).not.toContain("download=1");
  });

  it("takes the forms of its own no-referrer pages, which a browser posts with `Origin: null`, and nothing cross-site", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const page = await w.app.request("https://candor.sh/p/acme", { headers: { accept: "text/html" } });
    expect(await page.text()).toContain('<meta name="referrer" content="no-referrer">');
    // Under no-referrer a browser serializes the form post's origin as the literal `null` (Fetch, "append a request Origin header").
    const form = (body: Record<string, string | string[]>, headers: Record<string, string>, cookie = "") => {
      const u = new URLSearchParams();
      for (const [k, v] of Object.entries(body)) for (const x of [v].flat()) u.append(k, x);
      return { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.4", ...headers, ...(cookie ? { cookie } : {}) }, body: u.toString() };
    };
    const own = { origin: "null", "sec-fetch-site": "same-origin" };
    for (const other of [{ origin: "null", "sec-fetch-site": "cross-site" }, { origin: "null" }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }, { origin: "https://candor.sh", "sec-fetch-site": "same-site" }] as Record<string, string>[]) {
      const r = await w.app.request("https://candor.sh/p/acme/request", form({ email: "a@customer.example", evidenceIds: [p.nda.id] }, other));
      expect(r.status, JSON.stringify(other)).toBe(403);
    }
    expect(lastCode(w, "a@customer.example")).toBeNull();
    const r1 = await w.app.request("https://candor.sh/p/acme/request", form({ email: "a@customer.example", evidenceIds: [p.nda.id] }, own));
    expect(r1.status).toBe(202);
    const r2 = await w.app.request("https://candor.sh/p/acme/code", form({ email: "a@customer.example", code: lastCode(w, "a@customer.example")! }, own));
    expect(r2.status).toBe(200);
    const cookie = r2.headers.get("set-cookie")!.split(";")[0]!;
    const r3 = await w.app.request("https://candor.sh/p/acme/nda", form({ accept: "true", revision: "1" }, own, cookie));
    expect(r3.status).toBe(303);
    expect(r3.headers.get("location")).toBe("/p/acme");
  });

  it("raises a work card for approval-tier evidence after the NDA, and grants only when a person decides", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    const r = await g.reach("rev@customer.example", [p.nda.id, p.approval.id]);
    expect(r).toMatchObject({ status: 202, body: { error: "awaiting_approval" } });
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).body.error).toBe("awaiting_approval");
    const [card] = outbox(w, ACCESS_EVENT_TYPES.requested);
    expect(card.data).toMatchObject({ evidenceCount: 2, object: { is: "work", state: "open", title: "Access request" } });
    expect(card.data.links).toHaveLength(2);
    expect(w.rows("SELECT * FROM grants")).toEqual([]);

    const list = await w.call("GET", "/v1/access_requests?state=pending", await w.personToken(BOB, "member"));
    const req = list.body.requests[0];
    expect(req).toMatchObject({ tier: "approval", ndaAccepted: true, state: "pending" });
    const decided = await w.call("POST", `/v1/access_requests/${req.id}/decide`, await w.personToken(ADA, "admin"), { decision: "grant", expiresInDays: 7, maxViews: 5 });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    expect(decided.body.grant).toMatchObject({ maxViews: 5, state: "active", allowDownload: false });
    expect(Date.parse(decided.body.grant.expiresAt) - w.now()).toBeLessThanOrEqual(7 * 86_400_000);
    expect(w.mailer.sent.at(-1)).toMatchObject({ to: "rev@customer.example", tag: "guest-notice" });
    expect((await g.req("GET", "/state")).body).toMatchObject({ status: "granted" });
    expect((await g.req("GET", `/e/${p.approval.id}/bytes`)).status).toBe(200);
  });
});
