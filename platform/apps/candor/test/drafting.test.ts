import { describe, expect, it } from "vitest";
import { gatewayDrafter, sanitizeDrafts, type DraftRequest, type Drafter } from "../src/drafting.js";
import { drainMeter, HOLD_LAPSE_MS, METERS, PRICES } from "../src/meter.js";
import { ADA, ORG_A, world, type World } from "./harness.js";
import { getReview, importReview, POLICY } from "./review-kit.js";

/**
 * LLM drafting (ADR 0078 decision 13): off until an owner or admin opts the
 * workspace in; it goes through the gateway as an agent (a fake here); it
 * is sent questions, approved answers and citation URNs, never evidence
 * bytes; what it drafts without a resolving citation goes to a person; and
 * it is metered by hold and capture.
 */

function fakeDrafter(answer: (req: DraftRequest) => { itemId: string; text: string; citations: string[] }[] = (req) => req.questions.map((q) => ({ itemId: q.itemId, text: q.answerType === "yes_no" ? "Yes." : "Quarterly.", citations: [POLICY] }))) {
  const seen: DraftRequest[] = [];
  const state = { down: false };
  const drafter: Drafter = {
    async draft(req) {
      seen.push(structuredClone(req));
      if (state.down) return { ok: false, code: "unavailable", message: "the gateway did not answer" };
      return { ok: true, drafts: answer(req), receipt: "rcp_0123456789" };
    },
  };
  return { drafter, seen, state };
}

const optIn = async (w: World, on = true) => expect((await w.call("PUT", "/v1/settings", await w.personToken(ADA, "admin"), { llmOptIn: on })).status).toBe(200);

describe("LLM drafting is off by default", () => {
  it("answers drafting_disabled until the workspace opts in, and the matcher still runs", async () => {
    const fake = fakeDrafter();
    const w = await world({ drafter: fake.drafter });
    const r = (await importReview(w)).res.body.review;
    const t = await w.personToken(ADA, "admin");
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, t, { useDrafter: true });
    expect(d.status).toBe(403);
    expect(d.body.error).toBe("drafting_disabled");
    expect(fake.seen).toEqual([]);
    expect(w.wallet.holds.size).toBe(0);
    expect((await w.call("POST", `/v1/reviews/${r.id}/draft`, t, {})).status).toBe(200);
    expect(fake.seen).toEqual([]);
  });

  it("an agent proposing onto an item is refused until the workspace opts in", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    const item = (await getReview(w, r.id)).items[0]!;
    const res = await w.call("POST", "/mcp", await w.agentToken(), { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "answer_propose", arguments: { review: r.urn, item: item.urn, text: "Yes.", citations: [POLICY] } } }, { "admetos-receipt-id": "rcp_0123456789" });
    expect(res.body.result).toMatchObject({ isError: true, structuredContent: { error: "drafting_disabled" } });
  });

  it("with no drafter set up, opted-in drafting is service_unavailable", async () => {
    const w = await world();
    await optIn(w);
    const r = (await importReview(w)).res.body.review;
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, await w.personToken(ADA, "admin"), { useDrafter: true });
    expect(d.status).toBe(503);
  });
});

describe("an agent proposing onto an item, opted in", () => {
  it("an uncited proposal goes to a person as needs_human; a cited one is drafted by the agent; neither is approved", async () => {
    const w = await world();
    await optIn(w);
    const r = (await importReview(w)).res.body.review;
    const [first, second] = (await getReview(w, r.id)).items;
    const propose = async (item: { urn: string }, citations: string[]) =>
      (await w.call("POST", "/mcp", await w.agentToken(), { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "answer_propose", arguments: { review: r.urn, item: item.urn, text: "Yes.", citations } } }, { "admetos-receipt-id": "rcp_0123456789" })).body.result;
    const uncited = await propose(first!, []);
    expect(uncited.isError).toBeUndefined();
    expect(uncited.structuredContent.item).toMatchObject({ state: "needs_human", reason: "uncited", draftedBy: "agent" });
    const cited = await propose(second!, [POLICY]);
    expect(cited.structuredContent.item).toMatchObject({ state: "drafted", draftedBy: "agent", citations: [POLICY] });
    const after = await getReview(w, r.id);
    expect(after.items.some((i) => i.state === "approved")).toBe(false);
    expect(after.items.find((i) => i.id === first!.id)).toMatchObject({ state: "needs_human", reason: "uncited" });
  });
});

