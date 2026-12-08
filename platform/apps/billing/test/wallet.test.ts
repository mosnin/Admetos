import { describe, expect, it } from "vitest";
import {
  Amount,
  BudgetRequest,
  PaymentRequired,
  centsToMicros,
  creditsToMicros,
  formatUsd,
  microsToCredits,
  usdDecimalToMicros,
} from "@admetos/contracts";
import { SECURITY_HEADERS } from "@admetos/sdk/headers";
import { AGENT, AGENT_2, ORG_A, ORG_B, harness, token } from "./harness.js";

const usage = (key: string, credits: number, extra: Record<string, unknown> = {}) => ({ idempotencyKey: key, credits, meter: "web_search", ...extra });

describe("amounts (contracts)", () => {
  it("converts every legacy unit exactly", () => {
    expect(creditsToMicros(7)).toBe(7_000);
    expect(microsToCredits(7_999)).toBe(7);
    expect(centsToMicros(1)).toBe(10_000);
    expect(usdDecimalToMicros("12.3456")).toBe(12_345_600);
    expect(usdDecimalToMicros("0.0001")).toBe(100);
    expect(() => usdDecimalToMicros("0.0000001")).toThrow();
    expect(() => usdDecimalToMicros("1e3")).toThrow();
    expect(formatUsd(12_345_600)).toBe("$12.3456");
    expect(formatUsd(1_000)).toBe("$0.001");
    expect(formatUsd(5_000_000)).toBe("$5.00");
  });

  it("takes exactly one of credits or micros, integers only", () => {
    expect(Amount.safeParse({ credits: 1 }).success).toBe(true);
    expect(Amount.safeParse({ micros: 1 }).success).toBe(true);
    expect(Amount.safeParse({ credits: 1, micros: 1 }).success).toBe(false);
    expect(Amount.safeParse({}).success).toBe(false);
    expect(Amount.safeParse({ credits: 1.5 }).success).toBe(false);
    expect(Amount.safeParse({ credits: -1 }).success).toBe(false);
  });

  it("needs a limit or a per-action cap on a budget", () => {
    expect(BudgetRequest.safeParse({ subject: { kind: "org" }, window: "day", limitCredits: null }).success).toBe(false);
    expect(BudgetRequest.safeParse({ subject: { kind: "agent", agentId: AGENT }, window: "day", limitCredits: 5 }).success).toBe(true);
  });
});

describe("security headers", () => {
  it("answers JSON, refusals and unknown routes with the platform set", async () => {
    const h = harness();
    for (const path of ["/health", "/v1/wallet", "/nope"]) {
      const { headers } = await h.app.request(path);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(headers.get(name), `${path} ${name}`).toBe(value);
    }
  });
});

describe("authentication", () => {
  it("refuses a missing, foreign-audience or agent token", async () => {
    const h = harness();
    expect((await h.call("GET", "/v1/wallet", null)).status).toBe(401);
    expect((await h.call("GET", "/v1/wallet", await token({ aud: "urn:admetos:events" }))).status).toBe(401);
    expect((await h.call("GET", "/v1/wallet", await token({ aud: "urn:admetos:app:operate" }))).status).toBe(401);
    expect((await h.call("GET", "/v1/wallet", await token({ agent: true, role: "agent" }))).status).toBe(401);
  });

  it("needs wallet:charge to meter and wallet:read to read", async () => {
    const h = harness();
    expect((await h.call("POST", "/v1/usage", await token({ scope: "wallet:read" }), usage("k", 1))).status).toBe(403);
    expect((await h.call("GET", "/v1/wallet", await token({ scope: "wallet:charge" }))).status).toBe(403);
  });

  it("meters only for the app the token names", async () => {
    const h = harness();
    const t = await token({ app: null, role: "member", scope: "wallet:charge" });
    expect((await h.call("POST", "/v1/usage", t, usage("k", 1))).status).toBe(401);
  });
});

