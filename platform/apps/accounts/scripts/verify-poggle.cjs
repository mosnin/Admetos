// Optional companion to verify-signup.cjs. All DNS and HTTP replies come
// from the test process. The only client created lives in local Miniflare D1.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

module.exports = function localReview(file, fingerprint) {
  const origin = "https://poggle.admetos.si";
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(manifest.homepage, origin);
  assert.match(fingerprint, /^[0-9a-f]{64}$/, "Set POGGLE_MANIFEST_PIN from the reviewed Poggle kit");
  const route = "/operator/apps";
  const check = route + "?product=poggle&pin=" + fingerprint;
  let reads = 0;
  let blocked = 0;

  const outboundService = async (request) => {
    const url = new URL(request.url);
    if (request.method === "GET" && !request.headers.has("cookie") && !request.headers.has("authorization")) {
      if (url.origin === "https://cloudflare-dns.com" && url.pathname === "/dns-query" &&
        url.searchParams.get("name") === "poggle.admetos.si") {
        const records = url.searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.216.34" }] : [];
        return Response.json({ Status: 0, Answer: records });
      }
      if (url.href === origin + "/.well-known/admetos-app.json") {
        reads++;
        return Response.json(manifest, { headers: { "x-poggle-manifest-sha256": fingerprint } });
      }
    }
    blocked++;
    return new Response("External traffic disabled", { status: 503 });
  };
  async function unauthorized(request) {
    const page = await request(check);
    assert([403,404].includes(page.status), "Unprivileged user saw registration setup");
    assert.equal(reads, 0);
  }
  async function verifyBrowser(ctx) {
    const { withPilotPage } = require("./verify-company.cjs");
    await withPilotPage(ctx, async (page) => {
      const capture = async (label) => {
        const [width, scroll] = await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]);
        assert.equal(width, scroll, "Service page overflow");
        // Never capture the issuance page or any credential.
        assert.equal(await page.locator("#client-secret").count(), 0);
        if (process.env.HOME_CAPTURE)
          await page.screenshot({ path: process.env.HOME_CAPTURE + "-operator-" + label + ".png" });
      };
      const open = ctx.issuer + check;
      await page.goto(open);
      const review = page.getByRole("button", { name: "Review live manifest" });
      await review.waitFor();
      assert.equal(await page.locator("#manifest-fingerprint").textContent(), fingerprint);
      await capture("start");
      await review.click();
      const register = page.getByRole("button", { name: "Register Poggle" });
      await register.waitFor();
      await capture("review");
      await page.setViewportSize({ width: 1280, height: 891 });
      await capture("review-wide");
      await page.getByRole("checkbox").check();
      await register.scrollIntoViewIfNeeded();
      await capture("confirm");
      await page.setViewportSize({ width: 320, height: 719 });
      await register.scrollIntoViewIfNeeded();
      await capture("confirm-narrow");
      await register.click();
      await page.locator("#client-secret").waitFor();
      assert.equal(await page.locator("script").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
      await page.goto(open);
      await review.click();
      await page.getByText(/matches the manifest/).first().waitFor();
      await capture("return");
      assert.equal(await page.getByRole("checkbox").count(), 0);
      console.log("PASS local operator forms at 320, 390 and 1280 CSS pixels");
    });
  }
  async function verify(request, db, browser) {
    // Compare counts, never select a credential or print a result page.
    const clients = () => db.prepare("SELECT COUNT(*) AS n FROM oauthClient WHERE softwareId = 'poggle' AND applicationType = 'web'").first("n");
    const installs = () => db.prepare("SELECT COUNT(*) AS n FROM appInstallation WHERE appId = 'poggle'").first("n");
    assert.equal(await clients(), 0);
    assert.equal(await installs(), 0);
    const setup = await request(check);
    assert.equal(setup.status, 200);
    assert(setup.body.includes("Review live manifest") && setup.body.includes(fingerprint));
    assert.equal(reads, 0);
    const review = () => request(route + "/review", { guided: "poggle", pin: fingerprint }, setup);
    const draft = await review();
    assert.equal(draft.status, 200);
    assert.equal(reads, 1);
    assert.equal(await clients(), 0);
    const fields = Object.fromEntries(Array.from(
      draft.body.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g),
      (match) => [match[1], match[2]],
    ));
    assert.equal(fields.pin, fingerprint);
    assert(fields.approval && !fields.manifest && !fields.rotate);
    const apply = () => request(route, { ...fields, confirmed: "yes" }, draft);
    if (browser) {
      // The pending form must go stale when the browser confirms instead.
      await verifyBrowser(browser);
      assert.equal(reads, 4);
    } else {
      const done = await apply();
      assert.equal(done.status, 200);
      assert(!done.body.includes("<script"));
      assert(done.body.includes('id="client-secret"'));
      assert.equal(reads, 2);
    }
    assert.equal((await apply()).status, 409);
    const confirmed = await review();
    assert(confirmed.status === 200 && confirmed.body.includes("matches the manifest"));
    assert(!confirmed.body.includes('id="client-secret"'));
    assert.equal(await clients(), 1);
    assert.equal(await installs(), 0);
    assert.equal(blocked, 0, "Unexpected local request outside Poggle manifest discovery");
    console.log("PASS Poggle compiled registration, confirmation, replay hold and installation separation");
  }
  return { outboundService, unauthorized, verify };
};
