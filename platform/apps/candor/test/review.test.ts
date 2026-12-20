import type { EventEnvelope } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { describe, expect, it } from "vitest";
import { ANSWER_EVENT_TYPES, REVIEW_EVENT_TYPES, REVIEW_ITEM_EVENT_TYPES } from "../src/events.js";
import { METERS, PRICES } from "../src/meter.js";
import { COMPANY_OS_EVENT_TYPES } from "../src/reviews.js";
import { fakeWallet } from "./fake-wallet.js";
import { ADA, BOB, ORG_A, ORG_B, world, type World } from "./harness.js";
import { CSV, getReview, importReview, outbox, POLICY } from "./review-kit.js";
import { workbook } from "./zip-kit.js";

/**
 * Security reviews (ADR 0078 decisions 7, 12, 13, 16): a questionnaire is
 * imported from Candor's space in Drive and charged once; every item is
 * approved by a person, cite or reject; a review is submitted once, only
 * when every applicable item is approved, and the submission is logged; a
 * Company OS commit sends what cited the document back to a person.
 */

async function approveAll(w: World, id: string, text = "Yes, AES-256 with keys in a KMS.") {
  const t = await w.personToken(ADA, "admin");
  const { items } = await getReview(w, id);
  for (const i of items) {
    if (!i.applies || i.state === "approved") continue;
    const body = i.rowId === "enc" ? { text, citations: [POLICY] } : { text: "Keys rotate every 90 days.", citations: [POLICY] };
    const r = await w.call("POST", `/v1/reviews/${id}/items/${i.id}/approve`, t, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
}

describe("importing a questionnaire", () => {
  it("reads a CSV from Candor's space, makes one item per question, charges candor.review once and queues review.received", async () => {
    const w = await world();
    const { res, file } = await importReview(w, { recipientDomain: "customer.example" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const review = res.body.review;
    expect(review).toMatchObject({ state: "received", itemCount: 3, recipientDomain: "customer.example", sourceDriveUrn: w.drive.urn(file) });
    const { items } = await getReview(w, review.id);
    expect(items.map((i) => [i.rowId, i.state, i.applies])).toEqual([
      ["enc", "open", true],
      ["rot", "open", true],
      // A conditional question applies only once its condition holds on approved answers.
      ["why", "open", false],
    ]);
    expect([...w.wallet.charges.values()]).toEqual([{ org: ORG_A, meter: METERS.review, micros: PRICES[METERS.review], quantity: 1, agentId: null }]);
    expect(w.rows("SELECT meter, quantity, sent_at IS NOT NULL AS sent FROM meter_outbox")).toEqual([{ meter: METERS.review, quantity: 1, sent: 1 }]);
    const [received] = outbox(w, REVIEW_EVENT_TYPES.received);
    expect(received!.e).toMatchObject({ subject: review.urn, orgid: ORG_A });
    // The counterparty's questions never ride the bus.
    expect(JSON.stringify(outbox(w))).not.toContain("encrypted at rest");
  });

  it("reads an XLSX workbook the same way", async () => {
    const w = await world();
    const data = await workbook([
      ["id", "section", "question", "type"],
      ["mfa", "Access", "Do you enforce MFA?", "yes/no"],
    ]);
    const f = w.drive.add({ org: ORG_A, data, mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const r = await w.call("POST", "/v1/reviews", await w.personToken(ADA, "admin"), { sourceDriveUrn: w.drive.urn(f) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await getReview(w, r.body.review.id)).items.map((i) => i.rowId)).toEqual(["mfa"]);
  });

  it("refuses a file with any problem whole, writes nothing and charges nothing", async () => {
    const w = await world();
    const { res } = await importReview(w, { csv: "id,question,type\na,One?,yes/no\na,Two?,yes/no\n" });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("row 3");
    expect(w.rows("SELECT * FROM reviews")).toEqual([]);
    expect(w.wallet.calls).toEqual([]);
  });

  it("refuses a file outside Candor's space, unscanned or from another workspace", async () => {
    const w = await world();
    const t = await w.personToken(ADA, "admin");
    for (const f of [w.drive.add({ org: ORG_A, data: CSV, space: "workspace" }), w.drive.add({ org: ORG_A, data: CSV, scan: "pending" }), w.drive.add({ org: ORG_B, data: CSV })]) {
      const r = await w.call("POST", "/v1/reviews", t, { sourceDriveUrn: w.drive.urn(f) });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe("file_not_ready");
    }
    expect(w.rows("SELECT * FROM reviews")).toEqual([]);
  });

  it("over REST, only an owner or admin imports: a member, another app and an agent are refused (agents use review_import)", async () => {
    const w = await world();
    expect((await importReview(w, { token: await w.personToken(BOB, "member") })).res.body.error).toBe("forbidden");
    expect((await importReview(w, { token: await w.appToken() })).res.body.error).toBe("person_required");
    expect((await importReview(w, { token: await w.agentToken() })).res.body.error).toBe("person_required");
    expect(w.rows("SELECT * FROM reviews")).toEqual([]);
    expect(w.wallet.calls).toEqual([]);
  });

  it("passes billing's refusal through unchanged: 402 with its body, 403 for a budget", async () => {
    const poor = fakeWallet({ [ORG_A]: 10 });
    const w = await world({ wallet: poor });
    const r = await importReview(w);
    expect(r.res.status).toBe(402);
    expect(r.res.body).toEqual({ error: "insufficient_funds", x402Version: 1, accepts: [{ scheme: "exact" }] });
    expect(w.rows("SELECT * FROM reviews")).toEqual([]);

    const capped = fakeWallet({ [ORG_A]: 1e12 });
    capped.state.budgetRefused.add(ORG_A);
    const w2 = await world({ wallet: capped });
    const r2 = await importReview(w2);
    expect(r2.res.status).toBe(403);
    expect(r2.res.body.error).toBe("budget_exceeded");
  });

  it("with billing down, imports and leaves the charge waiting in the meter outbox", async () => {
    const w = await world();
    w.wallet.state.down = true;
    const r = await importReview(w);
    expect(r.res.status).toBe(201);
    expect(w.rows("SELECT meter, sent_at FROM meter_outbox")).toEqual([{ meter: METERS.review, sent_at: null }]);
  });
});

describe("drafting from the library and approving each item (decisions 7, 12)", () => {
  it("with an empty library, every item goes to a person; each approval joins the library; the next review is drafted by the matcher", async () => {
    const w = await world();
    const first = (await importReview(w)).res.body.review;
    const t = await w.personToken(ADA, "admin");
    const d = await w.call("POST", `/v1/reviews/${first.id}/draft`, t, {});
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ drafted: 0, needsHuman: 3, review: { state: "in_review" } });
    expect(d.body.items.every((i: { reason: string }) => i.reason === "no_match")).toBe(true);
    // Each item is its own Inbox card.
    expect(outbox(w, REVIEW_ITEM_EVENT_TYPES.proposed).map((o) => o.e.data.object.is)).toEqual(["work", "work", "work"]);

    await approveAll(w, first.id);
    const after = await getReview(w, first.id);
    expect(after.review.state).toBe("approved");
    // "why" applies only when encryption is answered no: it is not needed.
    expect(after.items.map((i) => [i.rowId, i.state, i.applies])).toEqual([
      ["enc", "approved", true],
      ["rot", "approved", true],
      ["why", "needs_human", false],
    ]);
    expect(outbox(w, REVIEW_EVENT_TYPES.approved)).toHaveLength(1);
    expect(outbox(w, ANSWER_EVENT_TYPES.approved)).toHaveLength(2);

    const second = (await importReview(w)).res.body.review;
    const d2 = await w.call("POST", `/v1/reviews/${second.id}/draft`, t, {});
    expect(d2.body).toMatchObject({ drafted: 2, needsHuman: 1 });
    const drafted = d2.body.items.filter((i: { state: string }) => i.state === "drafted");
    expect(drafted.map((i: { draftedBy: string; citations: string[] }) => [i.draftedBy, i.citations])).toEqual([
      ["matcher", [POLICY]],
      ["matcher", [POLICY]],
    ]);
    // A matched draft is still only a proposal: nothing is approved until a person approves it.
    expect((await getReview(w, second.id)).review.state).toBe("in_review");
    const enc = drafted[0];
    const ok = await w.call("POST", `/v1/reviews/${second.id}/items/${enc.id}/approve`, t, {});
    expect(ok.status).toBe(200);
    // Approving a matched draft as it stands reuses the library answer.
    expect(ok.body.answer.id).toBe(enc.answerId);
  });

  it("cite or reject: an answer without a resolving citation is never approved", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    const t = await w.personToken(ADA, "admin");
    const { items } = await getReview(w, r.id);
    const enc = items[0]!;
    for (const citations of [[], ["https://example.com/policy.pdf"], ["urn:admetos:candor:evidence:evi_000000000000000000000000"], ["urn:admetos:drive:file:fil_00000000000000000001"]]) {
      const res = await w.call("POST", `/v1/reviews/${r.id}/items/${enc.id}/approve`, t, { text: "Yes.", citations });
      expect(res.status, JSON.stringify(citations)).toBe(422);
      expect(res.body.error).toBe("uncited");
    }
    // Without a draft, a person writes the answer.
    expect((await w.call("POST", `/v1/reviews/${r.id}/items/${enc.id}/approve`, t, { citations: [POLICY] })).status).toBe(400);
    // The type holds: a yes/no answer starts with yes or no.
    expect((await w.call("POST", `/v1/reviews/${r.id}/items/${enc.id}/approve`, t, { text: "Mostly.", citations: [POLICY] })).status).toBe(400);
    expect(w.rows("SELECT * FROM answers")).toEqual([]);
    expect((await getReview(w, r.id)).items[0]!.state).toBe("open");
  });

  it("only a person who is an owner or admin approves an item, and only once", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    const enc = (await getReview(w, r.id)).items[0]!;
    const path = `/v1/reviews/${r.id}/items/${enc.id}/approve`;
    const body = { text: "Yes.", citations: [POLICY] };
    expect((await w.call("POST", path, await w.agentToken(), body)).body.error).toBe("person_required");
    expect((await w.call("POST", path, await w.appToken(), body)).status).toBe(403);
    expect((await w.call("POST", path, await w.personToken(BOB, "member"), body)).body.error).toBe("forbidden");
    expect((await w.call("POST", path, await w.personToken(ADA, "admin"), body)).status).toBe(200);
    expect((await w.call("POST", path, await w.personToken(ADA, "admin"), body)).status).toBe(409);
    expect(outbox(w, REVIEW_ITEM_EVENT_TYPES.approved)).toHaveLength(1);
  });

  it("a review in one workspace is not found from another", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    expect((await w.call("GET", `/v1/reviews/${r.id}`, await w.personToken(ADA, "admin", ORG_B))).status).toBe(404);
    expect((await w.call("POST", `/v1/reviews/${r.id}/draft`, await w.personToken(ADA, "admin", ORG_B), {})).status).toBe(404);
  });
});

describe("submitting (irreversible, decision 7)", () => {
  it("is refused until every applicable item is approved", async () => {
    const w = await world();
    const r = (await importReview(w, { recipientDomain: "customer.example" })).res.body.review;
    const t = await w.personToken(ADA, "admin");
    const s = await w.call("POST", `/v1/reviews/${r.id}/submit`, t, {});
    expect(s.status).toBe(409);
    expect(s.body.error).toBe("review_incomplete");
    expect(w.rows("SELECT * FROM disclosure_log")).toEqual([]);
  });

  it("once approved, submits once: logged, review.submitted queued, a second submit refused", async () => {
    const w = await world();
    const r = (await importReview(w, { recipientDomain: "customer.example" })).res.body.review;
    await approveAll(w, r.id);
    const t = await w.personToken(ADA, "admin");
    // The facts a gateway checked must be the review's own.
    expect((await w.call("POST", `/v1/reviews/${r.id}/submit`, t, { recipientDomain: "other.example" })).status).toBe(400);
    expect((await w.call("POST", `/v1/reviews/${r.id}/submit`, t, { itemCount: 99 })).status).toBe(400);
    const s = await w.call("POST", `/v1/reviews/${r.id}/submit`, t, { recipientDomain: "customer.example", itemCount: 3 });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.review.state).toBe("submitted");
    const log = w.rows("SELECT entry_json FROM disclosure_log").map((x) => JSON.parse(x.entry_json));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "review.submitted", actor: { id: ADA, type: "member" }, subject: r.urn });
    expect(outbox(w, REVIEW_EVENT_TYPES.submitted)).toHaveLength(1);
    const again = await w.call("POST", `/v1/reviews/${r.id}/submit`, t, {});
    expect(again.status).toBe(409);
    expect(w.rows("SELECT * FROM disclosure_log")).toHaveLength(1);
    // A submitted review stays as it was submitted.
    expect((await w.call("POST", `/v1/reviews/${r.id}/archive`, t, {})).status).toBe(409);
    expect((await w.call("POST", `/v1/reviews/${r.id}/draft`, t, {})).status).toBe(409);
  });

  it("only a person who is an owner or admin submits", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    await approveAll(w, r.id);
    expect((await w.call("POST", `/v1/reviews/${r.id}/submit`, await w.agentToken(), {})).body.error).toBe("person_required");
    expect((await w.call("POST", `/v1/reviews/${r.id}/submit`, await w.personToken(BOB, "member"), {})).body.error).toBe("forbidden");
    expect((await getReview(w, r.id)).review.state).toBe("approved");
  });

  it("exports the approved answers as CSV, every cell neutralised", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    await approveAll(w, r.id, "Yes, =cmd|' /C calc'!A0");
    const res = await w.app.request(`https://candor.sh/v1/reviews/${r.id}/answers.csv`, { headers: { authorization: `Bearer ${await w.personToken(ADA, "admin")}` } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Keys rotate every 90 days.");
    expect(text).not.toMatch(/(^|,)"?=cmd/m);
  });
});

