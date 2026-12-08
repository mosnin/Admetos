import { describe, expect, it } from "vitest";
import { LedgerEntry, OperatorSettlement, PaymentRequired, type EventEnvelope } from "@admetos/contracts";
import { drainOutbox } from "../src/outbox.js";
import { reconcileStale } from "../src/reconcile.js";
import { STALE_PENDING_MS } from "../src/topups.js";
import { OPERATOR, ORG_A, ORG_B, harness, intentPath, token } from "./harness.js";

type H = ReturnType<typeof harness>;

const operatorToken = () => token({ role: "owner", scope: "org:admin wallet:read", sub: OPERATOR });
const path = (nonce: string) => `/v1/operator/settlements/${encodeURIComponent(nonce)}/resolution`;
const resolve = async (h: H, nonce: string, body: Record<string, unknown>, tok?: string | null) =>
  h.call("POST", path(nonce), tok === undefined ? await operatorToken() : tok, { reason: "checked the chain", ...body });

/**
 * A settlement in `needs_operator` the way it gets there: interrupted with its
 * claims taken, then handed to a person by the reconciler because the HTTP
 * facilitator cannot be asked what became of it.
 */
async function waiting(h: H, opts: { orgId?: string; facilitatorTx?: string } = {}) {
  const orgId = opts.orgId ?? ORG_A;
  const r = await h.call("POST", "/v1/challenges", await token({ orgId, scope: "wallet:read" }), { credits: 100 });
  const c = PaymentRequired.parse(r.body.challenge);
  const intentId = c.accepts[0]!.extra.intentId as string;
  const nonce = `base-sepolia:0x${crypto.randomUUID().replace(/-/g, "")}`;
  const claim = `clm_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
  h.raw.prepare("UPDATE topup_intents SET state = 'settling', claim = ? WHERE id = ?").run(claim, intentId);
  h.raw
    .prepare(
      `INSERT INTO x402_payments (nonce, intent_id, org_id, state, claim, payer, facilitator, facilitator_tx, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, '0x2222222222222222222222222222222222222222', 'x402-http', ?, ?, ?)`,
    )
    .run(nonce, intentId, orgId, claim, opts.facilitatorTx ?? null, h.state.clock, h.state.clock);
  if (opts.facilitatorTx) {
    // A recorded transaction would be credited by the reconciler; hand it to a person directly instead.
    h.raw.prepare("UPDATE x402_payments SET state = 'needs_operator', reason = 'test' WHERE nonce = ?").run(nonce);
  } else {
    h.state.clock += STALE_PENDING_MS + 60_000;
    expect(await reconcileStale(h.d1, null, h.state.clock)).toMatchObject({ needs_operator: 1 });
  }
  return { c, intentId, nonce };
}

const payment = (h: H, nonce: string) => h.raw.prepare("SELECT * FROM x402_payments WHERE nonce = ?").get(nonce) as Record<string, any>;
const intent = (h: H, id: string) => h.raw.prepare("SELECT * FROM topup_intents WHERE id = ?").get(id) as Record<string, any>;
const topups = (h: H) => (h.raw.prepare("SELECT COUNT(*) AS n FROM ledger WHERE kind = 'topup'").get() as { n: number }).n;
const audits = (h: H, action: string) => h.raw.prepare("SELECT * FROM audit_log WHERE action = ? ORDER BY seq").all(action) as Record<string, any>[];

describe("operator resolution of settlements", () => {
  it("settled: credits the intent once, naming the verified transaction, audited with the operator and reason", async () => {
    const h = harness();
    const { nonce, intentId } = await waiting(h);
    const r = await resolve(h, nonce, { outcome: "settled", idempotencyKey: "res-1", txReference: "0xabc123" });
    expect(r.status).toBe(201);
    expect(OperatorSettlement.parse(r.body.settlement)).toMatchObject({ nonce, state: "settled", orgId: ORG_A });
    expect(LedgerEntry.parse(r.body.entry)).toMatchObject({ kind: "topup", amountMicros: 100_000, ref: intentId, description: "x402 base-sepolia (resolved by an operator)" });
    expect(payment(h, nonce)).toMatchObject({ state: "settled", tx_reference: "0xabc123", ledger_id: r.body.entry.id });
    expect(intent(h, intentId).state).toBe("settled");
    expect(h.invariants(ORG_A)).toMatchObject({ balance: 100_000, cachedBalance: 100_000 });
    const [audit] = audits(h, "x402.resolved_settled");
    expect(audit).toMatchObject({ actor: OPERATOR, org_id: ORG_A, target: nonce });
    expect(JSON.parse(audit!.detail)).toMatchObject({ txReference: "0xabc123", reason: "checked the chain", entryId: r.body.entry.id, micros: 100_000 });
    // It leaves the operator's list, and the credit is published like any top-up.
    expect((await h.call("GET", "/v1/operator/settlements", await operatorToken())).body.settlements).toEqual([]);
    const published: EventEnvelope[] = [];
    await drainOutbox(h.d1, { publish: async (_o, e) => void published.push(...e) }, h.state.clock);
    expect(published.map((e) => e.type)).toEqual(["com.admetos.billing.wallet.topped_up"]);
  });

  it("a second resolve is a no-op: the same key replays, another key or body is refused, and one credit stands", async () => {
    const h = harness();
    const { nonce } = await waiting(h);
    const body = { outcome: "settled", idempotencyKey: "res-2", txReference: "0xabc123" };
    const first = await resolve(h, nonce, body);
    expect(first.status).toBe(201);
    const again = await resolve(h, nonce, body);
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body.entry.id).toBe(first.body.entry.id);
    expect((await resolve(h, nonce, { ...body, txReference: "0xother" })).body.error).toBe("idempotency_conflict");
    const other = await resolve(h, nonce, { outcome: "failed", idempotencyKey: "res-3" });
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({ error: "not_needs_operator", state: "settled" });
    expect(topups(h)).toBe(1);
    expect(audits(h, "x402.resolved_settled")).toHaveLength(1);
    expect(audits(h, "x402.resolved_failed")).toHaveLength(0);
    expect(h.invariants(ORG_A).balance).toBe(100_000);
  });

  it("credits once when two resolutions race", async () => {
    const h = harness();
    const { nonce } = await waiting(h);
    const out = await Promise.all([
      resolve(h, nonce, { outcome: "settled", idempotencyKey: "race-a", txReference: "0xabc123" }),
      resolve(h, nonce, { outcome: "settled", idempotencyKey: "race-b", txReference: "0xabc123" }),
      resolve(h, nonce, { outcome: "failed", idempotencyKey: "race-c" }),
    ]);
    expect(out.filter((r) => r.status === 201)).toHaveLength(1);
    expect(out.filter((r) => r.status === 409).every((r) => r.body.error === "not_needs_operator")).toBe(true);
    expect((h.raw.prepare("SELECT COUNT(*) AS n FROM settlement_resolutions").get() as { n: number }).n).toBe(1);
    const won = out.find((r) => r.status === 201)!;
    expect(topups(h)).toBe(won.body.settlement.state === "settled" ? 1 : 0);
    expect(h.invariants(ORG_A).balance).toBe(won.body.settlement.state === "settled" ? 100_000 : 0);
  });

  it("failed: closes the payment and voids its intent, so neither can settle", async () => {
    const h = harness();
    const { nonce, intentId, c } = await waiting(h);
    const r = await resolve(h, nonce, { outcome: "failed", idempotencyKey: "res-4", reason: "authorization never executed" });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ settlement: { state: "failed", reason: "operator: authorization never executed" }, entry: null });
    expect(intent(h, intentId).state).toBe("void");
    expect((await h.call("GET", intentPath(c), null)).body.error).toBe("payment_invalid");
    expect((await resolve(h, nonce, { outcome: "settled", idempotencyKey: "res-5", txReference: "0xabc123" })).body.error).toBe("not_needs_operator");
    expect(topups(h)).toBe(0);
    expect(audits(h, "x402.resolved_failed")).toEqual([expect.objectContaining({ actor: OPERATOR, org_id: ORG_A, target: nonce })]);
  });

  it("refuses a settlement that is not waiting for an operator, and one that does not exist", async () => {
    const h = harness();
    const { nonce } = await waiting(h);
    // Still pending: the reconciler has not handed this one over.
    const c = PaymentRequired.parse((await h.call("POST", "/v1/challenges", await token({ scope: "wallet:read" }), { credits: 5 })).body.challenge);
    const pendingNonce = "base-sepolia:0xpending";
    h.raw.prepare("UPDATE topup_intents SET state = 'settling', claim = 'clm_p' WHERE id = ?").run(c.accepts[0]!.extra.intentId);
    h.raw
      .prepare("INSERT INTO x402_payments (nonce, intent_id, org_id, state, claim, facilitator, created_at, updated_at) VALUES (?, ?, ?, 'pending', 'clm_p', 'mock', ?, ?)")
      .run(pendingNonce, c.accepts[0]!.extra.intentId, ORG_A, h.state.clock, h.state.clock);
    const pending = await resolve(h, pendingNonce, { outcome: "settled", idempotencyKey: "res-6", txReference: "0xabc123" });
    expect(pending.status).toBe(409);
    expect(pending.body).toMatchObject({ error: "not_needs_operator", state: "pending" });
    expect((await resolve(h, "base-sepolia:0xnothing", { outcome: "failed", idempotencyKey: "res-7" })).status).toBe(404);
    expect(payment(h, pendingNonce).state).toBe("pending");
    expect(payment(h, nonce).state).toBe("needs_operator");
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM settlement_resolutions").get()).toEqual({ n: 0 });
  });

  it("refuses a transaction other than the one the facilitator reported, or one already credited", async () => {
    const h = harness();
    const a = await waiting(h, { facilitatorTx: "0xreported" });
    const mismatch = await resolve(h, a.nonce, { outcome: "settled", idempotencyKey: "res-8", txReference: "0xsomethingelse" });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body).toMatchObject({ error: "tx_mismatch", facilitatorTx: "0xreported" });
    expect((await resolve(h, a.nonce, { outcome: "settled", idempotencyKey: "res-8b", txReference: "0xreported" })).status).toBe(201);

    // The same transaction cannot credit a second payment.
    const b = await waiting(h, { orgId: ORG_B });
    const reused = await resolve(h, b.nonce, { outcome: "settled", idempotencyKey: "res-9", txReference: "0xreported" });
    expect(reused.status).toBe(409);
    expect(reused.body.error).toBe("payment_replayed");
    expect(payment(h, b.nonce).state).toBe("needs_operator");
    expect(h.invariants(ORG_B).balance).toBe(0);
    expect(topups(h)).toBe(1);
  });

  it("will not credit an intent that no longer matches the payment, but can close it", async () => {
    const h = harness();
    const { nonce, intentId } = await waiting(h);
    h.raw.prepare("UPDATE topup_intents SET state = 'open', claim = NULL WHERE id = ?").run(intentId);
    expect((await resolve(h, nonce, { outcome: "settled", idempotencyKey: "res-10", txReference: "0xabc123" })).body.error).toBe("intent_mismatch");
    expect((await resolve(h, nonce, { outcome: "failed", idempotencyKey: "res-11" })).status).toBe(201);
    expect(intent(h, intentId).state).toBe("void");
    expect(topups(h)).toBe(0);
  });

  it("is refused to everyone but a listed operator, and to a malformed request, changing nothing", async () => {
    const h = harness();
    const { nonce } = await waiting(h);
    const body = { outcome: "settled", idempotencyKey: "res-12", txReference: "0xabc123" };
    expect((await resolve(h, nonce, body, null)).status).toBe(401);
    expect((await resolve(h, nonce, body, "not-a-token")).status).toBe(401);
    for (const t of [
      await token({ scope: "wallet:read wallet:charge org:admin" }),
      await token({ role: "owner", scope: "org:admin wallet:read" }),
      await token({ role: "admin", scope: "wallet:read", sub: OPERATOR }),
      await token({ role: "member", scope: "org:admin", sub: OPERATOR }),
      await token({ role: "app", scope: "org:admin", sub: OPERATOR }),
    ]) {
      expect((await resolve(h, nonce, body, t)).status).toBe(403);
    }
    expect((await resolve(h, nonce, { outcome: "settled", idempotencyKey: "res-12" })).status).toBe(400); // no transaction
    expect((await resolve(h, nonce, { ...body, reason: "" })).status).toBe(400);
    expect((await resolve(h, nonce, { outcome: "refunded", idempotencyKey: "res-12" })).status).toBe(400);
    expect(payment(h, nonce).state).toBe("needs_operator");
    expect(audits(h, "x402.resolved_settled")).toHaveLength(0);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM settlement_resolutions").get()).toEqual({ n: 0 });
  });
});
