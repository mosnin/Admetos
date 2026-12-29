// Browser smoke test for the real shell build and loopback Workers. The two
// HTTPS origins are virtual inside the browser. No requests leave loopback.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sdk } from "./browser-sdk.mjs";
import { chromium, firefox, webkit } from "playwright-core";
import { createRequire } from "node:module";

import { as, upload, origin as server } from "./local-client.mjs";
const app = "https://notes.example.test";
const files = "https://files.example.test";
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const ctx = await browser.newContext({ viewport: { width: 1330, height: 900 }, reducedMotion: "reduce" });
ctx.setDefaultTimeout(19000);
if (engine === "chromium") await ctx.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
let scans = 0;
async function check(page, label, selector = ".files-bulk") {
  const panel = page.locator(selector).first();
  await panel.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(250);
  assert.ok(
    await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1),
    label,
  );
  if (engine === "chromium") {
    const issues = await panel.evaluate(async (el) =>
      (
        await window.axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(issues, [], label);
    scans++;
  }
}
const errors = [];
ctx.on("page", (page) => page.on("pageerror", (e) => errors.push(e.message)));
const run = randomUUID().slice(0, 8);
const title = "Field notes " + run + ".md";
const folder = "Feedback " + run;
const csv = "Forecast " + run + ".csv";
const btn = (scope, name) => scope.getByRole("button", { name, exact: true });
const item = (scope, name) => scope.getByRole("menuitem", { name, exact: true });
const input = (scope, label) => scope.getByLabel(label, { exact: true });
const browserPage = async (page, path = "/files") => {
  await page.goto(server + path, { waitUntil: "domcontentloaded" });
  await page.locator(".files-browser").waitFor();
};

const routePicker = async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin === app) {
    if (sdk(url.pathname)) return route.fulfill(sdk(url.pathname));
    return route.fulfill({
      contentType: "text/html",
      body:
        '<!doctype html><button>Choose file</button><output></output><script type="module">' +
        'import { pickFile,pickFiles,pickFolder } from "/sdk.js"; const query=new URLSearchParams(location.search);' +
        'window.addEventListener("message",e=>{if(e.origin==="https://files.example.test" && e.data?.type==="admetos.files.selection")' +
        'document.querySelector("output").dataset.received=String(e.source?.closed===false);});' +
        'document.querySelector("button").onclick=async()=>{document.querySelector("output").textContent=JSON.stringify(' +
        'await ({one:pickFile,many:pickFiles,folder:pickFolder})[query.get("kind")](JSON.parse(query.get("options"))));};</script>',
    });
  }
  if (url.origin === "https://candor.sh" && url.pathname === "/app/evidence/from-files")
    return route.fulfill({ contentType: "text/plain", body: "Evidence form" });
  if (url.origin !== files) return route.abort();
  const headers = { ...request.headers(), "accept-encoding": "identity" };
  if (headers.origin === files) headers.origin = server;
  delete headers.host;
  const response = await ctx.request.fetch(server + url.pathname + url.search, {
    method: request.method(),
    headers,
    data: request.postDataBuffer() ?? undefined,
    maxRedirects: 0,
  });
  await route.fulfill({ response });
  await response.dispose();
};

