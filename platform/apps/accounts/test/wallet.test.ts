import { describe, expect, it } from "vitest";
import { bindAgent } from "../src/agents.js";
import { dollars, type WalletOverview, type WalletSource } from "../src/wallet.js";
import { org, person, setup } from "./helpers.js";

const AGENT = "agt_live_ledger001";

function overview(orgId: string): WalletOverview {
  return {
    wallet: { orgId, currency: "USD", balanceMicros: 42_500_000, heldMicros: 1_000_000, availableMicros: 41_500_000, availableCredits: 41_500 },
    budgets: [{ id: "bud_1", subject: { kind: "agent", agentId: AGENT }, window: "month", limitCredits: 10_000, perActionCredits: 500, usedMicros: 9_000_000, heldMicros: 0 }],
    spend: { days: 30, totalMicros: 12_000_000, byApp: [{ app: "operate", micros: 9_000_000 }, { app: "research", micros: 3_000_000 }], byAgent: [{ agentId: AGENT, micros: 9_000_000 }] },
    addedMicros: 50_000_000,
    recent: [
      { id: "led_1", kind: "usage", amountMicros: -3_000_000, heldMicros: 0, balanceAfterMicros: 42_500_000, heldAfterMicros: 0, app: "research", agentId: null, holdId: null, meter: "searches", quantity: null, description: "<b>Search</b>", ref: null, at: "2026-12-08T11:59:00.000Z" },
      { id: "led_0", kind: "topup", amountMicros: 50_000_000, heldMicros: 0, balanceAfterMicros: 50_000_000, heldAfterMicros: 0, app: null, agentId: null, holdId: null, meter: null, quantity: null, description: null, ref: null, at: "2026-12-06T12:00:00.000Z" },
    ],
  };
}

function billing(answer: (orgId: string) => unknown = overview) {
  const asked: string[] = [];
  const source: WalletSource = {
    async overview(orgId) {
      asked.push(orgId);
      return answer(orgId);
    },
  };
  return { source, asked };
}

describe("the Wallet page", () => {
  it("shows owners and admins the balance, budgets as meters, spend by app and agent, and the ledger", async () => {
    const b = billing();
    const env = await setup({ wallet: b.source });
    const acme = await org(env, "acme");
    await bindAgent((await env.auth.$context).adapter, { orgId: acme.id, agentId: AGENT, name: "Ledger bot", appId: "govern" });
    const res = await acme.owner.browser.fetch("/orgs/acme/wallet");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(b.asked).toEqual([acme.id]);
    expect(html).toContain('<h1 class="ui-vt">Wallet</h1>');
    expect(html).toContain("$41.50 available");
    expect(html).toContain("<dt>Spent, 30 days</dt><dd><span class=\"ui-kpi-v\">$12.00</span>");
    // The agent's budget, 90% used, reads as nearly spent, in words as well as the meter.
    expect(html).toContain('aria-label="$9.00 of $10.00 a month"');
    expect(html).toContain('data-tone="warn"');
    expect(html).toContain("at most $0.50 an action");
    expect(html).toContain("Ledger bot");
    expect(html).toContain("-$3.00");
    expect(html).toContain("+$50.00");
    expect(html).not.toContain("<b>Search");
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).toContain('href="/orgs/acme/wallet"');
    expect((await acme.member.browser.fetch("/orgs/acme/wallet")).status).toBe(403);
    expect((await (await person(env, "eve@example.com")).browser.fetch("/orgs/acme/wallet")).status).toBe(403);
    expect(b.asked).toHaveLength(1);
  });

  it("says so when billing is down, not connected, or answers for another org", async () => {
    const down = await setup({ wallet: billing(() => Promise.reject(new Error("unreachable"))).source });
    expect(await (await (await org(down, "acme")).owner.browser.fetch("/orgs/acme/wallet")).text()).toContain("The wallet is unavailable right now");
    const wrong = await setup({ wallet: billing(() => overview("org_someone_else")).source });
    expect(await (await (await org(wrong, "acme")).owner.browser.fetch("/orgs/acme/wallet")).text()).toContain("The wallet is unavailable right now");
    const none = await setup();
    const acme = await org(none, "acme");
    expect(await (await acme.owner.browser.fetch("/orgs/acme/wallet")).text()).toContain("Billing is not connected to this console.");
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).not.toContain("/wallet");
  });

  it("writes money exactly", () => {
    expect([dollars(0), dollars(1_234_560_000), dollars(-3_000_000), dollars(5_000)]).toEqual(["$0.00", "$1,234.56", "-$3.00", "$0.01"]);
  });
});
