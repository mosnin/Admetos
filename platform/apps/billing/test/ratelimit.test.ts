import { describe, expect, it } from "vitest";
import { PaymentRequired } from "@admetos/contracts";
import type { RateLimiter } from "@admetos/sdk/ratelimit";
import { DEFAULT_BILLING_LIMITS, billingLimits, type BillingLimits } from "../src/limits.js";
import type { CardProvider } from "../src/card.js";
import { AGENT, OPERATOR, ORG_A, ORG_B, harness, intentPath, token, xPayment } from "./harness.js";

type H = ReturnType<typeof harness>;

/** Small caps so each limit is reached in a few requests. */
const SMALL: BillingLimits = {
  windowSeconds: 60,
  defaults: { meter: { principal: 3, org: 5 }, read: { principal: 2, org: 3 }, manage: { principal: 2, org: 3 } },
  orgs: {},
  operator: 2,
  unauthenticated: 3,
  payment: 2,
  webhook: 2,
};

const usage = async (h: H, opts: { app?: string; orgId?: string; ip?: string } = {}) =>
  h.call("POST", "/v1/usage", await token({ app: opts.app ?? "operate", orgId: opts.orgId ?? ORG_A }), { idempotencyKey: `u-${crypto.randomUUID()}`, credits: 1, meter: "web_search", agentId: AGENT }, opts.ip ? { "cf-connecting-ip": opts.ip } : {});
const from = (ip: string) => ({ "cf-connecting-ip": ip });
const operatorToken = () => token({ role: "owner", scope: "org:admin wallet:read", sub: OPERATOR });

function refusedFor(r: { status: number; body: any; headers: Headers }) {
  expect(r.status).toBe(429);
  expect(r.body).toMatchObject({ error: "rate_limited", retryAfter: expect.any(Number) });
  expect(Number(r.headers.get("retry-after"))).toBe(r.body.retryAfter);
  expect(r.body.retryAfter).toBeGreaterThanOrEqual(1);
  return r.body.retryAfter as number;
}

/** A card processor that acknowledges every webhook and credits nothing. */
const stubCard: CardProvider = { name: "stub", createCheckout: async () => ({ url: "https://checkout.invalid/x", providerRef: "cs_stub" }), parseWebhook: async () => null };

const broken: RateLimiter = {
  take: async () => {
    throw new Error("rate limiter timed out");
  },
};

