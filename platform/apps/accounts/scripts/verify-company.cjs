// Isolated browser -> actual bundled Accounts Worker -> local D1. No network.
// Called from verify-signup after a fresh test session and Poggle snapshot exist.
const { chromium } = require("playwright");

const assert = require("node:assert/strict");
async function withPilotPage({mf, issuer, jar}, test) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.context().addCookies(
      [...jar]
        .filter(([, value]) => value)
        .map(([name, value]) => ({
          url: issuer,
          name,
          value,
          secure: true,
          httpOnly: true,
        })),
    );
    await page.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== issuer) {
        errors.push("Unexpected external request");
        return route.abort();
      }
      const headers = await req.allHeaders();
      headers["x-test-home"] = "true";
      const res = await mf.dispatchFetch(req.url(), {
        method: req.method(),
        headers,
        redirect: "manual",
        body: req.postData() ?? undefined,
      });
      const out = Object.fromEntries(res.headers);
      delete out["content-length"];
      delete out["content-encoding"];
      return route.fulfill({
        status: res.status,
        headers: out,
        body: Buffer.from(await res.arrayBuffer()),
      });
    });
    await test(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

module.exports = async function verifyCompany({mf,issuer,jar,personal}) {
  await withPilotPage({mf,issuer,jar}, async (page) => {
    await page.goto(
      issuer + "/dashboard?org=" + encodeURIComponent(personal.slug),
    );
    await page.getByLabel("Account activity").waitFor();
    await page.getByText("Poggle Spaces", {exact:true}).waitFor();
    await page.getByLabel("Account activity").selectOption("Failed attempts");
    await page.getByLabel("Account activity").selectOption("Sign-ins");
    if (process.env.HOME_CAPTURE) {
      await page.screenshot({path:process.env.HOME_CAPTURE + "-mobile.png"});
      await page.setViewportSize({width:1366,height:900});
      await page.screenshot({path:process.env.HOME_CAPTURE + "-wide.png"});
      await page.setViewportSize({width:390,height:844});
    }
    assert.equal(await page.getByText("Paper scout").count(), 0);
    assert.equal(await page.getByText("Example plan").count(), 0);
    await page.getByRole("button", { name: /Registered agents/ }).click();
    await page.getByRole("heading", {name:"Agents",exact:true}).waitFor();
    await page.getByRole("button", { name: "Evaluations" }).click();
    await page.getByText("Evaluation service unavailable.").waitFor();
    await page.getByRole("button", { name: "More" }).click();
    await page
      .getByRole("button", { name: "Integrations", exact: true })
      .click();
    await page.getByText("Integration setup unavailable.").waitFor();
    await page.getByRole("button", { name: "More" }).click();
    await page
      .getByRole("button", { name: "Usage & billing", exact: true })
      .click();
    await page.getByText("Billing unavailable.").waitFor();
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("button", { name: /Workspace/ }).click();
    await page.getByRole("dialog").getByText("Pilot Workspace").click();
    await page.getByText("Cloud activity", {exact:true}).waitFor();
    assert.equal(await page.getByLabel("Account activity").count(),0);
    assert.equal(await page.getByText("Poggle Spaces").count(),0);
    assert.equal(
      new URL(page.url()).searchParams.get("org"),
      "pilot-workspace",
    );
    assert.equal(await page.getByText("Example plan").count(), 0);
    console.log(
      "PASS signed-in Worker, D1 separation, no sample fallback, unconfigured states and switching",
    );
  });
};
module.exports.withPilotPage = withPilotPage;
