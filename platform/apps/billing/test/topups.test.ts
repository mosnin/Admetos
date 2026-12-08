import { describe, expect, it } from "vitest";
import { EventEnvelope, PaymentRequired, X_PAYMENT_RESPONSE_HEADER } from "@admetos/contracts";
import { stripeProvider } from "../src/card.js";
import { drainOutbox, envelopeFor, type BusPublisher } from "../src/outbox.js";
import { configIssue, httpFacilitator, mockFacilitator, type Facilitator } from "../src/x402.js";
import { x402ConfigFrom } from "../src/index.js";
import { AGENT, ORG_A, ORG_B, PAY_TO, X402, harness, intentPath, token, xPayment } from "./harness.js";

async function challenge(h: ReturnType<typeof harness>, credits = 500, orgId = ORG_A) {
  const r = await h.call("POST", "/v1/challenges", await token({ orgId, scope: "wallet:read" }), { credits });
  expect(r.status).toBe(200);
  return PaymentRequired.parse(r.body.challenge);
}

describe("x402 configuration fails closed", () => {
  it("has no facilitator without a URL or an explicit mock opt-in", () => {
    expect(configIssue(null)).toMatch(/not configured/);
    expect(configIssue({ ...X402, allowMock: false })).toMatch(/facilitator/);
    expect(configIssue({ ...X402, payTo: "0x0000000000000000000000000000000000000000" })).toMatch(/receiving/);
    expect(configIssue({ ...X402, payTo: "" })).toMatch(/receiving/);
    expect(configIssue({ ...X402, assetDecimals: 2 })).toMatch(/decimals/);
    expect(configIssue({ ...X402, facilitatorUrl: "http://facilitator.example" })).toMatch(/https/);
    expect(configIssue(X402)).toBeNull();
  });

  it("never lets the mock stand beside a real facilitator, and reads nothing it was not given", () => {
    const base = { DB: {} as D1Database, ISSUER: "https://accounts.admetos.org", PUBLIC_URL: "https://billing.admetos.org" };
    expect(x402ConfigFrom(base)).toBeNull();
    expect(x402ConfigFrom({ ...base, X402_ALLOW_MOCK: "1", X402_FACILITATOR_URL: "https://f.example", X402_PAY_TO: PAY_TO })!.allowMock).toBe(false);
    expect(x402ConfigFrom({ ...base, X402_ALLOW_MOCK: "true", X402_PAY_TO: PAY_TO })!.allowMock).toBe(false);
  });

  it("answers 503 to challenges and payments while unconfigured", async () => {
    const h = harness({ x402: { ...X402, allowMock: false }, facilitator: null });
    expect((await h.call("POST", "/v1/challenges", await token({}), { credits: 10 })).status).toBe(503);
    expect((await h.call("POST", "/v1/x402/tpi_000000000000000000000000", null)).status).toBe(503);
  });
});

