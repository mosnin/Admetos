// Exercise the actual bundled Worker with a reviewed Scalar release.
// The test owns DNS, the public document, local D1 and delivery capture.
// Never persist a result page, a credential, an approval or session state.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");

module.exports = function scalarRelease(file, pin) {
  const bytes = readFileSync(file);
  const json = JSON.parse(bytes);
  const production = "https://www.tryscalar.xyz";
  const preview = "https://scalar-sales-preview.vercel.app";
  const origin = json.homepage;
  assert([production, preview].includes(origin) && json.id === "scalar");
  assert(pin && pin === "sha256:" + createHash("sha256").update(bytes).digest("hex"), "Pass the exact reviewed Scalar manifest digest");
  const issuer = origin === preview ? "https://accounts.scalar-lab.example" : "https://admetos.si";
  const route = "/operator/scalar";
  const entry = route + "?release=" + encodeURIComponent(pin);
  let reads = 0;
  let blocked = 0;
  let drift = false;

  async function outboundService(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && !request.headers.has("authorization") && !request.headers.has("cookie")) {
      if (url.origin === "https://cloudflare-dns.com" && url.pathname === "/dns-query" &&
        url.searchParams.get("name") === new URL(origin).hostname) {
        const Answer = url.searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.216.34" }] : [];
        return Response.json({ Status: 0, Answer });
      }
      if (url.href === origin + "/.well-known/admetos-app.json") {
        reads++;
        return new Response(drift ? Buffer.concat([bytes, Buffer.from(" ")]) : bytes, {
          headers: { "content-type": "application/json" },
        });
      }
    }
    blocked++;
    return new Response("External traffic disabled", { status: 503 });
  }

  async function unauthorized(request) {
    assert([403, 404].includes((await request(entry)).status));
    assert.equal(reads, 0);
  }

  async function verifyBrowser(ctx) {
    const { withPilotPage } = require("./verify-company.cjs");
    const { existsSync } = require("node:fs");
    const { join } = require("node:path");
    await withPilotPage(ctx, async (page) => {
      // Miniflare dispatches requests to the Worker. Serve its checked-in
      // local styles, scripts and fonts like the static assets binding.
      await page.route(issuer + "/brand-mark-96.png", route =>
        route.fulfill({ path: join(__dirname, "../public/brand-mark-96.png") }));
      await page.route(issuer + "/assets/**", async route => {
        const { pathname } = new URL(route.request().url());
        const file = join(__dirname, "../public", pathname);
        if (/^\/assets\/[a-zA-Z0-9_/-]+\.(css|js|woff2|png)$/.test(pathname) && existsSync(file))
          return route.fulfill({ path: file });
        return route.fallback();
      });
      const capture = async (name, width, height) => {
        await page.setViewportSize({ width, height });
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(Array.from(document.images, image => image.decode()));
        });
        // No screenshot of the credentials page. No tracing or recording.
        assert.equal(await page.locator("#client-secret, #client-id").count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0,
          "Horizontal overflow in " + name);
        if (process.env.HOME_CAPTURE)
          await page.screenshot({ path: process.env.HOME_CAPTURE + "-scalar-" + name + ".png", animations: "disabled" });
      };
      await page.goto(issuer + entry);
      const check = page.getByRole("button", { name: "Check release" });
      const confirm = page.getByRole("button", { name: "Register Scalar" });
      await check.waitFor();
      assert.equal(await page.getByLabel("Manifest digest").inputValue(), pin);
      await capture("start", 390, 844);
      await capture("target", 1280, 860);
      await check.click();
      await confirm.waitFor();
      await capture("review", 1280, 860);
      await capture("review-mobile", 320, 760);
      const effects = page.locator("#scalar-tools details");
      assert.equal(await effects.count(), new Set(json.mcp.tools.map(t => t.effect)).size);
      for (const group of await effects.all()) {
        const summary = group.locator("summary");
        await summary.evaluate(el => el.scrollIntoView({ block: "center" }));
        await summary.click();
        const rows = group.locator("li");
        await rows.first().waitFor({ state: "visible" });
        assert(await group.evaluate(el => el.open));
        await rows.first().evaluate(el => el.scrollIntoView({ block: "center" }));
        if ((await summary.textContent()).includes("External")) await capture("external", 320, 760);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
        await summary.click();
      }
      await page.getByRole("checkbox").check();
      await confirm.scrollIntoViewIfNeeded();
      await capture("confirm", 320, 760);
      await confirm.click();
      await page.locator("#client-secret").waitFor();
      assert.equal(await page.locator("script").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
      await page.goto(issuer + entry);
      await check.click();
      await page.getByText("Registration matches this release.").waitFor();
      assert.equal(await page.getByRole("checkbox").count(), 0);
      await capture("current", 390, 844);
      console.log("PASS local Scalar release review at 320, 390 and 1280 CSS pixels");
    });
  }

  async function verify(request, db, browser) {
    const clients = () => db.prepare("select count(*) as n from oauthClient where softwareId='scalar' and applicationType='web'").first("n");
    const installs = () => db.prepare("select count(*) as n from appInstallation where appId='scalar'").first("n");
    const org = await db.prepare("select id from organization where slug='pilot-workspace'").first("id");
    assert(org);
    assert.equal(await clients(), 0);
    assert.equal(await installs(), 0);
    const setup = await request(entry);
    assert.equal(setup.status, 200);
    assert(setup.body.includes("Check release") && setup.body.includes(pin));
    assert.equal(reads, 0);
    const review = () => request(route + "/review", { scalarPin: pin }, setup);
    const draft = await review();
    assert.equal(draft.status, 200);
    assert.equal(reads, 1);
    assert.equal(await clients(), 0);
    for (const tool of json.mcp.tools) assert(draft.body.includes(tool.name), "Missing MCP declaration");
    const fields = Object.fromEntries(Array.from(
      draft.body.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g),
      m => [m[1], m[2]],
    ));
    assert(fields.approval && fields.scalarPin === pin && !fields.rotate && !fields.manifest);
    const apply = () => request("/operator/apps", { ...fields, confirmed: "yes" }, draft);
    drift = true;
    assert.equal((await apply()).status, 409);
    assert.equal(await clients(), 0);
    drift = false;
    if (browser) {
      await verifyBrowser(browser);
    } else {
      const done = await apply();
      assert.equal(done.status, 200);
      assert(done.body.includes('id="client-secret"'));
    }
    assert.equal((await apply()).status, 409);
    const again = await review();
    assert.equal(again.status, 200);
    assert(again.body.includes("Registration matches this release.") && !again.body.includes('id="client-secret"'));
    assert.equal(await clients(), 1);
    assert.equal(await installs(), 0);

    const page = "/dashboard/products/scalar?org=pilot-workspace";
    const start = origin + "/api/auth/admetos/login?org_hint=" + org + "&amp;redirect_url=";
    assert(!(await request(page)).body.includes(start));
    const access = await request("/install?app=scalar&org=pilot-workspace");
    assert.equal(access.status, 200);
    assert.equal((await request("/install", { app: "scalar", organizationId: org }, access)).status, 303);
    assert.equal(await installs(), 1);
    const installed = await request(page);
    assert(installed.body.includes(start + "%2Fsales"));
    assert(installed.body.includes(start + "%2Fsettings%3Ftab%3Dagent"));
    assert(!installed.body.includes((origin === production ? preview : production) + "/api/auth/"));
    assert(!(await request("/dashboard/products/scalar")).body.includes(start));
    assert(installed.body.includes("https://docs.admetos.si/scalar/install"));
    assert.equal(blocked, 0, "Unexpected network request during Scalar release review");
    console.log("PASS Scalar registration, drift, repeat, separate workspace approval and launch", {
      preview: origin === preview, tools: json.mcp.tools.length, reads,
    });
  }
  return { issuer, bindings: origin === preview ? { SCALAR_PREVIEW_ISSUER: issuer } : {},
    outboundService, unauthorized, verify };
};