describe("usage", () => {
  it("charges the wallet and records one ledger line", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const t = await token({});
    const r = await h.call("POST", "/v1/usage", t, usage("u1", 30, { agentId: AGENT, quantity: "3" }));
    expect(r.status).toBe(201);
    expect(r.body.entry).toMatchObject({ kind: "usage", amountMicros: -30_000, app: "operate", agentId: AGENT, meter: "web_search", quantity: "3", balanceAfterMicros: 70_000 });
    expect(r.body.wallet).toMatchObject({ balanceMicros: 70_000, availableCredits: 70 });
    const inv = h.invariants(ORG_A);
    expect(inv.balance).toBe(inv.cachedBalance);
    expect(inv.balance).toBe(70_000);
  });

  it("charges in micro-dollars for a product that prices finer than a credit", async () => {
    const h = harness();
    await h.fund(ORG_A, 1);
    const r = await h.call("POST", "/v1/usage", await token({}), { idempotencyKey: "fine", micros: 100, meter: "tts.chars" });
    expect(r.status).toBe(201);
    expect(r.body.wallet.balanceMicros).toBe(900);
    expect(r.body.wallet.availableCredits).toBe(0);
  });

  it("is exactly once per idempotency key, and a changed body is a conflict", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const t = await token({});
    const first = await h.call("POST", "/v1/usage", t, usage("same", 10));
    const again = await h.call("POST", "/v1/usage", t, usage("same", 10));
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body.entry.id).toBe(first.body.entry.id);
    const changed = await h.call("POST", "/v1/usage", t, usage("same", 11));
    expect(changed.status).toBe(409);
    expect(changed.body.error).toBe("idempotency_conflict");
    expect(h.invariants(ORG_A).balance).toBe(90_000);
  });

  it("charges once when the same request races itself", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const t = await token({});
    const rs = await Promise.all(Array.from({ length: 12 }, () => h.call("POST", "/v1/usage", t, usage("race", 7))));
    expect(rs.every((r) => r.status === 201 || r.status === 200)).toBe(true);
    expect(new Set(rs.map((r) => r.body.entry.id)).size).toBe(1);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(h.invariants(ORG_A).balance).toBe(93_000);
  });

  it("answers 402 with one wallet's x402 challenge when short, and changes nothing", async () => {
    const h = harness();
    await h.fund(ORG_A, 5);
    const r = await h.call("POST", "/v1/usage", await token({}), usage("big", 8));
    expect(r.status).toBe(402);
    expect(r.body.error).toBe("insufficient_funds");
    expect(r.body.shortfallMicros).toBe(3_000);
    const challenge = PaymentRequired.parse(r.body);
    expect(challenge.accepts[0]!.extra.orgId).toBe(ORG_A);
    expect(challenge.accepts[0]!.extra.credits).toBe(1_000);
    expect(challenge.accepts[0]!.maxAmountRequired).toBe("1000000");
    expect(challenge.accepts[0]!.resource).toMatch(/^https:\/\/billing\.admetos\.org\/v1\/x402\/tpi_/);
    // A refused write leaves no idempotency row: the same key works after a top-up.
    await h.fund(ORG_A, 10);
    expect((await h.call("POST", "/v1/usage", await token({}), usage("big", 8))).status).toBe(201);
  });

  it("still says why when x402 is not configured", async () => {
    const h = harness({ x402: null });
    const r = await h.call("POST", "/v1/usage", await token({}), usage("x", 1));
    expect(r.status).toBe(402);
    expect(r.body).toEqual({ error: "insufficient_funds", message: expect.any(String), shortfallMicros: 1_000 });
  });

  it("never lets racing charges overdraw", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const t = await token({});
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => h.call("POST", "/v1/usage", t, usage(`r${i}`, 9))));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(11);
    expect(rs.filter((r) => r.status === 402)).toHaveLength(9);
    const inv = h.invariants(ORG_A);
    expect(inv.balance).toBe(1_000);
    expect(inv.cachedBalance).toBe(1_000);
  });
});

