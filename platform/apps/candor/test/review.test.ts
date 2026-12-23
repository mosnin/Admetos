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

/** The SQL of a batch's statements (the test adapter keeps it), to fail or interleave one particular write. */
const sqlOf = (statements: D1PreparedStatement[]) => statements.map((x) => (x as unknown as { sql: string }).sql);
const submitting = (statements: D1PreparedStatement[]) => sqlOf(statements).some((q) => q.includes("SET state = 'submitted'"));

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

  it("a retry under the caller's key after the write failed is never a second charge; a new import of the same file is", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A, data: CSV, mediaType: "text/csv" });
    const t = await w.personToken(ADA, "admin");
    const batch = w.d1.batch.bind(w.d1);
    w.d1.batch = (async (statements: D1PreparedStatement[]) => {
      if (!sqlOf(statements).some((q) => q.includes("INSERT INTO reviews"))) return batch(statements);
      w.d1.batch = batch;
      throw new Error("D1_ERROR: storage operation exceeded timeout");
    }) as typeof w.d1.batch;
    const body = { sourceDriveUrn: w.drive.urn(f), idempotencyKey: "import-0001" };
    expect((await w.call("POST", "/v1/reviews", t, body)).status).toBeGreaterThanOrEqual(500);
    expect(w.rows("SELECT count(*) AS n FROM reviews")[0].n).toBe(0);
    expect(w.wallet.spent(ORG_A)).toBe(PRICES[METERS.review]);
    const made = await w.call("POST", "/v1/reviews", t, body);
    expect(made.status).toBe(201);
    expect(w.wallet.spent(ORG_A)).toBe(PRICES[METERS.review]);
    // The same key again (the answer was lost): the same review, no charge.
    const again = await w.call("POST", "/v1/reviews", t, body);
    expect(again.body.review.id).toBe(made.body.review.id);
    expect(w.rows("SELECT count(*) AS n FROM reviews")[0].n).toBe(1);
    expect(w.wallet.spent(ORG_A)).toBe(PRICES[METERS.review]);
    // A key is for one import: another file under it is refused.
    const other = w.drive.add({ org: ORG_A, data: CSV, mediaType: "text/csv" });
    expect((await w.call("POST", "/v1/reviews", t, { sourceDriveUrn: w.drive.urn(other), idempotencyKey: "import-0001" })).status).toBe(400);
    // A new import of the same file is a new review and a new charge.
    expect((await w.call("POST", "/v1/reviews", t, { sourceDriveUrn: w.drive.urn(f), idempotencyKey: "import-0002" })).status).toBe(201);
    expect(w.wallet.spent(ORG_A)).toBe(2 * PRICES[METERS.review]);
    expect(w.rows("SELECT count(*) AS n FROM meter_outbox WHERE meter = ?", METERS.review)[0].n).toBe(2);
  });

  it("imports that race: under one key, one review for the one charge; without a key, one charge per review", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A, data: CSV, mediaType: "text/csv" });
    const t = await w.personToken(ADA, "admin");
    const keyed = await Promise.all([1, 2, 3].map(() => w.call("POST", "/v1/reviews", t, { sourceDriveUrn: w.drive.urn(f), idempotencyKey: "race-key-1" })));
    expect(keyed.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(keyed.map((r) => r.body.review.id)).size).toBe(1);
    expect(w.rows("SELECT count(*) AS n FROM reviews")[0].n).toBe(1);
    expect(w.wallet.spent(ORG_A)).toBe(PRICES[METERS.review]);
    const bare = await Promise.all([1, 2].map(() => w.call("POST", "/v1/reviews", t, { sourceDriveUrn: w.drive.urn(f) })));
    expect(bare.map((r) => r.status)).toEqual([201, 201]);
    expect(w.rows("SELECT count(*) AS n FROM reviews")[0].n).toBe(3);
    expect(w.wallet.spent(ORG_A)).toBe(3 * PRICES[METERS.review]);
    expect(w.rows("SELECT count(*) AS n FROM meter_outbox WHERE meter = ?", METERS.review)[0].n).toBe(3);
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
    const ok = await w.call("POST", `/v1/reviews/${second.id}/items/${enc.id}/approve`, t, { seen: enc.version });
    expect(ok.status).toBe(200);
    // Approving a matched draft as it stands reuses the library answer.
    expect(ok.body.answer.id).toBe(enc.answerId);
  });

  it("cite or reject for the matcher too: a library answer whose evidence was withdrawn is not offered as approvable", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const ev = (await w.call("POST", "/v1/evidence", admin, { driveUrn: w.drive.urn(w.drive.add({ org: ORG_A })), title: "Encryption policy", tier: "nda" })).body.evidence;
    const first = (await importReview(w)).res.body.review;
    for (const i of (await getReview(w, first.id)).items.filter((x) => x.applies)) {
      expect((await w.call("POST", `/v1/reviews/${first.id}/items/${i.id}/approve`, admin, { text: i.rowId === "enc" ? "Yes." : "Every 90 days.", citations: [ev.urn] })).status).toBe(200);
    }
    expect((await w.call("POST", `/v1/evidence/${ev.id}/withdraw`, admin)).status).toBe(200);
    const next = (await importReview(w)).res.body.review;
    const d = await w.call("POST", `/v1/reviews/${next.id}/draft`, admin, {});
    expect(d.status).toBe(200);
    expect(d.body.drafted).toBe(0);
    const matched = d.body.items.filter((i: { draftedBy: string | null }) => i.draftedBy === "matcher");
    expect(matched.length).toBeGreaterThan(0);
    for (const i of matched) expect([i.state, i.reason]).toEqual(["needs_human", "uncited"]);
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

  it("a product's machine token is refused too, and the review stays approved", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    await approveAll(w, r.id);
    expect((await w.call("POST", `/v1/reviews/${r.id}/submit`, await w.appToken(), {})).body.error).toBe("person_required");
    expect((await getReview(w, r.id)).review.state).toBe("approved");
    expect(w.rows("SELECT * FROM disclosure_log")).toEqual([]);
  });

  it("an approved answer citing evidence that was withdrawn since is refused as uncited, and nothing is submitted or logged", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const f = w.drive.add({ org: ORG_A });
    const ev = (await w.call("POST", "/v1/evidence", admin, { driveUrn: w.drive.urn(f), title: "Encryption policy", tier: "nda" })).body.evidence;
    const r = (await importReview(w)).res.body.review;
    for (const i of (await getReview(w, r.id)).items.filter((x) => x.applies)) {
      const text = i.rowId === "enc" ? "Yes, AES-256." : "Keys rotate every 90 days.";
      expect((await w.call("POST", `/v1/reviews/${r.id}/items/${i.id}/approve`, admin, { text, citations: [ev.urn] })).status).toBe(200);
    }
    expect((await getReview(w, r.id)).review.state).toBe("approved");
    expect((await w.call("POST", `/v1/evidence/${ev.id}/withdraw`, admin)).status).toBe(200);
    const s = await w.call("POST", `/v1/reviews/${r.id}/submit`, admin, {});
    expect(s.status).toBe(422);
    expect(s.body.error).toBe("uncited");
    expect((await getReview(w, r.id)).review.state).toBe("approved");
    expect(w.rows("SELECT * FROM disclosure_log")).toEqual([]);
    expect(outbox(w, REVIEW_EVENT_TYPES.submitted)).toHaveLength(0);
  });

  it("checks and submits atomically: an item sent back to a person between the check and the write stops the submission", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    await approveAll(w, r.id);
    const item = (await getReview(w, r.id)).items.find((i) => i.applies)!;
    // A Company OS commit lands after the completeness check, before the submission's write.
    const batch = w.d1.batch.bind(w.d1);
    w.d1.batch = (async (statements: D1PreparedStatement[]) => {
      if (submitting(statements)) {
        w.d1.batch = batch;
        w.raw.prepare("UPDATE review_items SET state = 'needs_human', reason = 'stale', updated_at = ? WHERE item_id = ?").run(new Date(w.now() + 1).toISOString(), item.id);
      }
      return batch(statements);
    }) as typeof w.d1.batch;
    const s = await w.call("POST", `/v1/reviews/${r.id}/submit`, await w.personToken(ADA, "admin"), {});
    expect(s.status).toBe(409);
    expect((await getReview(w, r.id)).review.state).not.toBe("submitted");
    expect(w.rows("SELECT * FROM disclosure_log")).toEqual([]);
    expect(outbox(w, REVIEW_EVENT_TYPES.submitted)).toHaveLength(0);
  });

  it("checks and submits atomically: evidence withdrawn between the check and the write stops the submission", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const ev = (await w.call("POST", "/v1/evidence", admin, { driveUrn: w.drive.urn(w.drive.add({ org: ORG_A })), title: "Encryption policy", tier: "nda" })).body.evidence;
    const r = (await importReview(w)).res.body.review;
    for (const i of (await getReview(w, r.id)).items.filter((x) => x.applies)) {
      expect((await w.call("POST", `/v1/reviews/${r.id}/items/${i.id}/approve`, admin, { text: i.rowId === "enc" ? "Yes." : "Every 90 days.", citations: [ev.urn] })).status).toBe(200);
    }
    const batch = w.d1.batch.bind(w.d1);
    w.d1.batch = (async (statements: D1PreparedStatement[]) => {
      if (submitting(statements)) {
        w.d1.batch = batch;
        w.raw.prepare("UPDATE evidence SET status = 'withdrawn' WHERE id = ?").run(ev.id);
      }
      return batch(statements);
    }) as typeof w.d1.batch;
    expect((await w.call("POST", `/v1/reviews/${r.id}/submit`, admin, {})).status).toBe(409);
    expect((await getReview(w, r.id)).review.state).toBe("approved");
    expect(w.rows("SELECT * FROM disclosure_log")).toEqual([]);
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

  it("an item approved again after a commit closes its card again: each approval has its own event key", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const r = (await importReview(w)).res.body.review;
    await approveAll(w, r.id);
    expect((await w.deliver(committed(ORG_A))).status).toBe(200);
    w.clock.offsetMs += 1000;
    await approveAll(w, r.id, "Yes, AES-256, re-checked.");
    const item = (await getReview(w, r.id)).items.find((i) => i.rowId === "enc")!;
    const approvals = outbox(w, REVIEW_ITEM_EVENT_TYPES.approved).filter((x) => x.e.data.itemId === item.id);
    expect(approvals).toHaveLength(2);
    expect(new Set(approvals.map((x) => x.e.idempotencykey)).size).toBe(2);
    expect(approvals.every((x) => x.e.data.object.state === "done")).toBe(true);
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
