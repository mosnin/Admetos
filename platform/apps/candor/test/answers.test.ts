import { describe, expect, it } from "vitest";
import { ANSWER_EVENT_TYPES } from "../src/events.js";
import { ADA, BOB, ORG_A, ORG_B, world } from "./harness.js";
import { getReview, importReview, outbox, POLICY } from "./review-kit.js";

/**
 * The answer library (ADR 0078 decision 12): anyone in the workspace, or an
 * agent, may propose; only a person who is an owner or admin approves; an
 * answer is approved only with citations that resolve; a retired answer is
 * never offered again.
 */

const propose = async (w: Awaited<ReturnType<typeof world>>, citations: string[], token?: string) =>
  w.call("POST", "/v1/answers", token ?? (await w.personToken(ADA, "admin")), { question: "Is customer data encrypted at rest?", section: "Encryption", answerType: "yes_no", text: "Yes, AES-256.", citations });

describe("the answer library", () => {
  it("an uncited proposal is kept for a person (needs_human) and can never be approved as it stands", async () => {
    const w = await world();
    const p = await propose(w, []);
    expect(p.status).toBe(201);
    expect(p.body.answer).toMatchObject({ state: "needs_human", approvedVersion: null });
    const a = await w.call("POST", `/v1/answers/${p.body.answer.id}/approve`, await w.personToken(ADA, "admin"), {});
    expect(a.status).toBe(422);
    expect(a.body.error).toBe("uncited");
    // With a citation that resolves, it is approved as a new version.
    const ok = await w.call("POST", `/v1/answers/${p.body.answer.id}/approve`, await w.personToken(ADA, "admin"), { citations: [POLICY] });
    expect(ok.status).toBe(200);
    expect(ok.body.answer).toMatchObject({ state: "approved", version: 2, approvedVersion: 2, citations: [POLICY] });
    expect(outbox(w, ANSWER_EVENT_TYPES.approved)).toHaveLength(1);
  });

  it("one workspace's admin can neither approve nor retire another's answer", async () => {
    const w = await world();
    const inB = await propose(w, [POLICY], await w.personToken(ADA, "admin", ORG_B));
    expect(inB.status).toBe(201);
    const id = inB.body.answer.id;
    const before = w.rows("SELECT * FROM answers WHERE org_id = ?", ORG_B);
    const adminA = await w.personToken(ADA, "admin", ORG_A);
    expect((await w.call("POST", `/v1/answers/${id}/approve`, adminA, {})).status).toBe(404);
    expect((await w.call("POST", `/v1/answers/${id}/approve`, adminA, { text: "Yes.", citations: [POLICY] })).status).toBe(404);
    expect((await w.call("POST", `/v1/answers/${id}/retire`, adminA, {})).status).toBe(404);
    expect(w.rows("SELECT * FROM answers WHERE org_id = ?", ORG_B)).toEqual(before);
    expect(w.rows("SELECT count(*) AS n FROM answer_versions WHERE org_id = ?", ORG_B)[0].n).toBe(1);
    expect(w.rows("SELECT count(*) AS n FROM answers WHERE org_id = ?", ORG_A)[0].n).toBe(0);
  });

  it("approval refuses an agent, another app and a member; a member may propose", async () => {
    const w = await world();
    const p = await propose(w, [POLICY], await w.personToken(BOB, "member"));
    expect(p.status).toBe(201);
    const path = `/v1/answers/${p.body.answer.id}/approve`;
    expect((await w.call("POST", path, await w.agentToken(), {})).body.error).toBe("person_required");
    expect((await w.call("POST", path, await w.appToken(), {})).body.error).toBe("person_required");
    expect((await w.call("POST", path, await w.personToken(BOB, "member"), {})).body.error).toBe("forbidden");
    expect((await w.call("GET", "/v1/answers?state=approved", await w.personToken(BOB, "member"))).body.answers).toEqual([]);
  });

  it("a retired answer is never offered to a review, and a matched draft from it goes back to a person", async () => {
    const w = await world();
    const t = await w.personToken(ADA, "admin");
    const p = await propose(w, [POLICY]);
    await w.call("POST", `/v1/answers/${p.body.answer.id}/approve`, t, {});
    const r = (await importReview(w)).res.body.review;
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, t, {});
    expect(d.body.drafted).toBe(1);
    expect((await w.call("POST", `/v1/answers/${p.body.answer.id}/retire`, t, {})).status).toBe(200);
    expect((await getReview(w, r.id)).items[0]).toMatchObject({ state: "needs_human", reason: "stale" });
    const again = (await importReview(w)).res.body.review;
    expect((await w.call("POST", `/v1/reviews/${again.id}/draft`, t, {})).body.drafted).toBe(0);
    expect((await w.call("POST", `/v1/answers/${p.body.answer.id}/approve`, t, { citations: [POLICY] })).status).toBe(409);
  });
});