describe("workspace isolation", () => {
  it("keeps wallets, holds, ledgers and idempotency keys per workspace", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const ta = await token({ orgId: ORG_A });
    const tb = await token({ orgId: ORG_B });
    const hold = await h.call("POST", "/v1/holds", ta, { idempotencyKey: "job", credits: 10 });
    expect(hold.status).toBe(201);

    expect((await h.call("GET", "/v1/wallet", tb)).body.wallet.balanceMicros).toBe(0);
    expect((await h.call("GET", "/v1/ledger", tb)).body.entries).toEqual([]);
    expect((await h.call("POST", `/v1/holds/${hold.body.hold.id}/capture`, tb, { idempotencyKey: "c", credits: 1 })).status).toBe(404);
    expect((await h.call("POST", `/v1/holds/${hold.body.hold.id}/release`, tb)).status).toBe(404);
    expect((await h.call("GET", `/v1/holds/${hold.body.hold.id}`, tb)).status).toBe(404);
    // The same key in another workspace is a different request: refused there for funds, untouched here.
    expect((await h.call("POST", "/v1/holds", tb, { idempotencyKey: "job", credits: 10 })).status).toBe(402);
    expect(h.invariants(ORG_A).held).toBe(10_000);
    expect(h.invariants(ORG_B).lines).toBe(0);
  });

  it("lets only the app that placed a hold settle it", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const hold = await h.call("POST", "/v1/holds", await token({ app: "operate" }), { idempotencyKey: "job", credits: 10 });
    const other = await token({ app: "scalar" });
    expect((await h.call("POST", `/v1/holds/${hold.body.hold.id}/capture`, other, { idempotencyKey: "c", credits: 1 })).status).toBe(404);
  });
});

