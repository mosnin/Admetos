import { describe, expect, it } from "vitest";
import { bindAgent } from "../src/agents.js";
import { AutonomyReport, autonomyPeriod, readAutonomy, type AutonomySource } from "../src/autonomy.js";
import { org, person, setup } from "./helpers.js";

/** The report fixture: what the gateway's AutonomyReports entrypoint answers for one org (apps/mcp/src/autonomy.ts). */
function reportFixture(orgId: string, days = 30): AutonomyReport {
  return {
    orgId,
    from: "2026-11-09",
    to: "2026-12-08",
    days,
    calls: 12_480,
    changes: 3_120,
    decisions: { allowed: 12_100, denied: 64, held: 310, unavailable: 6 },
    askedPer1000: 49.7,
    asked: 620,
    targetedShare: 0.31,
    compensableShare: 0.12,
    approvals: {
      answered: 288,
      lapsed: 22,
      median: "10 minutes to an hour",
      meanSeconds: 2_940,
      buckets: [
        { label: "under a minute", count: 40 },
        { label: "1 to 10 minutes", count: 70 },
        { label: "10 minutes to an hour", count: 98 },
        { label: "1 to 24 hours", count: 70 },
        { label: "over a day", count: 10 },
      ],
    },
    shadowHolds: 14,
    budget: { records: 500, sends: 200, deletes: 50 },
    agents: [
      { agentId: "agt_live_ledger001", calls: 8_200, records: 2_410, sends: 0, deletes: 3, busiestDay: { day: "2026-12-02", records: 640 }, daysOverBudget: 2, shadowHolds: 14 },
      { agentId: "agt_live_outreach1", calls: 3_900, records: 610, sends: 1_180, deletes: 0, busiestDay: { day: "2026-11-30", records: 90 }, daysOverBudget: 0, shadowHolds: 0 },
      { agentId: "agt_live_gone00001", calls: 380, records: 0, sends: 0, deletes: 0, busiestDay: null, daysOverBudget: 0, shadowHolds: 0 },
    ],
  };
}

/** A stand-in for the gateway's entrypoint that answers the fixture and remembers what it was asked. */
function gateway(answer: (orgId: string, days: number) => unknown = (o, d) => reportFixture(o, d)) {
  const asked: { orgId: string; days: number }[] = [];
  const source: AutonomySource = {
    async report(orgId, days) {
      asked.push({ orgId, days });
      return answer(orgId, days);
    },
  };
  return { source, asked };
}