describe("x402 top-ups", () => {
  it("challenges, settles and credits the workspace named by the intent", async () => {
    const h = harness();
    const c = await challenge(h, 500);
    const req = c.accepts[0]!;
    expect(req).toMatchObject({ scheme: "exact", network: "base-sepolia", maxAmountRequired: "500000", payTo: PAY_TO, extra: { credits: 500, orgId: ORG_A, decimals: 6 } });

    const unpaid = await h.call("GET", intentPath(c), null);
    expect(unpaid.status).toBe(402);
    expect(PaymentRequired.parse(unpaid.body).accepts[0]!.resource).toBe(req.resource);

    const paid = await h.call("POST", intentPath(c), null, undefined, { "x-payment": xPayment(c) });
    expect(paid.status).toBe(200);
    expect(paid.body).toMatchObject({ settled: true, creditedMicros: 500_000 });
    expect(paid.body.wallet).toBeUndefined(); // the payer is not told the balance
    const receipt = JSON.parse(atob(paid.headers.get(X_PAYMENT_RESPONSE_HEADER)!));
    expect(receipt).toMatchObject({ success: true, network: "base-sepolia", transaction: expect.stringMatching(/^mock:/) });
    expect((await h.call("GET", "/v1/wallet", await token({}))).body.wallet.availableCredits).toBe(500);
    expect((await h.call("GET", "/v1/wallet", await token({ orgId: ORG_B }))).body.wallet.balanceMicros).toBe(0);
  });

  it("refuses a payment whose amount, receiver, network or expiry is wrong, before any facilitator", async () => {
    const calls: string[] = [];
    const spy: Facilitator = { name: "spy", settle: async (p, r) => (calls.push("settle"), mockFacilitator().settle(p, r)) };
    const h = harness({ facilitator: spy });
    const c = await challenge(h, 100);
    for (const bad of [{ value: "99999" }, { value: "100001" }, { to: "0x3333333333333333333333333333333333333333" }, { network: "base" }, { validBefore: "1" }]) {
      const r = await h.call("POST", intentPath(c), null, undefined, { "x-payment": xPayment(c, bad) });
      expect(r.status).toBe(402);
      expect(r.body.reason).toBe("payment_invalid");
    }
    expect((await h.call("POST", intentPath(c), null, undefined, { "x-payment": "not base64 json" })).status).toBe(402);
    expect(calls).toHaveLength(0);
    expect(h.invariants(ORG_A).balance).toBe(0);
  });

  it("credits a payment once: replays answer the first result, other intents are refused", async () => {
    const h = harness();
    const c1 = await challenge(h, 100);
    const pay = xPayment(c1, { nonce: "0xabc" });
    const first = await h.call("POST", intentPath(c1), null, undefined, { "x-payment": pay });
    const again = await h.call("POST", intentPath(c1), null, undefined, { "x-payment": pay });
    expect(again.status).toBe(200);
    expect(again.body.entryId).toBe(first.body.entryId);

    // The same signed nonce against another intent (even another workspace) is a replay.
    const c2 = await challenge(h, 100, ORG_B);
    const stolen = await h.call("POST", intentPath(c2), null, undefined, { "x-payment": xPayment(c2, { nonce: "0xABC" }) });
    expect(stolen.status).toBe(409);
    expect(stolen.body.error).toBe("payment_replayed");
    // A settled intent takes no second payment.
    expect((await h.call("POST", intentPath(c1), null, undefined, { "x-payment": xPayment(c1) })).status).toBe(409);
    expect(h.invariants(ORG_A).balance).toBe(100_000);
    expect(h.invariants(ORG_B).balance).toBe(0);
  });

  it("credits once when the same payment races itself", async () => {
    const h = harness();
    const c = await challenge(h, 100);
    const pay = xPayment(c);
    const rs = await Promise.all(Array.from({ length: 8 }, () => h.call("POST", intentPath(c), null, undefined, { "x-payment": pay })));
    expect(rs.some((r) => r.status === 200)).toBe(true);
    expect(rs.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(h.invariants(ORG_A).balance).toBe(100_000);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM ledger WHERE kind = 'topup'").get()).toEqual({ n: 1 });
  });

  it("frees the nonce when the facilitator refuses, so a retry of the same payment can settle", async () => {
    let up = false;
    const flaky: Facilitator = { name: "flaky", settle: async (p, r) => (up ? mockFacilitator().settle(p, r) : { ok: false, reason: "facilitator down" }) };
    const h = harness({ facilitator: flaky });
    const c = await challenge(h, 100);
    const pay = xPayment(c);
    const failed = await h.call("POST", intentPath(c), null, undefined, { "x-payment": pay });
    expect(failed.status).toBe(402);
    expect(failed.body.error).toMatch(/facilitator down/);
    expect(h.invariants(ORG_A).balance).toBe(0);
    up = true;
    expect((await h.call("POST", intentPath(c), null, undefined, { "x-payment": pay })).status).toBe(200);
    expect(h.invariants(ORG_A).balance).toBe(100_000);
  });

  it("refuses an expired intent", async () => {
    const h = harness();
    const c = await challenge(h, 100);
    h.state.clock += 16 * 60 * 1000;
    const r = await h.call("POST", intentPath(c), null, undefined, { "x-payment": xPayment(c, { validBefore: String(Math.floor(h.state.clock / 1000) + 60) }) });
    expect(r.status).toBe(409);
    expect(h.invariants(ORG_A).balance).toBe(0);
  });

  it("verifies then settles through a real facilitator over HTTP, with a deadline", async () => {
    const seen: string[] = [];
    const fake: typeof fetch = async (input, init) => {
      const url = String(input);
      seen.push(url);
      expect(init?.signal).toBeDefined();
      const body = JSON.parse(String(init?.body));
      expect(body.paymentRequirements.maxAmountRequired).toBe("100000");
      if (url.endsWith("/verify")) return Response.json({ isValid: true, payer: "0x2222" });
      return Response.json({ success: true, transaction: "0xfeed" });
    };
    const h = harness({ x402: { ...X402, allowMock: false, facilitatorUrl: "https://facilitator.example" }, facilitator: httpFacilitator("https://facilitator.example", fake) });
    const c = await challenge(h, 100);
    const r = await h.call("POST", intentPath(c), null, undefined, { "x-payment": xPayment(c) });
    expect(r.status).toBe(200);
    expect(seen).toEqual(["https://facilitator.example/verify", "https://facilitator.example/settle"]);
    expect(JSON.parse(atob(r.headers.get(X_PAYMENT_RESPONSE_HEADER)!)).transaction).toBe("0xfeed");
  });

  it("grants nothing when the real facilitator says invalid or is unreachable", async () => {
    for (const fake of [
      (async () => Response.json({ isValid: false, invalidReason: "insufficient_funds" })) as typeof fetch,
      (async () => new Response("nope", { status: 500 })) as typeof fetch,
      (async () => {
        throw new Error("network");
      }) as typeof fetch,
      (async (input: RequestInfo | URL) => (String(input).endsWith("/verify") ? Response.json({ isValid: true }) : Response.json({ success: true }))) as typeof fetch,
    ]) {
      const h = harness({ x402: { ...X402, allowMock: false, facilitatorUrl: "https://f.example" }, facilitator: httpFacilitator("https://f.example", fake) });
      const c = await challenge(h, 100);
      expect((await h.call("POST", intentPath(c), null, undefined, { "x-payment": xPayment(c) })).status).toBe(402);
      expect(h.invariants(ORG_A).balance).toBe(0);
    }
  });
});

describe("card top-ups", () => {
  const SECRET = "whsec_test_not_a_real_secret";
  const enc = new TextEncoder();
  async function sign(body: string, t: number) {
    const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    return `t=${t},v1=${sig}`;
  }

  function setup() {
    const stripeCalls: { url: string; body: string; headers: Headers }[] = [];
    const clock = { now: Date.UTC(2026, 11, 7, 12) };
    const card = stripeProvider({
      secretKey: "sk_test_placeholder",
      webhookSecret: SECRET,
      now: () => clock.now,
      fetch: async (input, init) => {
        stripeCalls.push({ url: String(input), body: String(init?.body), headers: new Headers(init?.headers) });
        return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
      },
    });
    const h = harness({ card });
    return { h, stripeCalls, clock };
  }

  const completed = (intentId: string, amount: number, ref = "pi_1") =>
    JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_test_1", client_reference_id: intentId, payment_intent: ref, payment_status: "paid", amount_total: amount, currency: "usd" } } });

  it("is off without a processor, and only for owners and admins", async () => {
    const off = harness();
    const admin = await token({ role: "admin", scope: "org:admin" });
    expect((await off.call("POST", "/v1/topups/card", admin, { credits: 5000, successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" })).status).toBe(503);
    const { h } = setup();
    expect((await h.call("POST", "/v1/topups/card", await token({ role: "member", scope: "org:admin" }), { credits: 5000, successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" })).status).toBe(403);
    expect((await h.call("POST", "/v1/topups/card", await token({}), { credits: 5000, successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" })).status).toBe(403);
  });

  it("opens a checkout for whole cents and credits the wallet once the signed webhook arrives", async () => {
    const { h, stripeCalls, clock } = setup();
    const admin = await token({ role: "owner", scope: "org:admin wallet:read" });
    expect((await h.call("POST", "/v1/topups/card", admin, { credits: 5005, successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" })).status).toBe(400);
    const r = await h.call("POST", "/v1/topups/card", admin, { credits: 5000, successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" });
    expect(r.status).toBe(201);
    expect(r.body.checkoutUrl).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    const form = new URLSearchParams(stripeCalls[0]!.body);
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("500");
    expect(form.get("client_reference_id")).toBe(r.body.intentId);
    expect(stripeCalls[0]!.headers.get("idempotency-key")).toBe(`admetos-topup-${r.body.intentId}`);

    const body = completed(r.body.intentId, 500);
    const t = Math.floor(clock.now / 1000);
    expect((await h.call("POST", "/v1/webhooks/card", null, body, { "stripe-signature": "t=1,v1=00" })).status).toBe(401);
    expect((await h.call("POST", "/v1/webhooks/card", null, body, { "stripe-signature": await sign(body, t - 3600) })).status).toBe(401);
    const ok = await h.call("POST", "/v1/webhooks/card", null, body, { "stripe-signature": await sign(body, t) });
    expect(ok.body).toEqual({ received: true, credited: true });
    // Redelivery credits nothing more.
    await h.call("POST", "/v1/webhooks/card", null, body, { "stripe-signature": await sign(body, t) });
    expect((await h.call("GET", "/v1/wallet", admin)).body.wallet.balanceMicros).toBe(5_000_000);
  });

  it("credits nothing when the paid amount does not match the intent", async () => {
    const { h, clock } = setup();
    const admin = await token({ role: "admin", scope: "org:admin" });
    const r = await h.call("POST", "/v1/topups/card", admin, { credits: 5000, successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" });
    const body = completed(r.body.intentId, 1);
    const res = await h.call("POST", "/v1/webhooks/card", null, body, { "stripe-signature": await sign(body, Math.floor(clock.now / 1000)) });
    expect(res.body).toEqual({ received: true, credited: false });
    expect(h.invariants(ORG_A).balance).toBe(0);
  });
});

describe("bus events", () => {
  it("builds one valid envelope per ledger line, publishes per workspace, and keeps what failed", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    await h.fund(ORG_B, 100);
    const t = await token({});
    await h.call("POST", "/v1/usage", t, { idempotencyKey: "u", credits: 3, meter: "web_search", agentId: AGENT });
    const hold = (await h.call("POST", "/v1/holds", t, { idempotencyKey: "h", credits: 10 })).body.hold;
    await h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: "c", credits: 4, final: true });

    const published: { orgId: string; events: EventEnvelope[] }[] = [];
    let downFor: string | null = ORG_B;
    const bus: BusPublisher = {
      async publish(orgId, events) {
        if (orgId === downFor) throw new Error("bus down");
        published.push({ orgId, events });
      },
    };
    expect(await drainOutbox(h.d1, bus, h.state.clock)).toBe(5);
    const types = published.flatMap((p) => p.events.map((e) => e.type));
    expect(types).toEqual([
      "com.admetos.billing.wallet.imported",
      "com.admetos.billing.usage.recorded",
      "com.admetos.billing.hold.placed",
      "com.admetos.billing.hold.captured",
      "com.admetos.billing.hold.released",
    ]);
    for (const p of published) for (const e of p.events) {
      expect(EventEnvelope.parse(e)).toBeTruthy();
      expect(e).toMatchObject({ source: "adm://billing", actortype: "system", actorid: "billing", orgid: p.orgId });
    }
    const spend = published[0]!.events.find((e) => e.type === "com.admetos.billing.usage.recorded")!;
    expect(spend.data).toMatchObject({ amountMicros: -3_000, agentId: AGENT, links: [{ urn: `urn:admetos:govern:agent:${AGENT}`, rel: "about" }] });
    // Nothing is sent twice; the org whose publish failed goes on the next run.
    downFor = null;
    expect(await drainOutbox(h.d1, bus, h.state.clock)).toBe(1);
    expect(await drainOutbox(h.d1, bus, h.state.clock)).toBe(0);
  });

  it("makes the event id the ledger id, so a republish is a duplicate the bus ignores", () => {
    const e = envelopeFor({ ledger_id: "led_0123456789abcdefghijklmn", org_id: ORG_A, kind: "topup", amount_micros: 5, held_delta_micros: 0, balance_after: 5, held_after: 0, app: null, agent_id: null, hold_id: null, meter: null, created_at: 0 });
    expect(e.id).toBe("led_0123456789abcdefghijklmn");
    expect(e.data).not.toHaveProperty("links");
  });
});

describe("intent housekeeping", () => {
  it("prunes unpaid intents a day past expiry and keeps paid ones", async () => {
    const { pruneIntents } = await import("../src/topups.js");
    const h = harness();
    const paid = await challenge(h, 100);
    await h.call("POST", intentPath(paid), null, undefined, { "x-payment": xPayment(paid) });
    await challenge(h, 100);
    expect(await pruneIntents(h.d1, h.state.clock)).toBe(0);
    expect(await pruneIntents(h.d1, h.state.clock + 2 * 24 * 3600 * 1000)).toBe(1);
    expect(h.raw.prepare("SELECT state FROM topup_intents").all()).toEqual([{ state: "settled" }]);
  });
});
