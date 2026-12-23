import { describe, expect, it } from "vitest";
import type { Drafter } from "../src/drafting.js";
import { ANSWER_EVENT_TYPES, TRUST_PAGE_EVENT_TYPES } from "../src/events.js";
import { METERS, recordTrustPageDays } from "../src/meter.js";
import { REINSTALL_GRACE_MS } from "../src/members.js";
import { CODE_TRIES, SESSION_MS } from "../src/portal.js";
import { ensureSubscriptions } from "../src/subscriptions.js";
import { ADA, installationRemoved, manifest, ORG_A, orgDeleted, removed, world, type World } from "./harness.js";
import { guest, lastCode, samplePdf, setUpPortal } from "./portal-kit.js";
import { CSV, getReview, importReview, outbox, POLICY } from "./review-kit.js";

/**
 * Review round 2: each finding that was a behaviour defect, as the behaviour it should have had.
 */
const HOUR = 3600_000;
const sqlOf = (statements: D1PreparedStatement[]) => statements.map((s) => (s as unknown as { sql: string }).sql);

describe("a questionnaire is never evidence (ADR 0078 decision 4)", () => {
  it("refuses to import an evidence item's Drive file, or a watermarked copy of one, and charges nothing", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const matrix = w.drive.add({ org: ORG_A, data: "Requirement,Text\nAC-1,Access is reviewed quarterly\n", mediaType: "text/csv" });
    const ev = await w.call("POST", "/v1/evidence", admin, { driveUrn: w.drive.urn(matrix), title: "Control matrix", tier: "approval" });
    expect(ev.status, JSON.stringify(ev.body)).toBe(201);
    const r = await w.call("POST", "/v1/reviews", admin, { sourceDriveUrn: w.drive.urn(matrix) });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/security evidence/);
    // A watermarked copy lives in the same space; it is refused the same way.
    const copy = w.drive.add({ org: ORG_A, data: CSV, mediaType: "text/csv" });
    w.raw
      .prepare("INSERT INTO renditions (org_id, id, grant_id, evidence_id, drive_urn, evidence_version, rendition_version, created_at) VALUES (?, 'rnd_1', 'grt_1', ?, ?, 'v1', ?, ?)")
      .run(ORG_A, ev.body.evidence.id, w.drive.urn(copy), copy.versionId, new Date().toISOString());
    expect((await w.call("POST", "/v1/reviews", admin, { sourceDriveUrn: w.drive.urn(copy) })).status).toBe(400);
    expect(w.rows("SELECT count(*) AS n FROM reviews")[0].n).toBe(0);
    expect(w.wallet.charges.size).toBe(0);
  });
});

describe("the code's tries (ADR 0014)", () => {
  it("cannot be raced: guesses sent at once share the five tries, and the right code after them is spent", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.req("POST", "/request", { email: "race@customer.example", evidenceIds: [p.nda.id] });
    const right = lastCode(w, "race@customer.example")!;
    const wrong = right === "000000" ? "000001" : "000000";
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => guest(w, "acme", `198.51.100.${i + 1}`).req("POST", "/code", { email: "race@customer.example", code: wrong })));
    const errors = answers.map((a) => a.body.error);
    // Exactly CODE_TRIES guesses were compared (the last of them used the code up); the rest found no try left.
    expect(errors.filter((e) => e === "wrong_code")).toHaveLength(CODE_TRIES - 1);
    expect(errors.every((e) => ["wrong_code", "too_many_attempts", "code_expired"].includes(e))).toBe(true);
    expect((await g.req("POST", "/code", { email: "race@customer.example", code: right })).body.error).toBe("code_expired");
    expect(w.rows("SELECT count(*) AS n FROM otp_codes")[0].n).toBe(0);
  });
});