describe("opted in", () => {
  it("sends only text and URNs, reads nothing from Drive, and holds then captures candor.answer_draft per drafted item", async () => {
    const fake = fakeDrafter();
    const w = await world({ drafter: fake.drafter });
    await optIn(w);
    const r = (await importReview(w)).res.body.review;
    const readsBefore = w.drive.calls.filter((c) => c.op === "read").length;
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, await w.personToken(ADA, "admin"), { useDrafter: true });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body).toMatchObject({ drafted: 3, needsHuman: 0 });
    expect(d.body.items.every((i: { draftedBy: string; state: string }) => i.draftedBy === "drafter" && i.state === "drafted")).toBe(true);
    // Nothing was read from Drive to draft, and the request has no field that could carry bytes.
    expect(w.drive.calls.filter((c) => c.op === "read").length).toBe(readsBefore);
    expect(fake.seen).toHaveLength(1);
    const req = fake.seen[0]!;
    expect(Object.keys(req).sort()).toEqual(["library", "org", "questions", "reviewId"]);
    for (const q of req.questions) expect(Object.keys(q).every((k) => ["itemId", "section", "text", "answerType", "options"].includes(k))).toBe(true);
    expect(JSON.stringify(req)).not.toMatch(/%PDF|base64|https?:\/\//);
    // Hold for the questions sent, capture what was drafted.
    const [hold] = [...w.wallet.holds.values()];
    expect(hold).toMatchObject({ org: ORG_A, meter: METERS.answerDraft, micros: PRICES[METERS.answerDraft] * 3, captured: PRICES[METERS.answerDraft] * 3 });
    expect(w.rows("SELECT meter, quantity FROM meter_outbox WHERE meter = ?", METERS.answerDraft)).toEqual([{ meter: METERS.answerDraft, quantity: 3 }]);
    // Marked taken only because the capture succeeded.
    expect(w.rows("SELECT sent_at FROM meter_outbox WHERE meter = ?", METERS.answerDraft)[0].sent_at).not.toBeNull();
    // A draft is a proposal: a person still approves each item.
    expect((await getReview(w, r.id)).items.some((i) => i.state === "approved")).toBe(false);
  });

  it("an uncited or unresolvable draft goes to a person as needs_human (uncited), never as approvable", async () => {
    const fake = fakeDrafter((req) => req.questions.map((q, n) => ({ itemId: q.itemId, text: "Yes.", citations: n === 0 ? [] : ["urn:admetos:candor:evidence:evi_000000000000000000000000"] })));
    const w = await world({ drafter: fake.drafter });
    await optIn(w);
    const r = (await importReview(w)).res.body.review;
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, await w.personToken(ADA, "admin"), { useDrafter: true });
    expect(d.body.items.map((i: { state: string; reason: string }) => [i.state, i.reason])).toEqual([
      ["needs_human", "uncited"],
      ["needs_human", "uncited"],
      ["needs_human", "uncited"],
    ]);
    // Approving it as it stands is refused the same way.
    const first = d.body.items[0];
    expect((await w.call("POST", `/v1/reviews/${r.id}/items/${first.id}/approve`, await w.personToken(ADA, "admin"), { seen: first.version })).body.error).toBe("uncited");
  });

  it("a capture billing does not take leaves the charge unsent, and the drain charges it once after the hold lapses", async () => {
    const fake = fakeDrafter();
    const w = await world({ drafter: fake.drafter });
    await optIn(w);
    const r = (await importReview(w)).res.body.review;
    const settle = w.wallet.port.settle;
    w.wallet.port.settle = async () => {
      throw new Error("billing answered 503");
    };
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, await w.personToken(ADA, "admin"), { useDrafter: true });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    w.wallet.port.settle = settle;
    const row = w.rows("SELECT idempotency_key, quantity, micros, sent_at, next_at FROM meter_outbox WHERE meter = ?", METERS.answerDraft)[0];
    expect(row).toMatchObject({ quantity: 3, micros: PRICES[METERS.answerDraft] * 3, sent_at: null });
    // Not before the hold lapses: a capture still in flight is not raced.
    expect((await drainMeter(w.d1, w.wallet.port, w.now())).sent).toBe(0);
    expect((await drainMeter(w.d1, w.wallet.port, w.now() + HOLD_LAPSE_MS + 1000)).sent).toBe(1);
    expect(w.wallet.charges.get(row.idempotency_key)).toMatchObject({ micros: PRICES[METERS.answerDraft] * 3, quantity: 3 });
    expect((await drainMeter(w.d1, w.wallet.port, w.now() + 2 * HOLD_LAPSE_MS)).sent).toBe(0);
  });

  it("the drafter failing releases the hold and changes nothing", async () => {
    const fake = fakeDrafter();
    fake.state.down = true;
    const w = await world({ drafter: fake.drafter });
    await optIn(w);
    const r = (await importReview(w)).res.body.review;
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, await w.personToken(ADA, "admin"), { useDrafter: true });
    expect(d.status).toBe(503);
    expect([...w.wallet.holds.values()][0]!.captured).toBe(0);
    expect((await getReview(w, r.id)).items.every((i) => i.state === "open")).toBe(true);
  });

  it("a wallet that refuses the hold passes its refusal through and the drafter is never called", async () => {
    const fake = fakeDrafter();
    const w = await world({ drafter: fake.drafter });
    await optIn(w);
    const r = (await importReview(w)).res.body.review;
    w.wallet.state.budgetRefused.add(ORG_A);
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, await w.personToken(ADA, "admin"), { useDrafter: true });
    expect(d.status).toBe(403);
    expect(d.body.error).toBe("budget_exceeded");
    expect(fake.seen).toEqual([]);
  });
});

