// Local only. The paired Worker exercise in poggle-access uses real receipts.
// These synthetic totals keep the visual checks independent of wall time.
const assert = require("node:assert/strict");
const { withPilotPage } = require("./verify-company.cjs");

let workspace;
function report(user, org, minutes) {
  const at = Date.now();
  const end = Math.floor(at / 60000) * 60000;
  const checked = {
    schema: "poggle.workspace-meters/1",
    org,
    minutes,
    at,
    end,
    matched: 0,
    discrepancies: 0,
    outstanding: 0,
    unobserved: minutes,
    p95DelayMs: null,
    status: "empty",
  };
  if (org !== workspace) return checked;
  if (minutes === 1440) return { ...checked, status: "review", discrepancies: 1, unobserved: 1439 };
  if (minutes === 360) return { ...checked, status: "waiting", outstanding: 1, unobserved: 359 };
  return {
    ...checked,
    status: "matched",
    matched: 57,
    unobserved: 3,
    p95DelayMs: 1110,
    values: {
      calls: 12540,
      errors: 9,
      denied: 2,
      conflicts: 21,
      replays: 8,
      p95UpperMs: 250,
      traffic: { browser: 410, agent: 7850, mcp: 3200, product: 1000, system: 80 },
      signals: {
        planned: 425,
        claims: 380,
        expired: 1,
        blocks: 3,
        submissions: 370,
        autoAccepted: 285,
        reviewAccepted: 43,
        reviewEntries: 58,
        returned: 12,
        invalidated: 2,
        passed: 355,
        failed: 9,
        held: 6,
        matched: 90,
        mismatch: 1,
        incidentsOpened: 3,
        incidentsAcknowledged: 2,
        incidentsResolved: 1,
        incidentsRecovered: 1,
        incidentsStopped: 0,
        effectsVerified: 19,
        effectsRefuted: 1,
        effectsUnknown: 0,
        toolUnknown: 1,
        rolloutHalted: 0,
        deliveryHolds: 0,
        tokens: 1671880,
        cents: 3425,
        missingUsage: 1,
        readerUnknown: 0,
        readerMicros: 14500,
      },
    },
  };
}
async function verify({ mf, issuer, jar, personal, db }) {
  workspace = (await db.prepare("SELECT id FROM organization WHERE slug=?").bind("pilot-workspace").first()).id;
  await withPilotPage({ mf, issuer, jar }, async (page) => {
    const link = (name) => page.getByRole("link", { name, exact: true });
    const capture = async (name) => {
      assert.equal(await page.locator("script").count(), 0);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        0,
        "Page overflow at " + name,
      );
      const leaks = await page
        .locator(".ui-row,.ui-kpi,.ui-vh,.ui-grp,.ui-panel,.ui-facts,.space-picker")
        .evaluateAll((rows) => rows.filter((row) => row.scrollWidth > row.clientWidth + 2).map((row) => row.className));
      assert.deepEqual(leaks, [], "Clipping at " + name + " " + leaks.join());
      if (process.env.HOME_CAPTURE) await page.screenshot({ path: process.env.HOME_CAPTURE + "-health-" + name + ".png" });
    };
    const suppress = async (note) => {
      await page.getByText(note, { exact: true }).waitFor();
      const body = await page.locator("main").innerText();
      for (const text of ["12,540", "$34.25", "Checks passed", "1,671,880"]) assert(!body.includes(text));
    };
    await page.goto(issuer + "/dashboard/products/poggle?org=pilot-workspace");
    await page.getByRole("link", { name: /Poggle health/ }).click();
    await page.getByText("Receipts matched", { exact: true }).waitFor();
    assert((await page.locator("main").innerText()).includes("12,540"));
    const target = new URL(await link("Open Monitoring").getAttribute("href"));
    assert.equal(target.origin, "https://poggle.admetos.si");
    assert.equal(target.searchParams.get("workspace"), workspace);
    assert.equal(target.searchParams.get("next"), "/app/monitor?minutes=60");
    for (const width of [390, 320, 1280]) {
      await page.setViewportSize({ width, height: width === 1280 ? 880 : 766 });
      await capture(width);
      await page.locator("#usage").scrollIntoViewIfNeeded();
      await capture("detail-" + width);
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    await link("6 h").click();
    await suppress("Waiting for receipt confirmation");
    await link("Refresh").click();
    await suppress("Waiting for receipt confirmation");
    await link("24 h").click();
    await suppress("Receipt comparison needs attention");
    await capture("review");
    await page.locator("#space").selectOption(personal.slug);
    await page.getByRole("button", { name: "Switch", exact: true }).click();
    await suppress("No receipts in this period");
    assert.equal(new URL(page.url()).searchParams.get("minutes"), "1440");
    assert.equal(new URL(await link("Open Monitoring").getAttribute("href")).searchParams.get("workspace"), personal.id);
    await page.setViewportSize({ width: 320, height: 730 });
    await capture("personal");
  });
  console.log("PASS Poggle health, receipt states, workspace switch, ranges, refresh and private handoff at three widths");
}
module.exports = { report, verify };