describe("the Autonomy report", () => {
  it("shows the org's numbers to its owners and admins, agents by name, and asks the gateway for that org only", async () => {
    const g = gateway();
    const env = await setup({ autonomy: g.source });
    const acme = await org(env, "acme");
    await bindAgent((await env.auth.$context).adapter, { orgId: acme.id, agentId: "agt_live_ledger001", name: "Ledger bot", appId: "govern" });
    const res = await acme.owner.browser.fetch("/orgs/acme/autonomy");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(g.asked).toEqual([{ orgId: acme.id, days: 30 }]);
    expect(html).toContain('<h1 class="ui-vt">Autonomy</h1>');
    // The figures answer the page first, each a label over its value and a quieter note.
    expect(html).toContain("<dt>Agent calls</dt><dd><span class=\"ui-kpi-v\">12,480</span><small>3,120 changes</small></dd>");
    expect(html).toContain("<dt>Asked of people per 1,000 calls</dt><dd><span class=\"ui-kpi-v\">49.7</span><small>620 decisions asked</small></dd>");
    expect(html).toContain("<dt>Named their record</dt><dd><span class=\"ui-kpi-v\">31%</span></dd>");
    expect(html).toContain("<dt>Can be undone</dt><dd><span class=\"ui-kpi-v\">12%</span></dd>");
    expect(html).toContain("<dt>Median answer</dt><dd><span class=\"ui-kpi-v\">10 minutes to an hour</span><small>288 answered, 22 lapsed</small></dd>");
    expect(html).toContain('<div class="ui-kpi" data-tone="warn"><dt>A default budget would have held</dt><dd><span class="ui-kpi-v">14</span></dd></div>');
    // The decisions as one share bar whose legend says every count.
    expect(html).toContain('aria-label="Allowed 12,100, held 310, denied 64, refused without a decision 6"');
    // Name, then the rest on one secondary line, then what it touched on the right.
    expect(html).toContain('<span class="ui-row-title">Ledger bot</span><span class="ui-row-meta">8,200 calls · 0 sends · 3 deletes · busiest day <time datetime="2026-12-02">2026-12-02</time>, 640 records · over a default budget on 2 days</span></span><span class="ui-row-val"><span class="ui-fig">2,410 records touched</span></span>');
    // An agent the org no longer has is a removed agent, its id first on the secondary line.
    expect(html).toContain('<span class="ui-row-title">Removed agent</span><span class="ui-row-meta"><code>agt_live_outreach1</code> · 3,900 calls · 1,180 sends · 0 deletes · busiest day <time datetime="2026-11-30">2026-11-30</time>, 90 records</span>');
    expect(html).toContain("counted and not enforced: 500 records, 200 sends, 50 deletes.");
    expect(html).toContain('<span class="rounded-control" aria-current="page">30 days</span>');
    expect(html).toContain('<a class="rounded-control" href="/orgs/acme/autonomy?days=7">7 days</a>');
    // The org page links to it for managers only; a member and an outsider are refused and the gateway is not asked.
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).toContain('href="/orgs/acme/autonomy"');
    expect(await (await acme.member.browser.fetch("/orgs/acme")).text()).not.toContain("/autonomy");
    expect((await acme.member.browser.fetch("/orgs/acme/autonomy")).status).toBe(403);
    const outsider = await person(env, "eve@example.com");
    expect((await outsider.browser.fetch("/orgs/acme/autonomy")).status).toBe(403);
    expect(g.asked).toHaveLength(1);
  });

  it("offers 7, 30 and 90 days and nothing else", async () => {
    const g = gateway();
    const env = await setup({ autonomy: g.source });
    const acme = await org(env, "acme");
    for (const q of ["?days=7", "?days=90", "?days=365", "?days=abc", ""]) await acme.owner.browser.fetch(`/orgs/acme/autonomy${q}`);
    expect(g.asked.map((a) => a.days)).toEqual([7, 90, 30, 30, 30]);
    expect([autonomyPeriod("7"), autonomyPeriod("0"), autonomyPeriod(undefined)]).toEqual([7, 30, 30]);
  });

  it("says so plainly when there is nothing, when the gateway cannot answer, and when no meters are connected", async () => {
    const empty = gateway((o, d) => ({ ...reportFixture(o, d), calls: 0, changes: 0, asked: 0, askedPer1000: null, targetedShare: null, compensableShare: null, agents: [] }));
    const env = await setup({ autonomy: empty.source });
    const acme = await org(env, "acme");
    expect(await (await acme.owner.browser.fetch("/orgs/acme/autonomy")).text()).toContain("No agent calls through the gateway in these 30 days.");

    const down = await setup({ autonomy: gateway(() => Promise.reject(new Error("unreachable"))).source });
    const acme2 = await org(down, "acme");
    const res = await acme2.owner.browser.fetch("/orgs/acme/autonomy");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('role="alert"><p>The report is unavailable right now</p>');

    const none = await setup();
    const acme3 = await org(none, "acme");
    expect(await (await acme3.owner.browser.fetch("/orgs/acme/autonomy")).text()).toContain("meters are not connected to this console.");
  });

  it("treats an answer that is not this org's report as unavailable", async () => {
    expect(await readAutonomy(gateway((_o, d) => reportFixture("org_someone_else", d)).source, "org_acme", 30)).toBeUndefined();
    expect(await readAutonomy(gateway(() => ({ calls: "many" })).source, "org_acme", 30)).toBeUndefined();
    expect(await readAutonomy(gateway(() => null).source, "org_acme", 30)).toBeUndefined();
    expect(await readAutonomy(gateway().source, "org_acme", 30)).toEqual(reportFixture("org_acme", 30));
  });

  it("escapes what it shows", async () => {
    const g = gateway((o, d) => ({ ...reportFixture(o, d), agents: [{ ...reportFixture(o, d).agents[0]!, agentId: "<script>x</script>" }] }));
    const env = await setup({ autonomy: g.source });
    const acme = await org(env, "acme");
    const html = await (await acme.owner.browser.fetch("/orgs/acme/autonomy")).text();
    expect(html).not.toContain("<script>x");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
  });
});