describe("billing rate limits: authenticated", () => {
  it("caps metering per product in an org, then per org, and leaves other orgs alone", async () => {
    const h = harness({ limits: SMALL });
    await h.fund(ORG_A, 100);
    await h.fund(ORG_B, 100);
    for (let i = 0; i < 3; i++) expect((await usage(h)).status).toBe(201);
    const wait = refusedFor(await usage(h));
    expect(wait).toBe(20); // the next of three a minute frees in twenty seconds
    // Another product in the same org has its own room, up to the org's cap of five.
    expect((await usage(h, { app: "scalar" })).status).toBe(201);
    expect((await usage(h, { app: "scalar" })).status).toBe(201);
    refusedFor(await usage(h, { app: "scalar" }));
    expect((await usage(h, { orgId: ORG_B })).status).toBe(201);
    // A refusal spends nothing: five charges, five lines.
    expect(h.invariants(ORG_A).balance).toBe(95_000);
    // Waiting as told lets the next one through.
    h.state.clock += wait * 1000;
    expect((await usage(h)).status).toBe(201);
  });

  it("counts reading, metering and managing separately", async () => {
    const h = harness({ limits: SMALL });
    await h.fund(ORG_A, 100); // an import is a manage request
    const t = await token({});
    for (let i = 0; i < 2; i++) expect((await h.call("GET", "/v1/wallet", t)).status).toBe(200);
    refusedFor(await h.call("GET", "/v1/ledger", t));
    expect((await usage(h)).status).toBe(201);
    expect((await h.call("POST", "/v1/challenges", t, { credits: 5 })).status).toBe(200);
    refusedFor(await h.call("POST", "/v1/challenges", t, { credits: 5 }));
  });

  it("counts a person as themselves, apart from the products in their org", async () => {
    const h = harness({ limits: SMALL });
    const person = await token({ role: "admin", scope: "org:admin wallet:read" });
    const other = await token({ role: "admin", scope: "org:admin wallet:read", sub: "usr_someone2" });
    for (let i = 0; i < 2; i++) expect((await h.call("GET", "/v1/budgets", person)).status).toBe(200);
    refusedFor(await h.call("GET", "/v1/budgets", person));
    expect((await h.call("GET", "/v1/budgets", other)).status).toBe(200);
    refusedFor(await h.call("GET", "/v1/budgets", await token({}))); // the org's three reads are spent
  });

  it("takes per-org caps from RATE_LIMITS, ignoring classes it does not know", () => {
    const limits = billingLimits(JSON.stringify({ [ORG_A]: { meter: { principal: 5000 }, unknown: { org: 1 } } }));
    expect(limits.orgs[ORG_A]).toEqual({ meter: { principal: 5000 } });
    expect(limits.defaults).toEqual(DEFAULT_BILLING_LIMITS.defaults);
    expect(billingLimits(undefined).orgs).toEqual({});
    expect(() => billingLimits("{not json")).toThrow();
    expect(() => billingLimits(JSON.stringify({ [ORG_A]: { meter: { org: 0 } } }))).toThrow("positive integer");
  });

  it("raises one org's caps without touching another's", async () => {
    const h = harness({ limits: { ...SMALL, orgs: { [ORG_B]: { meter: { principal: 5, org: 10 } } } } });
    await h.fund(ORG_A, 100);
    await h.fund(ORG_B, 100);
    for (let i = 0; i < 5; i++) expect((await usage(h, { orgId: ORG_B })).status).toBe(201);
    refusedFor(await usage(h, { orgId: ORG_B }));
    for (let i = 0; i < 3; i++) expect((await usage(h)).status).toBe(201);
    refusedFor(await usage(h));
  });

  it("keeps every authenticated default above the address limits", () => {
    const d = DEFAULT_BILLING_LIMITS;
    const lowest = Math.min(...Object.values(d.defaults).map((t) => t.principal), d.operator);
    expect(d.unauthenticated).toBeLessThan(lowest);
    expect(d.payment).toBeLessThan(lowest);
    expect(d.webhook).toBeLessThan(d.defaults.read.principal);
  });

  it("fails open for a verified caller when the limiter cannot answer", async () => {
    const h = harness({ limiter: broken });
    await h.fund(ORG_A, 100);
    expect((await usage(h)).status).toBe(201);
    expect((await h.call("GET", "/v1/operator/settlements", await operatorToken())).status).toBe(200);
  });
});

describe("billing rate limits: operators", () => {
  it("limits operator routes per operator, across every org", async () => {
    const h = harness({ limits: SMALL, operators: [OPERATOR, "usr_operator02"] });
    const a = await token({ role: "owner", scope: "org:admin wallet:read", sub: OPERATOR, orgId: ORG_A });
    const b = await token({ role: "owner", scope: "org:admin wallet:read", sub: OPERATOR, orgId: ORG_B });
    expect((await h.call("GET", "/v1/operator/settlements", a)).status).toBe(200);
    expect((await h.call("GET", "/v1/operator/settlements", b)).status).toBe(200);
    refusedFor(await h.call("POST", "/v1/operator/settlements/base%3A0x1/resolution", a, { outcome: "failed", idempotencyKey: "k", reason: "x" }));
    // Another operator has their own room; operator calls spend nothing of the org's reads.
    expect((await h.call("GET", "/v1/operator/settlements", await token({ role: "owner", scope: "org:admin wallet:read", sub: "usr_operator02" }))).status).toBe(200);
    expect((await h.call("GET", "/v1/wallet", await token({}))).status).toBe(200);
  });

  it("counts a caller who is not an operator too, before refusing them", async () => {
    const h = harness({ limits: SMALL });
    const t = await token({ role: "owner", scope: "org:admin wallet:read" });
    for (let i = 0; i < 2; i++) expect((await h.call("GET", "/v1/operator/settlements", t)).status).toBe(403);
    refusedFor(await h.call("GET", "/v1/operator/settlements", t));
  });
});

