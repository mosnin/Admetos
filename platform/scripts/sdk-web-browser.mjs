// Optional test for an installed starter. Every HTTPS reply comes from memory.
// Only synthetic identities, a fresh offline browser and a test-only issuer.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const dir = resolve(process.argv[2]);
const require = createRequire(join(dir, "package.json"));
const local = path => {
  const file = require.resolve(path);
  assert(file.startsWith(dir + sep), "Use a self-contained installation");
  return import(pathToFileURL(file).href);
};
const { memoryStore } = await local("@admetos/sdk/storage");
const { notes } = await local("./dist/contract.js");
const { registry } = await local("./dist/server.js");
const { localWebsite } = await local("./dist/local-web.js");
const origin = new URL(notes.manifest.homepage).origin;
const root = origin + "/";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
const checks = [];
try {
  for (const width of [1280, 390]) {
    const store = memoryStore();
    const { fixture, site } = await localWebsite(store);
    const { subject, org } = fixture.person;
    store.transaction(tx => {
      registry.install(tx, { orgId: org.id, accountsId: "ins_example", scopes: ["context:read"], expectedRevision: 0 });
      assert(registry.enroll(tx, { orgId: org.id, userId: subject, role: org.role }));
    });
    const page = await browser.newPage({ viewport: { width, height: 900 }, offline: true, serviceWorkers: "block" });
    page.setDefaultTimeout(20_000);
    const posts = [], errors = [];
    page.on("pageerror", () => errors.push("script"));
    page.on("console", e => { if (e.type() === "error") errors.push("console"); });
    if (process.env.AXE_FILE) await page.addInitScript({ path: resolve(process.env.AXE_FILE) });

    await page.route("**/*", async route => {
      const incoming = route.request();
      const url = new URL(incoming.url());
      if (url.origin === fixture.options.issuer && url.pathname === "/oauth2/authorize") {
        const callback = fixture.authorize(url.href).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
        return route.fulfill({ status: 200, contentType: "text/html", headers: { "referrer-policy": "no-referrer" },
          body: `<!doctype html><title>Test issuer</title><a href="${callback}">Allow sign-in</a>` });
      }
      if (url.origin !== origin) {
        errors.push("unexpected origin");
        return route.abort();
      }
      const method = incoming.method();
      const headers = await incoming.allHeaders();
      if (method === "POST") {
        assert.equal(headers.origin, origin);
        posts.push(url.pathname);
      }
      const response = await site.fetch(new Request(url, { method, headers, body: incoming.postDataBuffer() }));
      const outgoing = Object.fromEntries(response.headers);
      // Playwright expands LF-delimited Set-Cookie into separate response fields.
      if (outgoing["set-cookie"]) outgoing["set-cookie"] = response.headers.getSetCookie().join("\n");
      return route.fulfill({ status: response.status, headers: outgoing, body: await response.text() });
    });

    const press = name => page.getByRole("button", { name }).click();
    const saved = page.getByRole("radio", { name: "Compact" });
    async function inspect(state) {
      assert.equal(page.url(), root);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.equal(await page.evaluate(() => document.cookie.length), 0);
      if (process.env.AXE_FILE) {
        const faults = await page.evaluate(async () => (await window.axe.run(document)).violations.map(v => v.id));
        assert.deepEqual(faults, []);
      }
      if (process.argv[3]) await page.screenshot({ fullPage: true, path: join(process.argv[3], `${state}-${width}.png`) });
    }
    async function signIn() {
      await press("Continue with Admetos");
      await page.getByRole("link", { name: "Allow sign-in" }).click();
      await saved.waitFor();
      assert.equal(page.url(), root);
      const cookies = await page.context().cookies(root);
      assert.equal(cookies.length, 1);
      const [cookie] = cookies;
      assert(cookie.httpOnly && cookie.secure && cookie.sameSite === "Lax" && cookie.path === "/");
    }

    await page.goto(root);
    await inspect("login");
    await signIn();
    await inspect("preference");
    await saved.check();
    await press("Save preference");
    // Checking a radio only changes its control. Wait for the server-rendered
    // preview before reloading the new page after the POST and redirect.
    await page.locator("figure.compact").waitFor();
    await page.waitForLoadState("load");
    await page.reload();
    assert(await saved.isChecked());
    const firstExit = page.getByRole("button", { name: /^Sign out of / });
    await firstExit.click();
    await page.getByRole("button", { name: "Continue with Admetos" }).waitFor();
    assert.equal((await page.context().cookies(root)).length, 0);
    await signIn();
    assert(await saved.isChecked());
    const notice = await fixture.logout();
    assert.equal((await site.fetch(notice)).status, 200);
    await page.reload();
    await page.getByRole("button", { name: "Continue with Admetos" }).waitFor();
    assert.deepEqual(posts, ["/sign-in", "/layout", "/sign-out", "/sign-in"]);
    assert.deepEqual(errors, []);
    checks.push({ width, signedIn: 2, persisted: true, localLogout: true, backchannel: true, axe: !!process.env.AXE_FILE });
    await page.close();
  }
  console.log(JSON.stringify({ webBrowserVersion: 1, chromium: browser.version(), checks }, null, 2));
} finally { await browser.close(); }