async function snapshot(page, name) {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
}
try {
  const owner = as("owner");
  const place = await owner.post("/folders", { space: "workspace", parent: null, name: folder });
  const payload = Buffer.from("# Field research");
  const one = await upload(title, payload, { folder: place.id });
  const two = await upload(csv, Buffer.from("A,B\n1,2"), { folder: place.id });
  const three = await upload("Private.pdf", Buffer.from("%PDF-1.4 % sample"), { folder: place.id });
  await ctx.route("https://**/*", routePicker);
  const opener = await ctx.newPage();
  const open = async (kind, options) => {
    const input = { app: "notes", workspace: "org_studio", webOrigin: files, ...options };
    await opener.goto(app + "/?" + new URLSearchParams({ kind, options: JSON.stringify(input) }));
    const ready = opener.waitForEvent("popup");
    await btn(opener, "Choose file").click();
    const popup = await ready;
    await popup.locator(".files-browser").waitFor();
    await popup
      .getByText(/for Notes/)
      .first()
      .waitFor();
    return popup;
  };
  const result = async () => {
    await opener.waitForFunction(() => document.querySelector("output").textContent !== "");
    // Even an intentional cancellation must be delivered by the live window.
    // Falling back to the SDK's closed-window timeout is not a handoff.
    assert.equal(await opener.locator("output").getAttribute("data-received"), "true");
    return JSON.parse(await opener.locator("output").textContent());
  };
  const none = async () => assert.equal(await opener.locator("output").textContent(), "");
  const multi = await open("many", { initialFolder: place.id, rules: { maxFiles: 3, accept: [".md", ".csv"], maxTotalBytes: 50 } });
  await input(multi, "Select " + title).check();
  await input(multi, "Select " + csv).check();
  await input(multi, "Select Private.pdf").check();
  await btn(multi, "Review 2 files").waitFor();
  await check(multi, "matched selection");
  assert.equal(await btn(multi, "Move to trash").count(), 0);
  await multi.setViewportSize({ width: 320, height: 700 });
  await check(multi, "phone subset");
  await btn(multi, "Review 2 files").click();
  await multi
    .getByRole("dialog")
    .getByText(/don’t match/)
    .waitFor();
  assert.equal(await multi.getByRole("dialog").getByText("Private.pdf").count(), 0);
  await none();
  await check(multi, "phone consent", "dialog[open]");
  await multi.setViewportSize({ width: 1100, height: 820 });
  await multi.getByLabel("Follow latest").first().check();
  await snapshot(multi, "multi-picker");
  await btn(multi, "Use files").click();
  const selected = await result();
  assert.equal(selected.files.length, 2);
  assert.deepEqual(selected.files.map((f) => f.tracking).sort(), ["keep", "latest"]);
  assert.equal(selected.failed.length, 0);
  const single = await open("one", { mode: "grant", selected: [one.id] });
  await btn(single, "Review suggestions").click();
  await single.getByRole("combobox", { name: "Access", exact: true }).selectOption("edit");
  await single.getByRole("combobox", { name: "Expires", exact: true }).selectOption("1");
  await none();
  await snapshot(single, "app-grant");
  await btn(single, "Allow access").click();
  const answer = await result();
  assert.equal(answer.id, one.id);
  assert.equal(answer.grant.action, "edit");
  assert.equal(answer.tracking, "latest");
  const grants = await owner.post("/actions", { op: "apps" });
  assert.equal(grants.filter((g) => g.file.id === one.id).length, 1);
  assert.equal(grants.filter((g) => g.file.id === two.id || g.file.id === three.id).length, 0);
  const current = await open("folder", { initialFolder: place.id, rules: { writable: true } });
  await btn(current, "Choose this folder").waitFor();
  await check(current, "current destination", ".files-heading");
  await btn(current, "Choose this folder").click();
  await current.getByRole("dialog").getByText(folder, { exact: true }).waitFor();
  await none();
  await btn(current, "Use folder").click();
  assert.equal((await result()).id, place.id);
  if (process.env.FILES_PICKER_REPEAT === "1") {
    for (let i = 0; i < 6; i++) {
      const other = await open("folder", { initialFolder: place.id, rules: { writable: true } });
      await btn(other, "Choose this folder").click();
      await btn(other, "Use folder").click();
      assert.equal((await result()).id, place.id);
    }
    console.log(engine, "six additional cross-window handoffs returned the expected folder");
  }
  const destination = await open("folder", { rules: { writable: true }, query: folder });
  await input(destination, "Select " + folder).check();
  await check(destination, "destination");
  await btn(destination, "Choose folder").click();
  await none();
  await btn(destination, "Use folder").click();
  const ref = await result();
  assert.equal(ref.id, place.id);
  assert.equal(ref.writable, true);
  const page = await ctx.newPage();
  await browserPage(page);
  await btn(page, "Files settings").click();
  await item(page, "Connected apps").click();
  const entry = page.locator(".files-picker-review section").filter({ hasText: title });
  await btn(entry, "Stop access").click();
  await snapshot(page, "app-revoke");
  await btn(entry, "Revoke access").click();
  await entry.waitFor({ state: "detached" });
  assert.equal((await owner.post("/actions", { op: "apps" })).filter((g) => g.file.id === one.id).length, 0);
  // Policy can change between review and confirmation. A reference must
  // return neither a name nor a grant even for the owner of the source.
  const denied = await open("one", { initialFolder: place.id, mode: "reference" });
  await input(denied, "Select " + csv).check();
  await btn(denied, "Choose file").click();
  await denied.getByLabel("Follow latest").check();
  await owner.post("/actions", { op: "delivery", id: two.id, set: { actions: ["download"], scope: "readers", revision: 0 } });
  await btn(denied, "Use file").click();
  await denied
    .getByRole("dialog")
    .getByRole("alert")
    .filter({ hasText: /permission/ })
    .waitFor();
  await none();
  await btn(denied.getByRole("dialog"), "Cancel").click();
  // The receiving SDK closes the picker on receipt. Firefox can report
  // the close before acknowledging the click to Playwright.
  const closed = denied.waitForEvent("close");
  await btn(denied, "Cancel").click().catch((error) => {
    if (!denied.isClosed() || !/has been closed/.test(error.message)) throw error;
  });
  await closed;
  assert.equal(await result(), null);
  const candor = await ctx.newPage(),
    state = randomUUID();
  await candor.goto(
    files +
      "/files?" +
      new URLSearchParams({
        workspace: "org_studio",
        pick: "copy",
        app: "candor",
        origin: "https://candor.sh",
        request: state,
        handoff: "candor-evidence",
        folder: place.id,
      }),
  );
  await candor.getByText("Choose a file for Candor").waitFor();
  await input(candor, "Select " + csv).check();
  await input(candor, "Select " + title).check();
  assert.equal(await input(candor, "Select " + csv).isChecked(), false);
  assert.equal(await input(candor, "Select all").count(), 0);
  await btn(candor, title).press("Delete");
  assert.ok(await input(candor, "Select " + title).isChecked());
  await check(candor, "single");
  await candor.setViewportSize({ width: 320, height: 720 });
  await check(candor, "single phone");
  await candor.evaluate(() => {
    document.documentElement.classList.add("dark");
  });
  await check(candor, "single phone dark");
  await btn(candor, "Choose file").click();
  await btn(candor, "Send copy").click();
  await candor.waitForURL("https://candor.sh/app/evidence/from-files?*");
  const receipt = new URL(candor.url()).searchParams;
  assert.equal(receipt.get("state"), state);
  assert.notEqual(receipt.get("id"), one.id);
  const independent = await owner.get("/files/" + receipt.get("id"));
  assert.equal(independent.item.app, "candor");
  assert.equal(receipt.get("version"), independent.item.versionId);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    scans,
    "accessibility checks. Multi-select, file type filters, pin/latest, direct grant, verified writable folder and revocation passed",
  );
} catch (e) {
  console.error(e);
  const last = ctx.pages().at(-1);
  if (last && !last.isClosed()) {
    console.error((await last.locator("body").innerText()).slice(-860));
    await snapshot(last, "picker-failure");
  }
  if (errors.length) console.error(errors.slice(-3));
  process.exitCode = 1;
} finally {
  await browser.close();
}