describe("signing in again reaches what the reviewer already has", () => {
  it("after the 12-hour session ends, a new code reaches the same grant: no second request, no second NDA", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("again@customer.example", [p.nda.id]);
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(200);
    w.clock.offsetMs = SESSION_MS + HOUR;
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(401);
    await g.req("POST", "/request", { email: "again@customer.example", evidenceIds: [p.nda.id] });
    const back = await g.req("POST", "/code", { email: "again@customer.example", code: lastCode(w, "again@customer.example")! });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({ status: "granted", evidenceIds: [p.nda.id] });
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(200);
    expect(w.rows("SELECT count(*) AS n FROM access_requests")[0].n).toBe(1);
    expect(w.rows("SELECT count(*) AS n FROM nda_acceptances")[0].n).toBe(1);
  });

  it("an approval decided after the session ended is reachable: the reviewer signs in and reads", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("slow@customer.example", [p.approval.id]);
    const request = w.rows("SELECT id FROM access_requests")[0].id;
    w.clock.offsetMs = SESSION_MS + HOUR;
    expect((await w.call("POST", `/v1/access_requests/${request}/decide`, await w.personToken(ADA, "admin"), { decision: "grant" })).status).toBe(200);
    await g.req("POST", "/request", { email: "slow@customer.example", evidenceIds: [p.approval.id] });
    const back = await g.req("POST", "/code", { email: "slow@customer.example", code: lastCode(w, "slow@customer.example")! });
    expect(back.body).toMatchObject({ status: "granted" });
    expect((await g.req("GET", `/e/${p.approval.id}/bytes`)).status).toBe(200);
    expect(w.rows("SELECT count(*) AS n FROM access_requests")[0].n).toBe(1);
  });

  it("a pending request is continued, and a resumed grant is reached again after suspension ended its sessions", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    const r1 = await g.req("POST", "/request", { email: "later@customer.example", evidenceIds: [p.approval.id] });
    expect(r1.status).toBe(202);
    await g.req("POST", "/code", { email: "later@customer.example", code: lastCode(w, "later@customer.example")! });
    await g.req("POST", "/nda", { accept: true, revision: 1 });
    w.clock.offsetMs = 2 * 60_000;
    await g.req("POST", "/request", { email: "later@customer.example", evidenceIds: [p.approval.id] });
    const again = await g.req("POST", "/code", { email: "later@customer.example", code: lastCode(w, "later@customer.example")! });
    expect(again.body.error).toBe("awaiting_approval");
    expect(w.rows("SELECT count(*) AS n FROM access_requests")[0].n).toBe(1);

    const admin = await w.personToken(ADA, "admin");
    const decided = await w.call("POST", `/v1/access_requests/${w.rows("SELECT id FROM access_requests")[0].id}/decide`, admin, { decision: "grant" });
    const grant = decided.body.grant.id;
    expect((await w.call("POST", `/v1/grants/${grant}/suspend`, admin)).status).toBe(200);
    expect((await g.req("GET", `/e/${p.approval.id}/bytes`)).status).toBe(401);
    expect((await w.call("POST", `/v1/grants/${grant}/resume`, admin)).status).toBe(200);
    w.clock.offsetMs = 4 * 60_000;
    await g.req("POST", "/request", { email: "later@customer.example", evidenceIds: [p.approval.id] });
    expect((await g.req("POST", "/code", { email: "later@customer.example", code: lastCode(w, "later@customer.example")! })).body).toMatchObject({ status: "granted" });
    expect((await g.req("GET", `/e/${p.approval.id}/bytes`)).status).toBe(200);
  });
});

describe("an evidence item's watermark switch (decision 10)", () => {
  it("an item with its watermark off is served as it is, even when it could not be stamped", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const admin = await w.personToken(ADA, "owner");
    const sheet = w.drive.add({ org: ORG_A, data: "control,status\nMFA,on\n", mediaType: "text/csv" });
    const ev = await w.call("POST", "/v1/evidence", admin, { driveUrn: w.drive.urn(sheet), title: "Control status", tier: "nda", watermark: false, allowDownload: true });
    expect(ev.status, JSON.stringify(ev.body)).toBe(201);
    await p.publish([p.pub.id, p.nda.id, p.approval.id, ev.body.evidence.id]);
    const g = guest(w, "acme");
    await g.reach("sheet@customer.example", [ev.body.evidence.id]);
    // A CSV is not shown in the browser, so it leaves as a file: a download, which the grant must allow (round 3).
    w.raw.prepare("UPDATE grants SET allow_download = 1").run();
    const read = await g.req("GET", `/e/${ev.body.evidence.id}/bytes`);
    expect(read.status).toBe(200);
    expect(read.body).toContain("MFA,on");
    const viewed = w.rows("SELECT entry_json FROM disclosure_log ORDER BY seq DESC LIMIT 1").map((r) => JSON.parse(r.entry_json))[0];
    expect(viewed).toMatchObject({ action: "evidence.downloaded", data: { watermarked: false } });
  });
});

