import { describe, expect, it } from "vitest";
import { walletOverview } from "../src/console.js";
import { charge, creditStatements, putBudget } from "../src/wallet.js";
import { testD1 } from "./d1.js";

const ORG = "org_aaaaaaaa";
const OTHER = "org_bbbbbbbb";
const AGENT = "agt_0123456789abcdef";

describe("the console's wallet overview", () => {
  it("adds up spend by app and agent for 30 days, for one org only, with its budgets and newest lines", async () => {
    const { d1 } = testD1();
    const now = Date.parse("2026-12-08T12:00:00Z");
    for (const [org, amount] of [[ORG, 50_000_000], [OTHER, 9_000_000]] as const) await d1.batch(creditStatements(d1, { id: `top_${org}`, orgId: org, kind: "topup", amount, description: "Top-up" }, now - 2 * 86_400_000));
    // A budget counts what is charged after it is set.
    await putBudget(d1, ORG, { subject: { kind: "agent", agentId: AGENT }, window: "month", limitCredits: 10_000, perActionCredits: null }, "u_owner", now);
    // An old charge, outside the 30 days, counts in the balance but not the spend.
    await charge(d1, { orgId: ORG, app: "operate" }, { idempotencyKey: "k0", micros: 7_000_000, meter: "calls", body: {} }, now - 40 * 86_400_000);
    await charge(d1, { orgId: ORG, app: "operate" }, { idempotencyKey: "k1", micros: 3_000_000, agentId: AGENT, meter: "calls", body: {} }, now - 3_600_000);
    await charge(d1, { orgId: ORG, app: "research" }, { idempotencyKey: "k2", micros: 1_000_000, meter: "searches", body: {} }, now - 60_000);
    await charge(d1, { orgId: OTHER, app: "operate" }, { idempotencyKey: "k3", micros: 4_000_000, agentId: AGENT, meter: "calls", body: {} }, now - 60_000);

    const o = await walletOverview(d1, ORG, now);
    expect(o.wallet.orgId).toBe(ORG);
    expect(o.spend.byApp).toEqual([{ app: "operate", micros: 3_000_000 }, { app: "research", micros: 1_000_000 }]);
    expect(o.spend.byAgent).toEqual([{ agentId: AGENT, micros: 3_000_000 }]);
    expect(o.spend.totalMicros).toBe(4_000_000);
    expect(o.addedMicros).toBe(50_000_000);
    expect(o.budgets).toHaveLength(1);
    expect(o.budgets[0]!.usedMicros).toBe(3_000_000);
    expect(o.recent[0]!.meter).toBe("searches");
    expect(o.recent.every((e) => e.amountMicros !== -4_000_000)).toBe(true);
  });
});