describe("the gateway adapter", () => {
  it("calls the gateway's tool as the agent, reads the receipt, and keeps only known items with URN citations", async () => {
    const calls: { url: string; auth: string | null; body: any }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, auth: new Headers(init.headers).get("authorization"), body });
      const structured = { drafts: [{ itemId: "rvi_1", text: "Yes.", citations: [POLICY, "javascript:alert(1)"] }, { itemId: "rvi_unknown", text: "x", citations: [POLICY] }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { resultType: "complete", structuredContent: structured } }), { status: 200, headers: { "content-type": "application/json", "admetos-receipt-id": "rcp_0123456789" } });
    }) as unknown as typeof fetch;
    const g = gatewayDrafter({ endpoint: () => "https://gateway.test/mcp", tool: "draft_answers", agentToken: async () => "agent-token", fetch: fetcher });
    const out = await g.draft({ org: ORG_A, reviewId: "rev_1", questions: [{ itemId: "rvi_1", section: "", text: "Encrypted?", answerType: "yes_no" }], library: [] });
    expect(calls[0]).toMatchObject({ url: "https://gateway.test/mcp", auth: "Bearer agent-token", body: { method: "tools/call", params: { name: "draft_answers" } } });
    expect(calls[0]!.body.params._meta).toMatchObject({
      "com.admetos/accept-credential": false,
      "com.admetos/idempotency-key": expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      "com.admetos/untrusted-input": { app: "candor", tool: "review_get" },
    });
    expect(out).toEqual({ ok: true, drafts: [{ itemId: "rvi_1", text: "Yes.", citations: [POLICY] }], receipt: "rcp_0123456789" });
  });

  it("sanitizes: bounded text, at most 19 citations, nothing for an unknown item", () => {
    const d = sanitizeDrafts([{ itemId: "a", text: "y".repeat(9000), citations: Array.from({ length: 30 }, (_, i) => `urn:admetos:companyos:document:d${i}`) }, { itemId: "b", text: 7 }, { itemId: "a", text: "again", citations: [] }], new Set(["a", "b"]));
    expect(d).toHaveLength(1);
    expect(d[0]!.text.length).toBeLessThanOrEqual(8000);
    expect(d[0]!.citations.length).toBeLessThanOrEqual(19);
    expect(sanitizeDrafts("nonsense", new Set(["a"]))).toEqual([]);
  });
});