describe("disclosure receipts per version", () => {
  it("a session that reads a version and then the next one confirmed gets a receipt for each", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("versions@customer.example", [p.nda.id]);
    const first = p.nda.file.versionId;
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(200);
    w.drive.version(p.nda.file.id, "unused");
    w.drive.files.get(p.nda.file.id)!.data = await samplePdf("SECOND-VERSION");
    expect((await w.call("PATCH", `/v1/evidence/${p.nda.id}`, await w.personToken(ADA, "admin"), { confirmVersion: true })).status).toBe(200);
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(200);
    const receipts = w.rows("SELECT evidence_version, views FROM disclosures ORDER BY first_at, evidence_version");
    expect(receipts).toHaveLength(2);
    expect(receipts.map((r) => r.evidence_version).sort()).toEqual([first, p.nda.file.versionId].sort());
    expect(receipts.every((r) => r.views === 1)).toBe(true);
  });
});

describe("a workspace that ends, and one that comes back", () => {
  it("removal withdraws the trust page and stops its daily charge; a deleted workspace is never charged", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await setUpPortal(w);
    expect(await recordTrustPageDays(w.d1, w.now())).toBe(1);
    await w.deliver(installationRemoved(ORG_A));
    expect(w.rows("SELECT state FROM trust_pages")).toEqual([{ state: "withdrawn" }]);
    expect(await recordTrustPageDays(w.d1, w.now() + 24 * HOUR)).toBe(0);
    // Even a page left published (a row from before this fix) is not charged once the workspace ended.
    w.raw.prepare("UPDATE trust_pages SET state = 'published'").run();
    await w.deliver(orgDeleted(ORG_A));
    expect(await recordTrustPageDays(w.d1, w.now() + 48 * HOUR)).toBe(0);
    expect(w.rows("SELECT count(*) AS n FROM meter_outbox WHERE meter = ?", METERS.trustPageDay)[0].n).toBe(1);
  });

  it("an owner or admin withdraws the page: the portal answers not found and the day is not charged", async () => {
    const w = await world();
    await setUpPortal(w);
    expect((await w.call("POST", "/v1/trust_page/withdraw", await w.personToken(ADA, "member"))).status).toBe(403);
    expect((await w.call("POST", "/v1/trust_page/withdraw", await w.personToken(ADA, "admin"))).status).toBe(200);
    expect((await guest(w, "acme").req("GET", "")).status).toBe(404);
    expect(await recordTrustPageDays(w.d1, w.now())).toBe(0);
    expect(outbox(w, TRUST_PAGE_EVENT_TYPES.withdrawn)).toHaveLength(1);
    expect(w.rows("SELECT entry_json FROM disclosure_log ORDER BY seq DESC LIMIT 1").map((r) => JSON.parse(r.entry_json).action)).toEqual(["trust_page.withdrawn"]);
    expect((await w.call("POST", "/v1/trust_page/withdraw", await w.personToken(ADA, "admin"))).status).toBe(409);
  });

  it("after a reinstall the portal serves again, the workspace is subscribed afresh, and lifecycle events are applied", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const p = await setUpPortal(w);
    await w.deliver(installationRemoved(ORG_A));
    expect((await guest(w, "acme").req("GET", "")).status).toBe(404);
    // Accounts mints for the new installation after the grace; move Candor's record of the removal back instead.
    w.raw.prepare("UPDATE ended_orgs SET ended_at = ?").run(new Date(Date.now() - REINSTALL_GRACE_MS - 60_000).toISOString());
    const owner = await w.personToken(ADA, "owner");
    expect((await w.call("GET", "/v1/me", owner)).status).toBe(200);
    expect(w.rows("SELECT * FROM ended_orgs")).toEqual([]);
    expect(w.rows("SELECT count(*) AS n FROM subscriptions WHERE org_id = ?", ORG_A)[0].n).toBe(0);
    // The page stays down until a person publishes it again.
    expect((await guest(w, "acme").req("GET", "")).status).toBe(404);
    await p.publish();
    expect((await guest(w, "acme").req("GET", "")).status).toBe(200);

    let n = 0;
    const made = await ensureSubscriptions(w.d1, { client: { create: async () => ({ id: `sub_new_${++n}`, secret: "whsec_reinstalled" }) }, key: w.key, subscribes: manifest.events.subscribes, now: w.now() });
    expect(made).toBe(manifest.events.subscribes.length);
    // A member removed after the reinstall is removed: the event arrives under the new subscription and is applied.
    const bob = "usr_bob00001";
    expect((await w.call("GET", "/v1/me", await w.personToken(bob, "member"))).status).toBe(200);
    expect((await w.deliver(removed(ORG_A, bob), "whsec_reinstalled")).status).toBe(200);
    expect((await w.call("GET", "/v1/me", await w.personToken(bob, "member"))).status).toBe(401);
  });

  it("a deleted workspace never comes back, whatever the token's age", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    await w.deliver(orgDeleted(ORG_A));
    w.raw.prepare("UPDATE ended_orgs SET ended_at = ?").run(new Date(Date.now() - REINSTALL_GRACE_MS - 60_000).toISOString());
    expect((await w.call("GET", "/v1/me", await w.personToken(ADA, "owner"))).status).toBe(401);
    expect(w.rows("SELECT reason FROM ended_orgs")).toEqual([{ reason: "organization_deleted" }]);
  });
});