describe("billing rate limits: by address", () => {
  it("counts every request without a valid token per address: none, a bad one, an unknown path", async () => {
    const h = harness({ limits: SMALL });
    expect((await h.call("GET", "/v1/wallet", null, undefined, from("192.0.2.1"))).status).toBe(401);
    expect((await h.call("GET", "/v1/wallet", "not-a-token", undefined, from("192.0.2.1"))).status).toBe(401);
    expect((await h.call("GET", "/v1/nothing-here", null, undefined, from("192.0.2.1"))).status).toBe(404);
    refusedFor(await h.call("GET", "/v1/wallet", null, undefined, from("192.0.2.1")));
    // Another address, and a caller with a valid token from the same address, are not affected.
    expect((await h.call("GET", "/v1/wallet", null, undefined, from("192.0.2.2"))).status).toBe(401);
    expect((await h.call("GET", "/v1/wallet", await token({}), undefined, from("192.0.2.1"))).status).toBe(200);
    expect((await h.call("GET", "/health", null, undefined, from("192.0.2.1"))).status).toBe(200);
  });

  it("puts every address in one IPv6 /64 in one bucket", async () => {
    const h = harness({ limits: SMALL });
    for (const ip of ["2001:db8:1:2::1", "2001:db8:1:2::ffff", "2001:0db8:0001:0002:abcd::9"]) expect((await h.call("GET", "/v1/wallet", null, undefined, from(ip))).status).toBe(401);
    refusedFor(await h.call("GET", "/v1/wallet", null, undefined, from("2001:db8:1:2:aaaa::1")));
    expect((await h.call("GET", "/v1/wallet", null, undefined, from("2001:db8:1:3::1"))).status).toBe(401);
  });

  it("limits the x402 payment resource per address, apart from other unauthenticated requests", async () => {
    const h = harness({ limits: SMALL });
    const c = PaymentRequired.parse((await h.call("POST", "/v1/challenges", await token({ scope: "wallet:read" }), { credits: 5 })).body.challenge);
    expect((await h.call("GET", intentPath(c), null, undefined, from("198.51.100.7"))).status).toBe(402);
    expect((await h.call("POST", intentPath(c), null, undefined, { ...from("198.51.100.7"), "x-payment": xPayment(c) })).status).toBe(200);
    refusedFor(await h.call("POST", intentPath(c), null, undefined, { ...from("198.51.100.7"), "x-payment": xPayment(c) }));
    expect((await h.call("GET", intentPath(c), null, undefined, from("198.51.100.8"))).status).toBe(409); // paid already, but answered
    expect((await h.call("GET", "/v1/wallet", null, undefined, from("198.51.100.7"))).status).toBe(401); // its own budget
    expect(h.invariants(ORG_A).balance).toBe(5_000);
  });

  it("limits the card webhook per address", async () => {
    const h = harness({ limits: SMALL, card: stubCard });
    for (let i = 0; i < 2; i++) expect((await h.call("POST", "/v1/webhooks/card", null, "{}", from("203.0.113.9"))).status).toBe(200);
    refusedFor(await h.call("POST", "/v1/webhooks/card", null, "{}", from("203.0.113.9")));
  });

  it("fails closed for unauthenticated, payment and webhook requests when the limiter cannot answer", async () => {
    const h = harness({ limiter: broken, card: stubCard });
    for (const r of [
      await h.call("GET", "/v1/wallet", null),
      await h.call("GET", "/v1/x402/tpi_000000000000000000000000", null),
      await h.call("POST", "/v1/webhooks/card", null, "{}"),
    ]) {
      expect(r.status).toBe(503);
      expect(r.body.error).toBe("billing_unavailable");
      expect(r.headers.get("retry-after")).toBe("5");
    }
  });
});