describe("archiving", () => {
  it("cancels every open item's card and queues review.archived", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    const t = await w.personToken(ADA, "admin");
    await w.call("POST", `/v1/reviews/${r.id}/draft`, t, {});
    const a = await w.call("POST", `/v1/reviews/${r.id}/archive`, t, {});
    expect(a.status).toBe(200);
    expect(a.body.review.state).toBe("archived");
    expect(outbox(w, REVIEW_ITEM_EVENT_TYPES.canceled)).toHaveLength(3);
    expect(outbox(w, REVIEW_EVENT_TYPES.archived)).toHaveLength(1);
    expect((await w.call("POST", `/v1/reviews/${r.id}/submit`, t, {})).status).toBe(409);
  });
});

describe("staleness (decision 12): a Company OS commit sends what cited the document back to a person", () => {
  const committed = (org: string, doc = POLICY, source = "adm://companyos") =>
    createEvent({ source, type: COMPANY_OS_EVENT_TYPES.documentCommitted, subject: doc, orgid: org, actortype: "system", actorid: "companyos", data: { org, documentId: "pol_crypto", version: 2 } }) as EventEnvelope;

  it("marks approved answers stale and reopens approved and drafted items of unsubmitted reviews", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const done = (await importReview(w)).res.body.review;
    await approveAll(w, done.id);
    const submitted = (await importReview(w)).res.body.review;
    await approveAll(w, submitted.id);
    expect((await w.call("POST", `/v1/reviews/${submitted.id}/submit`, await w.personToken(ADA, "admin"), {})).status).toBe(200);

    const e = committed(ORG_A);
    expect((await w.deliver(e)).status).toBe(200);
    expect(w.rows("SELECT DISTINCT state FROM answers")).toEqual([{ state: "stale" }]);
    const reopened = await getReview(w, done.id);
    expect(reopened.review.state).toBe("in_review");
    expect(reopened.items.filter((i) => i.applies).map((i) => [i.state, i.reason])).toEqual([
      ["needs_human", "stale"],
      ["needs_human", "stale"],
    ]);
    // What was submitted stays as it was submitted.
    expect((await getReview(w, submitted.id)).items.filter((i) => i.applies).every((i) => i.state === "approved")).toBe(true);
    const stale = outbox(w, ANSWER_EVENT_TYPES.stale);
    expect(stale.length).toBeGreaterThan(0);
    expect(stale[0]!.e.causationid).toBe(e.id);
    // A stale answer is never offered by the matcher.
    const next = (await importReview(w)).res.body.review;
    expect((await w.call("POST", `/v1/reviews/${next.id}/draft`, await w.personToken(ADA, "admin"), {})).body.drafted).toBe(0);
    // The same delivery again changes nothing.
    expect((await w.deliver(e)).body).toMatchObject({ duplicate: true });
  });

  it("ignores another source, another workspace's payload, and a document nothing cites", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const r = (await importReview(w)).res.body.review;
    await approveAll(w, r.id);
    expect((await w.deliver(committed(ORG_A, POLICY, "adm://operate"))).status).toBe(200);
    expect((await w.deliver(committed(ORG_A, "urn:admetos:companyos:document:pol_other"))).status).toBe(200);
    const forged = createEvent({ source: "adm://companyos", type: COMPANY_OS_EVENT_TYPES.documentCommitted, subject: POLICY, orgid: ORG_A, actortype: "system", actorid: "companyos", data: { org: ORG_B } }) as EventEnvelope;
    expect((await w.deliver(forged)).status).toBe(200);
    expect(w.rows("SELECT DISTINCT state FROM answers")).toEqual([{ state: "approved" }]);
    expect((await getReview(w, r.id)).review.state).toBe("approved");
  });
});