describe("drafting runs one at a time (decision 15)", () => {
  it("a second run while one is drafting is refused, so the items are drafted and charged once", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const drafter: Drafter = {
      async draft(req) {
        calls++;
        await gate;
        return { ok: true, drafts: req.questions.map((q) => ({ itemId: q.itemId, text: q.answerType === "yes_no" ? "Yes." : "Quarterly.", citations: [POLICY] })), receipt: "rcp_0123456789" };
      },
    };
    const w = await world({ drafter });
    const admin = await w.personToken(ADA, "admin");
    expect((await w.call("PUT", "/v1/settings", admin, { llmOptIn: true })).status).toBe(200);
    const r = (await importReview(w)).res.body.review;
    const first = w.call("POST", `/v1/reviews/${r.id}/draft`, admin, { useDrafter: true });
    // Let the first run reach the drafter, then try again while it waits there.
    for (let i = 0; i < 50 && calls === 0; i++) await new Promise((res) => setTimeout(res, 1));
    const second = await w.call("POST", `/v1/reviews/${r.id}/draft`, admin, { useDrafter: true });
    expect(second.status).toBe(409);
    release();
    const done = await first;
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ drafted: 3, needsHuman: 0 });
    expect(calls).toBe(1);
    expect(w.wallet.holds.size).toBe(1);
    expect(w.rows("SELECT quantity FROM meter_outbox WHERE meter = ?", METERS.answerDraft)).toEqual([{ quantity: 3 }]);
    expect((await getReview(w, r.id)).review.state).toBe("in_review");
    // The claim ended: drafting again works.
    expect((await w.call("POST", `/v1/reviews/${r.id}/draft`, admin, {})).status).toBe(200);
  });

  it("a run that fails gives the claim back, and a claim a crashed run left lapses", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const r = (await importReview(w)).res.body.review;
    // No drafter is set up: the run fails after claiming, and the review is as it was.
    expect((await w.call("PUT", "/v1/settings", admin, { llmOptIn: true })).status).toBe(200);
    expect((await w.call("POST", `/v1/reviews/${r.id}/draft`, admin, { useDrafter: true })).status).toBe(503);
    expect((await getReview(w, r.id)).review.state).toBe("received");
    w.raw.prepare("UPDATE reviews SET state = 'drafting', updated_at = ?").run(new Date(Date.now() - 11 * 60_000).toISOString());
    expect((await w.call("POST", `/v1/reviews/${r.id}/draft`, admin, {})).status).toBe(200);
  });
});

describe("approving an item approves what the person saw", () => {
  it("an item sent back by a Company OS commit between the read and the write is a conflict, not an approval", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    const item = (await getReview(w, r.id)).items.find((i) => i.rowId === "enc")!;
    const batch = w.d1.batch.bind(w.d1);
    w.d1.batch = (async (statements: D1PreparedStatement[]) => {
      if (sqlOf(statements).some((q) => q.includes("UPDATE review_items SET state = 'approved'"))) {
        w.d1.batch = batch;
        w.raw.prepare("UPDATE review_items SET state = 'needs_human', reason = 'stale', updated_at = ? WHERE item_id = ?").run(new Date(Date.now() + 1000).toISOString(), item.id);
      }
      return batch(statements);
    }) as typeof w.d1.batch;
    const a = await w.call("POST", `/v1/reviews/${r.id}/items/${item.id}/approve`, await w.personToken(ADA, "admin"), { text: "Yes.", citations: [POLICY] });
    expect(a.status).toBe(409);
    expect(w.rows("SELECT state, reason FROM review_items WHERE item_id = ?", item.id)).toEqual([{ state: "needs_human", reason: "stale" }]);
    expect(w.rows("SELECT count(*) AS n FROM answers")[0].n).toBe(0);
  });
});