describe("holds", () => {
  it("reserves, captures step by step, and releases the rest on the final capture", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const t = await token({});
    const hold = (await h.call("POST", "/v1/holds", t, { idempotencyKey: "job", credits: 40, agentId: AGENT, meter: "video.render" })).body.hold;
    expect(hold).toMatchObject({ state: "open", amountMicros: 40_000, remainingMicros: 40_000 });
    expect((await h.call("GET", "/v1/wallet", t)).body.wallet).toMatchObject({ balanceMicros: 100_000, heldMicros: 40_000, availableCredits: 60 });

    const step1 = await h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: "s1", credits: 10 });
    expect(step1.status).toBe(201);
    expect(step1.body.hold).toMatchObject({ state: "open", capturedMicros: 10_000, remainingMicros: 30_000 });
    expect(step1.body.entry).toMatchObject({ kind: "capture", amountMicros: -10_000, heldMicros: -10_000, agentId: AGENT, meter: "video.render" });

    const over = await h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: "s2", credits: 31 });
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ error: "over_hold", remainingMicros: 30_000 });

    const last = await h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: "s3", credits: 5, final: true });
    expect(last.body.hold).toMatchObject({ state: "captured", capturedMicros: 15_000, remainingMicros: 0 });
    const inv = h.invariants(ORG_A);
    expect(inv).toMatchObject({ balance: 85_000, held: 0, cachedBalance: 85_000, cachedHeld: 0, openHeld: 0 });
    expect((await h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: "s4", credits: 1 })).body.error).toBe("hold_not_open");
  });

  it("closes a hold that is captured in full without being told it is final", async () => {
    const h = harness();
    await h.fund(ORG_A, 10);
    const t = await token({});
    const hold = (await h.call("POST", "/v1/holds", t, { idempotencyKey: "job", credits: 10 })).body.hold;
    const r = await h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: "all", credits: 10 });
    expect(r.body.hold.state).toBe("captured");
    expect(h.invariants(ORG_A)).toMatchObject({ balance: 0, held: 0 });
  });

  it("never grants more holds than the wallet can cover, however they race", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const t = await token({});
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => h.call("POST", "/v1/holds", t, { idempotencyKey: `h${i}`, credits: 15 })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(6);
    expect(rs.filter((r) => r.status === 402)).toHaveLength(4);
    const inv = h.invariants(ORG_A);
    expect(inv).toMatchObject({ held: 90_000, cachedHeld: 90_000, openHeld: 90_000 });
    // And a charge cannot spend what is held.
    expect((await h.call("POST", "/v1/usage", t, usage("u", 11))).status).toBe(402);
    expect((await h.call("POST", "/v1/usage", t, usage("u2", 10))).status).toBe(201);
  });

  it("never captures more than the hold, however captures race", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const t = await token({});
    const hold = (await h.call("POST", "/v1/holds", t, { idempotencyKey: "job", credits: 50 })).body.hold;
    const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: `c${i}`, credits: 7 })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(7);
    expect(rs.filter((r) => r.status === 409).every((r) => ["over_hold", "hold_not_open"].includes(r.body.error))).toBe(true);
    const inv = h.invariants(ORG_A);
    expect(inv).toMatchObject({ balance: 51_000, held: 1_000, openHeld: 1_000, cachedHeld: 1_000 });
  });

  it("replays a capture for its key, and a release is idempotent", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const t = await token({});
    const hold = (await h.call("POST", "/v1/holds", t, { idempotencyKey: "job", credits: 20 })).body.hold;
    const a = await h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: "cap", credits: 5 });
    const b = await h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: "cap", credits: 5 });
    expect(b.status).toBe(200);
    expect(b.body.entry.id).toBe(a.body.entry.id);
    const rels = await Promise.all([1, 2, 3].map(() => h.call("POST", `/v1/holds/${hold.id}/release`, t)));
    expect(rels.every((r) => r.status === 200 && r.body.hold.state === "released")).toBe(true);
    expect(h.invariants(ORG_A)).toMatchObject({ balance: 95_000, held: 0, cachedHeld: 0 });
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM ledger WHERE kind = 'release'").get()).toEqual({ n: 1 });
  });

  it("releases expired holds: on the sweep, and once before refusing for funds", async () => {
    const h = harness();
    await h.fund(ORG_A, 50);
    const t = await token({});
    const hold = (await h.call("POST", "/v1/holds", t, { idempotencyKey: "job", credits: 50, ttlSeconds: 60 })).body.hold;
    h.state.clock += 61_000;
    expect((await h.call("POST", `/v1/holds/${hold.id}/capture`, t, { idempotencyKey: "late", credits: 1 })).body.error).toBe("hold_expired");
    // The wallet is fully held by an expired hold; a charge releases it and goes through.
    const r = await h.call("POST", "/v1/usage", t, usage("after", 20));
    expect(r.status).toBe(201);
    expect((await h.call("GET", `/v1/holds/${hold.id}`, t)).body.hold.state).toBe("expired");
    expect(h.invariants(ORG_A)).toMatchObject({ balance: 30_000, held: 0, cachedHeld: 0 });
  });
});

