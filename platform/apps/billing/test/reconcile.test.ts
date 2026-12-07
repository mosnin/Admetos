import { describe, expect, it } from "vitest";
import { OperatorSettlement, PaymentRequired, type EventEnvelope } from "@admetos/contracts";
import { drainOutbox } from "../src/outbox.js";
import { MAX_RECONCILE_ATTEMPTS, reconcileStale } from "../src/reconcile.js";
import { STALE_PENDING_MS } from "../src/topups.js";
import { httpFacilitator, mockFacilitator, type Facilitator, type SettlementStatus } from "../src/x402.js";
import { OPERATOR, ORG_A, ORG_B, X402, harness, intentPath, token, xPayment } from "./harness.js";

type H = ReturnType<typeof harness>;

async function challenge(h: H, credits = 100, orgId = ORG_A) {
  const r = await h.call("POST", "/v1/challenges", await token({ orgId, scope: "wallet:read" }), { credits });
  expect(r.status).toBe(200);
  return PaymentRequired.parse(r.body.challenge);
}

/**
 * A settlement interrupted after its claims were taken: the intent `settling`
 * and the payment `pending` under one claim, as a request that died (or whose
 * credit failed) leaves them. Optionally with the facilitator's recorded answer.
 */
async function stuck(h: H, opts: { facilitator?: string; facilitatorTx?: string; orgId?: string; nonce?: string } = {}) {
  const c = await challenge(h, 100, opts.orgId);
  const intentId = c.accepts[0]!.extra.intentId;
  const nonce = opts.nonce ?? `base-sepolia:0x${crypto.randomUUID().replace(/-/g, "")}`;
  const claim = `clm_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
  h.raw.prepare("UPDATE topup_intents SET state = 'settling', claim = ? WHERE id = ?").run(claim, intentId);
  h.raw
    .prepare(
      `INSERT INTO x402_payments (nonce, intent_id, org_id, state, claim, payer, facilitator, facilitator_tx, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, '0x2222222222222222222222222222222222222222', ?, ?, ?, ?)`,
    )
    .run(nonce, intentId, opts.orgId ?? ORG_A, claim, opts.facilitator ?? "mock", opts.facilitatorTx ?? null, h.state.clock, h.state.clock);
  return { c, intentId, nonce };
}

const payment = (h: H, nonce: string) => h.raw.prepare("SELECT * FROM x402_payments WHERE nonce = ?").get(nonce) as Record<string, any>;
const intent = (h: H, id: string) => h.raw.prepare("SELECT * FROM topup_intents WHERE id = ?").get(id) as Record<string, any>;
const topups = (h: H) => (h.raw.prepare("SELECT COUNT(*) AS n FROM ledger WHERE kind = 'topup'").get() as { n: number }).n;
const audits = (h: H, action: string) => h.raw.prepare("SELECT * FROM audit_log WHERE action = ? ORDER BY seq").all(action) as Record<string, any>[];

/** A facilitator that answers status lookups as told and never settles anything new. */
function asking(answer: () => Promise<SettlementStatus>, name = "mock"): Facilitator & { asked: string[] } {
  const asked: string[] = [];
  return {
    name,
    asked,
    settle: async () => ({ ok: false, reason: "not in this test" }),
    status: async (q) => (asked.push(q.nonce), answer()),
  };
}

const later = (h: H) => (h.state.clock += STALE_PENDING_MS + 60_000);

describe("x402 reconciliation", () => {
  it("credits a settlement whose credit failed after the facilitator settled it, exactly once", async () => {
    const h = harness();
    // The credit batch fails once, after the facilitator has settled.
    const batch = h.d1.batch.bind(h.d1);
    let fail = true;
    (h.d1 as { batch: unknown }).batch = async (stmts: D1PreparedStatement[]) => {
      if (fail && stmts.length > 3) {
        fail = false;
        throw new Error("D1_ERROR: storage unavailable");
      }
      return batch(stmts);
    };
    const c = await challenge(h);
    const pay = xPayment(c);
    const first = await h.call("POST", intentPath(c), null, undefined, { "x-payment": pay });
    expect(first.status).toBe(503);
    expect(h.invariants(ORG_A).balance).toBe(0);
    const nonce = (h.raw.prepare("SELECT nonce FROM x402_payments").get() as { nonce: string }).nonce;
    expect(payment(h, nonce)).toMatchObject({ state: "pending", facilitator_tx: expect.stringMatching(/^mock:/), tx_reference: null });
    // The payer cannot settle it again meanwhile.
    expect((await h.call("POST", intentPath(c), null, undefined, { "x-payment": pay })).status).toBe(409);

    // Not stale yet: left alone.
    expect(await reconcileStale(h.d1, mockFacilitator(), h.state.clock)).toMatchObject({ credited: 0, skipped: 0 });
    later(h);
    expect(await reconcileStale(h.d1, mockFacilitator(), h.state.clock)).toMatchObject({ credited: 1 });
    expect(h.invariants(ORG_A)).toMatchObject({ balance: 100_000, cachedBalance: 100_000 });
    expect(payment(h, nonce)).toMatchObject({ state: "settled", tx_reference: payment(h, nonce).facilitator_tx });
    expect(intent(h, c.accepts[0]!.extra.intentId).state).toBe("settled");

    // A second run, and the payer's replay, change nothing and answer the same credit.
    expect(await reconcileStale(h.d1, mockFacilitator(), h.state.clock)).toMatchObject({ credited: 0, skipped: 0 });
    const replay = await h.call("POST", intentPath(c), null, undefined, { "x-payment": pay });
    expect(replay.status).toBe(200);
    expect(replay.body.entryId).toBe(payment(h, nonce).ledger_id);
    expect(topups(h)).toBe(1);
    expect(audits(h, "x402.reconciled")).toEqual([expect.objectContaining({ actor: "system:reconciler", org_id: ORG_A, target: nonce })]);

    const published: EventEnvelope[] = [];
    await drainOutbox(h.d1, { publish: async (_o, e) => void published.push(...e) }, h.state.clock);
    expect(published.map((e) => e.type)).toEqual(["com.admetos.billing.wallet.topped_up"]);
  });

  it("credits a settlement the facilitator, asked now, says it settled", async () => {
    const h = harness();
    const { nonce } = await stuck(h);
    const f = asking(async () => ({ state: "settled", txReference: "0xfeed", payer: null }));
    later(h);
    expect(await reconcileStale(h.d1, f, h.state.clock)).toMatchObject({ credited: 1 });
    expect(f.asked).toEqual([nonce]);
    expect(payment(h, nonce)).toMatchObject({ state: "settled", tx_reference: "0xfeed" });
    expect(h.invariants(ORG_A).balance).toBe(100_000);
  });

  it("credits once when two runs race over the same settlement", async () => {
    const h = harness();
    await stuck(h, { facilitatorTx: "0xbeef" });
    later(h);
    const runs = await Promise.all([reconcileStale(h.d1, null, h.state.clock), reconcileStale(h.d1, null, h.state.clock)]);
    expect(runs.reduce((n, r) => n + r.credited, 0)).toBe(1);
    expect(runs.reduce((n, r) => n + r.skipped, 0)).toBe(1); // both read it; the loser's guarded batch changed nothing
    expect(topups(h)).toBe(1);
    expect(audits(h, "x402.reconciled")).toHaveLength(1);
    expect(h.invariants(ORG_A).balance).toBe(100_000);
  });

  for (const answer of [{ state: "failed", reason: "authorization expired" }, { state: "unknown" }] as const) {
    it(`closes a settlement the facilitator reports ${answer.state}, freeing nothing`, async () => {
      const h = harness();
      const { c, intentId, nonce } = await stuck(h, { nonce: "base-sepolia:0xabc" });
      later(h);
      expect(await reconcileStale(h.d1, asking(async () => answer), h.state.clock)).toMatchObject({ failed: 1 });
      expect(payment(h, nonce)).toMatchObject({ state: "failed", tx_reference: null, ledger_id: null });
      expect(intent(h, intentId).state).toBe("void");
      expect(h.invariants(ORG_A).balance).toBe(0);
      expect(audits(h, "x402.reconcile_failed")).toHaveLength(1);
      // The same authorization cannot settle this intent or any other, and the intent takes no new payment.
      expect((await h.call("POST", intentPath(c), null, undefined, { "x-payment": xPayment(c, { nonce: "0xabc" }) })).status).toBe(409);
      expect((await h.call("POST", intentPath(c), null, undefined, { "x-payment": xPayment(c) })).status).toBe(409);
      expect((await h.call("GET", intentPath(c), null)).status).toBe(409);
      const other = await challenge(h);
      expect((await h.call("POST", intentPath(other), null, undefined, { "x-payment": xPayment(other, { nonce: "0xabc" }) })).body.error).toBe("payment_replayed");
      expect(h.invariants(ORG_A).balance).toBe(0);
    });
  }

  it("hands a settlement to an operator when the facilitator cannot be asked, and keeps the nonce taken", async () => {
    const h = harness();
    const http = httpFacilitator("https://facilitator.example", async () => {
      throw new Error("no call expected");
    });
    expect(http.status).toBeUndefined(); // the x402 facilitator protocol has no status call
    const { c, nonce } = await stuck(h, { facilitator: http.name });
    later(h);
    expect(await reconcileStale(h.d1, http, h.state.clock)).toMatchObject({ needs_operator: 1 });
    expect(payment(h, nonce)).toMatchObject({ state: "needs_operator", reason: expect.stringMatching(/cannot be asked/) });
    expect(h.invariants(ORG_A).balance).toBe(0);
    expect(audits(h, "x402.needs_operator")).toHaveLength(1);
    expect((await h.call("POST", intentPath(c), null, undefined, { "x-payment": xPayment(c) })).status).toBe(409);
    // Decided once: the next run does not touch it.
    expect(await reconcileStale(h.d1, http, h.state.clock + STALE_PENDING_MS * 10)).toMatchObject({ needs_operator: 0, skipped: 0 });
  });

  it("never asks a facilitator about a payment another facilitator took", async () => {
    const h = harness();
    const { nonce } = await stuck(h, { facilitator: "https://old-facilitator.example" });
    const f = asking(async () => ({ state: "settled", txReference: "0x1", payer: null }));
    later(h);
    expect(await reconcileStale(h.d1, f, h.state.clock)).toMatchObject({ needs_operator: 1 });
    expect(f.asked).toEqual([]);
    expect(payment(h, nonce).reason).toMatch(/another facilitator/);
  });

  it("hands it to an operator when the reported transaction was already credited for another payment", async () => {
    const h = harness();
    const c = await challenge(h);
    await h.call("POST", intentPath(c), null, undefined, { "x-payment": xPayment(c, { nonce: "0x01" }) });
    const { nonce } = await stuck(h, { facilitatorTx: "mock:0x01" });
    later(h);
    expect(await reconcileStale(h.d1, null, h.state.clock)).toMatchObject({ needs_operator: 1 });
    expect(payment(h, nonce).reason).toMatch(/already credited/);
    expect(topups(h)).toBe(1);
  });

  it("waits for an unreachable facilitator, with a deadline, then asks an operator", async () => {
    const h = harness();
    const { nonce } = await stuck(h);
    const hangs = asking(() => new Promise<never>(() => {}));
    for (let attempt = 1; attempt < MAX_RECONCILE_ATTEMPTS; attempt++) {
      later(h);
      expect(await reconcileStale(h.d1, hangs, h.state.clock, { lookupTimeoutMs: 10 })).toMatchObject({ deferred: 1 });
      expect(payment(h, nonce)).toMatchObject({ state: "pending", reconcile_attempts: attempt, updated_at: h.state.clock });
      // Deferred rows wait a full threshold before they are asked again.
      expect(await reconcileStale(h.d1, hangs, h.state.clock + 1000, { lookupTimeoutMs: 10 })).toMatchObject({ deferred: 0 });
    }
    later(h);
    expect(await reconcileStale(h.d1, hangs, h.state.clock, { lookupTimeoutMs: 10 })).toMatchObject({ needs_operator: 1 });
    expect(payment(h, nonce).reason).toMatch(/could not be reached/);
    expect(h.invariants(ORG_A).balance).toBe(0);
  });

  it("looks at a bounded batch, oldest first", async () => {
    const h = harness();
    const a = await stuck(h, { facilitatorTx: "0xa" });
    h.state.clock += 1;
    const b = await stuck(h, { facilitatorTx: "0xb" });
    h.state.clock += 1;
    const c = await stuck(h, { facilitatorTx: "0xc" });
    later(h);
    expect(await reconcileStale(h.d1, null, h.state.clock, { limit: 2 })).toMatchObject({ credited: 2 });
    expect([a, b, c].map((s) => payment(h, s.nonce).state)).toEqual(["settled", "settled", "pending"]);
    expect(await reconcileStale(h.d1, null, h.state.clock, { limit: 2 })).toMatchObject({ credited: 1 });
  });
});

describe("operator view of settlements", () => {
  const operatorToken = () => token({ role: "owner", scope: "org:admin wallet:read", sub: OPERATOR });

  it("lists settlements that need a person, across workspaces, to operators only", async () => {
    const h = harness();
    const a = await stuck(h, { facilitator: "https://f.example" });
    h.state.clock += 1;
    const b = await stuck(h, { facilitator: "https://f.example", orgId: ORG_B });
    await stuck(h, { facilitatorTx: "0xok" });
    later(h);
    await reconcileStale(h.d1, null, h.state.clock);

    const r = await h.call("GET", "/v1/operator/settlements", await operatorToken());
    expect(r.status).toBe(200);
    const list = r.body.settlements.map((s: unknown) => OperatorSettlement.parse(s));
    expect(list.map((s: OperatorSettlement) => [s.nonce, s.orgId, s.state])).toEqual([
      [a.nonce, ORG_A, "needs_operator"],
      [b.nonce, ORG_B, "needs_operator"],
    ]);
    expect(list[0]).toMatchObject({ micros: 100_000, facilitator: "https://f.example", reason: expect.stringMatching(/cannot be asked/) });

    const page = await h.call("GET", "/v1/operator/settlements?limit=1", await operatorToken());
    expect(page.body.settlements).toHaveLength(1);
    const next = await h.call("GET", `/v1/operator/settlements?limit=1&after=${encodeURIComponent(page.body.next)}`, await operatorToken());
    expect(next.body.settlements[0].nonce).toBe(b.nonce);
    expect((await h.call("GET", "/v1/operator/settlements?state=pending", await operatorToken())).body.settlements).toEqual([]);
  });

  it("refuses everyone but a listed operator's own owner or admin token", async () => {
    const h = harness();
    const path = "/v1/operator/settlements";
    expect((await h.call("GET", path, null)).status).toBe(401);
    expect((await h.call("GET", path, await token({ agent: true }))).status).toBe(401);
    for (const t of [
      await token({ scope: "org:admin wallet:read wallet:charge" }), // a product's machine token
      await token({ role: "owner", scope: "org:admin wallet:read" }), // an owner who is not an operator
      await token({ role: "member", scope: "org:admin wallet:read", sub: OPERATOR }), // an operator as a member
      await token({ role: "owner", scope: "wallet:read", sub: OPERATOR }), // without org:admin
      await token({ role: "app", scope: "org:admin wallet:read", sub: OPERATOR }), // a machine token claiming the id
    ]) {
      expect((await h.call("GET", path, t)).status).toBe(403);
    }
    expect((await harness({ operators: [] }).call("GET", path, await operatorToken())).status).toBe(403);
  });
});

describe("x402 facilitators", () => {
  it("the mock answers a status lookup with the reference it would have settled with", async () => {
    const s = await mockFacilitator().status!({ nonce: "base-sepolia:0xabc", network: "base-sepolia", payer: null, intentId: "tpi_x" }, new AbortController().signal);
    expect(s).toEqual({ state: "settled", txReference: "mock:0xabc", payer: null });
    expect(X402.allowMock).toBe(true);
  });
});