describe("a review's recipient", () => {
  it("a review imported without a domain names it before submitting; the tool says so rather than mismatching", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const r = (await importReview(w)).res.body.review;
    for (const i of (await getReview(w, r.id)).items.filter((x) => x.applies)) {
      await w.call("POST", `/v1/reviews/${r.id}/items/${i.id}/approve`, admin, { text: i.rowId === "enc" ? "Yes." : "Every 90 days.", citations: [POLICY] });
    }
    const submit = (domain: string) =>
      w.call("POST", "/mcp", admin, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "review_submit", arguments: { review: r.urn, recipientDomain: domain, itemCount: 3 } } });
    const early = await submit("customer.example");
    expect(early.body.result.structuredContent.message).toMatch(/names no recipient domain yet/);
    expect((await w.call("PATCH", `/v1/reviews/${r.id}`, await w.personToken(ADA, "member"), { recipientDomain: "customer.example" })).status).toBe(403);
    expect((await w.call("PATCH", `/v1/reviews/${r.id}`, admin, { recipientDomain: "Not A Domain" })).status).toBe(400);
    const set = await w.call("PATCH", `/v1/reviews/${r.id}`, admin, { recipientDomain: "customer.example" });
    expect(set.body.review.recipientDomain).toBe("customer.example");
    expect((await submit("other.example")).body.result.structuredContent.message).toMatch(/not the review's/);
    const ok = await submit("customer.example");
    expect(ok.body.result.isError, JSON.stringify(ok.body)).toBeUndefined();
    expect(ok.body.result.structuredContent.review.state).toBe("submitted");
    expect((await w.call("PATCH", `/v1/reviews/${r.id}`, admin, { recipientDomain: "customer.example" })).status).toBe(409);
  });
});

describe("pending decisions reach the Inbox (decision 7)", () => {
  async function propose(w: World, company: string) {
    const admin = await w.personToken(ADA, "admin");
    const page = (await w.call("GET", "/v1/trust_page", admin)).body.trustPage;
    const cs = await w.call("POST", "/v1/trust_page/changesets", await w.personToken("usr_bob00001", "member"), { baseVersion: page?.currentVersion ?? 0, content: { company } });
    expect(cs.status, JSON.stringify(cs.body)).toBe(201);
    return cs.body.changeset.id as string;
  }

  it("a trust page proposal is a work card, done when published, canceled when another version supersedes it", async () => {
    const w = await world();
    const a = await propose(w, "Acme Inc");
    const b = await propose(w, "Acme Incorporated");
    const opened = outbox(w, TRUST_PAGE_EVENT_TYPES.proposed);
    expect(opened.map((o) => o.e.subject)).toEqual([`urn:admetos:candor:changeset:${a}`, `urn:admetos:candor:changeset:${b}`]);
    expect(opened[0]!.e.data).toMatchObject({ changesetId: a, object: { is: "work", title: "Trust page change", state: "open" } });
    expect(JSON.stringify(opened)).not.toContain("Acme");
    expect((await w.call("POST", "/v1/trust_page/publish", await w.personToken(ADA, "admin"), { changeset: a })).status).toBe(200);
    const closed = outbox(w, TRUST_PAGE_EVENT_TYPES.proposalClosed).map((o) => [o.e.subject, o.e.data.object.state]);
    expect(closed.sort()).toEqual([[`urn:admetos:candor:changeset:${a}`, "done"], [`urn:admetos:candor:changeset:${b}`, "canceled"]].sort());
    expect(w.rows("SELECT id, state FROM changesets ORDER BY state")).toEqual([{ id: a, state: "applied" }, { id: b, state: "superseded" }]);
  });

  it("a library proposal is titled as a proposal, not as an approved answer", async () => {
    const w = await world();
    const p = await w.call("POST", "/v1/answers", await w.personToken(ADA, "admin"), { question: "Do you encrypt backups?", answerType: "yes_no", text: "Yes.", citations: [POLICY] });
    expect(p.status).toBe(201);
    expect(outbox(w, ANSWER_EVENT_TYPES.proposed)[0]!.e.data.object).toEqual({ is: "document", title: "Proposed answer" });
  });
});