describe("budgets", () => {
  const govern = () => token({ app: "govern", scope: "wallet:read wallet:govern" });

  it("are set by Govern or an owner/admin, never by a member or another product", async () => {
    const h = harness();
    const body = { subject: { kind: "agent", agentId: AGENT }, window: "day", limitCredits: 20 };
    expect((await h.call("PUT", "/v1/budgets", await govern(), body)).status).toBe(200);
    expect((await h.call("PUT", "/v1/budgets", await token({ app: "operate", scope: "wallet:govern" }), body)).status).toBe(403);
    expect((await h.call("PUT", "/v1/budgets", await token({ role: "member", scope: "org:admin wallet:read" }), body)).status).toBe(403);
    expect((await h.call("PUT", "/v1/budgets", await token({ role: "admin", scope: "org:admin" }), body)).status).toBe(200);
    expect((await h.call("PUT", "/v1/budgets", await token({ role: "admin", scope: "wallet:read" }), body)).status).toBe(403);
    // One budget per (subject, window): putting it again replaces it.
    expect((await h.call("GET", "/v1/budgets", await token({}))).body.budgets).toHaveLength(1);
  });

  it("cap an agent per day, then reset the next UTC day", async () => {
    const h = harness();
    await h.fund(ORG_A, 1_000);
    await h.call("PUT", "/v1/budgets", await govern(), { subject: { kind: "agent", agentId: AGENT }, window: "day", limitCredits: 20 });
    const t = await token({});
    expect((await h.call("POST", "/v1/usage", t, usage("a1", 15, { agentId: AGENT }))).status).toBe(201);
    const refused = await h.call("POST", "/v1/usage", t, usage("a2", 6, { agentId: AGENT }));
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("budget_exceeded");
    expect(refused.body.budgets[0]).toMatchObject({ subject: { kind: "agent", agentId: AGENT }, usedMicros: 15_000, limitCredits: 20 });
    // Another agent, and no agent, are not bound by it.
    expect((await h.call("POST", "/v1/usage", t, usage("a3", 30, { agentId: AGENT_2 }))).status).toBe(201);
    expect((await h.call("POST", "/v1/usage", t, usage("a4", 30))).status).toBe(201);
    h.state.clock += 24 * 3600 * 1000;
    expect((await h.call("POST", "/v1/usage", t, usage("a5", 20, { agentId: AGENT }))).status).toBe(201);
  });

  it("count holds against the budget, and refuse a single action over its cap", async () => {
    const h = harness();
    await h.fund(ORG_A, 1_000);
    await h.call("PUT", "/v1/budgets", await govern(), { subject: { kind: "app", app: "operate" }, window: "month", limitCredits: 100, perActionCredits: 60 });
    const t = await token({});
    expect((await h.call("POST", "/v1/holds", t, { idempotencyKey: "h1", credits: 61 })).body.error).toBe("over_per_action_cap");
    expect((await h.call("POST", "/v1/holds", t, { idempotencyKey: "h2", credits: 60 })).status).toBe(201);
    expect((await h.call("POST", "/v1/usage", t, usage("u", 41))).body.error).toBe("budget_exceeded");
    expect((await h.call("POST", "/v1/usage", t, usage("u2", 40))).status).toBe(201);
    // Scalar is a different product: the Operate budget does not bind it.
    expect((await h.call("POST", "/v1/usage", await token({ app: "scalar" }), usage("s", 200))).status).toBe(201);
  });

  it("never let racing writes exceed a limit", async () => {
    const h = harness();
    await h.fund(ORG_A, 1_000);
    await h.call("PUT", "/v1/budgets", await govern(), { subject: { kind: "org" }, window: "total", limitCredits: 50 });
    const t = await token({});
    const rs = await Promise.all(Array.from({ length: 15 }, (_, i) => h.call("POST", i % 2 ? "/v1/usage" : "/v1/holds", t, i % 2 ? usage(`u${i}`, 7) : { idempotencyKey: `h${i}`, credits: 7 })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(7);
    const counter = h.raw.prepare("SELECT used_micros + held_micros AS n FROM budget_counters").get() as { n: number };
    expect(counter.n).toBe(49_000);
  });

  it("lowering a limit never blocks settling money already reserved", async () => {
    const h = harness();
    await h.fund(ORG_A, 1_000);
    await h.call("PUT", "/v1/budgets", await govern(), { subject: { kind: "org" }, window: "day", limitCredits: 100 });
    const t = await token({});
    const a = (await h.call("POST", "/v1/holds", t, { idempotencyKey: "a", credits: 80 })).body.hold;
    const b = (await h.call("POST", "/v1/holds", t, { idempotencyKey: "b", credits: 10 })).body.hold;
    await h.call("PUT", "/v1/budgets", await govern(), { subject: { kind: "org" }, window: "day", limitCredits: 10 });
    expect((await h.call("POST", `/v1/holds/${a.id}/capture`, t, { idempotencyKey: "c", credits: 70, final: true })).status).toBe(201);
    expect((await h.call("POST", `/v1/holds/${b.id}/release`, t)).status).toBe(200);
    expect((await h.call("POST", "/v1/usage", t, usage("u", 1))).body.error).toBe("budget_exceeded");
    const wallet = (await h.call("GET", "/v1/wallet", t)).body;
    expect(wallet.budgets[0]).toMatchObject({ usedMicros: 70_000, heldMicros: 0, limitCredits: 10 });
  });
});

describe("ledger", () => {
  it("is append-only", async () => {
    const h = harness();
    await h.fund(ORG_A, 10);
    expect(() => h.raw.exec("UPDATE ledger SET amount_micros = 999999999")).toThrow(/append-only/);
    expect(() => h.raw.exec("DELETE FROM ledger")).toThrow(/append-only/);
  });

  it("refuses an overdraft at the database, whoever writes", async () => {
    const h = harness();
    await h.fund(ORG_A, 10);
    expect(() => h.raw.exec(`UPDATE wallets SET balance_micros = -1 WHERE org_id = '${ORG_A}'`)).toThrow(/wallet_funds/);
  });

  it("keeps its running totals through a long mixed sequence", async () => {
    const h = harness();
    await h.fund(ORG_A, 500);
    const t = await token({});
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n) + 1;
    const holds: string[] = [];
    for (let i = 0; i < 120; i++) {
      const op = rnd(4);
      if (op === 1) await h.call("POST", "/v1/usage", t, usage(`u${i}`, rnd(20)));
      if (op === 2) {
        const r = await h.call("POST", "/v1/holds", t, { idempotencyKey: `h${i}`, credits: rnd(30) });
        if (r.status === 201) holds.push(r.body.hold.id);
      }
      if (op === 3 && holds.length) await h.call("POST", `/v1/holds/${holds[rnd(holds.length) - 1]}/capture`, t, { idempotencyKey: `c${i}`, credits: rnd(10) });
      if (op === 4 && holds.length) await h.call("POST", `/v1/holds/${holds.pop()}/release`, t);
      const inv = h.invariants(ORG_A);
      expect(inv.balance).toBe(inv.cachedBalance);
      expect(inv.held).toBe(inv.cachedHeld);
      expect(inv.held).toBe(inv.openHeld);
    }
    const page1 = await h.call("GET", "/v1/ledger?limit=10", t);
    expect(page1.body.entries).toHaveLength(10);
    const page2 = await h.call("GET", `/v1/ledger?limit=10&after=${page1.body.next}`, t);
    expect(page2.body.entries[0].id).not.toBe(page1.body.entries[9].id);
  });
});

describe("imports (migration)", () => {
  it("move a legacy balance once, only from a listed product's backend", async () => {
    const h = harness({ importApps: ["operate"] });
    const op = await token({ app: "operate" });
    const body = { idempotencyKey: "import-1", legacyWalletId: "agentWallets:k123", micros: usdDecimalToMicros("12.3456") };
    const first = await h.call("POST", "/v1/imports", op, body);
    expect(first.status).toBe(201);
    expect(first.body.entry).toMatchObject({ kind: "import", amountMicros: 12_345_600, app: "operate", ref: "agentWallets:k123" });
    expect((await h.call("POST", "/v1/imports", op, body)).status).toBe(200);
    expect((await h.call("POST", "/v1/imports", op, { ...body, micros: 1 })).status).toBe(409);
    expect((await h.call("POST", "/v1/imports", await token({ app: "operate", orgId: ORG_B }), body)).status).toBe(409);
    expect((await h.call("POST", "/v1/imports", await token({ app: "marketer" }), { ...body, legacyWalletId: "m1" })).status).toBe(403);
    expect((await h.call("POST", "/v1/imports", await token({ app: "operate", role: "admin" }), { ...body, legacyWalletId: "m2" })).status).toBe(403);
    expect(h.invariants(ORG_A).balance).toBe(12_345_600);
  });
});
