// Only the loopback fixture. All pages use one storage partition so user,
// workspace and session isolation are tested independently of the browser.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const owner = as("owner");
const tag = randomUUID().slice(0, 7);
const context = await browser.newContext({ viewport: { width: 1370, height: 950 }, reducedMotion: "reduce" });
const errors = [];
context.on("weberror", (e) => errors.push(e.error().name));
context.setDefaultTimeout(18000);
const button = (page, name) => page.getByRole("button", { name, exact: true });
const bar = (page) => page.getByRole("region", { name: "Clipboard" });
const folder = (label) => owner.post("/folders", { space: "private", name: label + " " + tag });
const listing = async (dest) => (await owner.get("?folder=" + dest.id)).items;
const go = async (p, dest) => {
  await p.goto(origin + "/files?space=private" + (dest ? "&folder=" + dest.id : ""));
  await p.getByRole("heading", { name: dest?.name ?? "Only me", exact: true }).waitFor();
};
async function open(dest, headers = {}) {
  const page = await context.newPage();
  await page.setExtraHTTPHeaders(headers);
  await go(page, dest);
  return page;
}
const shot = async (page, label) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/tab-" + engine + "-" + label + ".png", animations: "disabled" });
};
const review = async (page, label) => {
  const dialog = page.getByRole("dialog");
  await button(dialog, label).click();
  await button(dialog, "Done").waitFor();
  await dialog
    .getByText(/completed/)
    .first()
    .waitFor();
  await button(dialog, "Done").click();
  await dialog.waitFor({ state: "hidden" });
};
let step = "source";
try {
  const source = await folder("Studio");
  const target = await folder("Layout");
  const other = await folder("Review");
  const item = async (label) =>
    upload(label + " " + tag + ".txt", Buffer.from("Internal note " + tag), { space: "private", folder: source.id });
  const first = await item("Waterline");
  const last = await item("Tide");
  const receipts = [];
  await context.addInitScript(() => {
    const original = BroadcastChannel.prototype.postMessage;
    window.fileEvents = [];
    BroadcastChannel.prototype.postMessage = function (data) {
      if (this.name.startsWith("admetos-files-clipboard-")) window.fileEvents.push(data);
      return original.call(this, data);
    };
  });
  const a = await open(source);
  const b = await open(target);
  const otherSession = await open(source, { "x-fixture-session": "second" });
  const teammate = await open(null, { "x-fixture-person": "member" });
  a.on("response", async (r) => {
    if (r.url().endsWith("/drive/selection") && r.ok() && r.request().postDataJSON().op === "clipboard")
      receipts.push((await r.json()).clipboard);
  });
  const select = async (file, cut = false) => {
    const pending = a.waitForResponse((r) => r.url().endsWith("/drive/selection") && r.request().postDataJSON().op === "clipboard");
    await a.bringToFront();
    await a.getByRole("checkbox", { name: "Select " + file.name, exact: true }).check();
    await button(a, file.name).focus();
    await a.keyboard.press(cut ? "Control+x" : "Control+c");
    assert.equal((await pending).status(), 200);
    await bar(a).getByText(new RegExp(file.name)).waitFor();
    await a.getByRole("checkbox", { name: "Select " + file.name, exact: true }).uncheck();
  };
  const received = async (page, cut = false) => {
    await bar(page)
      .getByText(cut ? /Cut in another tab/ : /Copied in another tab/)
      .waitFor();
    await button(page, "Paste here").waitFor();
  };
  step = "copy across tabs";
  await select(first);
  await received(b);
  assert(!(await bar(b).textContent()).includes(first.name));
  assert.equal(await bar(otherSession).count(), 0);
  assert.equal(await bar(teammate).count(), 0);
  assert.equal(receipts.length, 1);
  await bar(a)
    .getByText(/Other tabs until/)
    .waitFor();
  const events = JSON.stringify(await a.evaluate(() => window.fileEvents));
  assert(events.includes(receipts[0].ticket));
  for (const value of [first.id, first.name, first.versionId, source.id, "Internal note"]) assert(!events.includes(value));
  const late = await open(other);
  await received(late);
  await late.setViewportSize({ width: 360, height: 760 });
  assert(await late.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot(late, "phone");
  await b.bringToFront();
  await shot(b, "received");
  await b.keyboard.press("Control+v");
  const dialog = b.getByRole("dialog");
  await dialog.getByText(first.name, { exact: true }).first().waitFor();
  assert((await dialog.innerText()).includes(target.name));
  assert.equal((await listing(target)).length, 0);
  await shot(b, "review");
  await review(b, "Copy 1");
  const copies = await listing(target);
  assert.equal(copies.length, 1);
  assert.notEqual(copies[0].id, first.id);
  assert.equal(await (await owner.request("/files/" + copies[0].id + "/content")).text(), "Internal note " + tag);
  await button(b, "Clear clipboard").click();
  await bar(a).waitFor({ state: "hidden" });
  await bar(late).waitFor({ state: "hidden" });
  step = "shortcut";
  await select(first);
  await received(late);
  await button(late, "Paste as shortcut").click();
  await review(late, "Add shortcuts 1");
  assert.equal((await listing(other)).length, 0);
  step = "cut";
  await select(last, true);
  await received(b, true);
  await button(b, "Paste here").click();
  await review(b, "Move 1");
  assert((await listing(target)).some((f) => f.id === last.id));
  await bar(a).waitFor({ state: "hidden" });
  await bar(late).waitFor({ state: "hidden" });
  await button(a, last.name).waitFor({ state: "hidden" });
  step = "stale revision";
  await select(first);
  await received(b);
  await upload(first.name, Buffer.from("second"), { replace: first.id, baseVersionId: first.versionId });
  await button(b, "Paste here").click();
  await bar(b)
    .getByRole("alert")
    .filter({ hasText: /selection changed/ })
    .waitFor();
  assert.equal(await dialog.count(), 0);
  await shot(b, "changed");
  await button(b, "Clear clipboard").click();
  await bar(a).waitFor({ state: "hidden" });
  step = "pending paste";
  const third = await item("Sand");
  await go(a, source);
  await select(third);
  await received(b);
  const started = Promise.withResolvers();
  const deadline = setTimeout(() => started.reject(Error("Paste request did not reach the server")), 20000);
  deadline.unref();
  const proceed = Promise.withResolvers();
  await b.route("**/api/drive/selection", async (route) => {
    if (route.request().postDataJSON().op !== "paste") return route.continue();
    const res = await route.fetch();
    started.resolve();
    await proceed.promise;
    await route.fulfill({ response: res });
  });
  const response = b.waitForResponse((r) => r.url().endsWith("/drive/selection"));
  await button(b, "Paste here").click();
  await started.promise.finally(() => clearTimeout(deadline));
  await button(a, "Clear clipboard").click();
  await bar(b).waitFor({ state: "hidden" });
  proceed.resolve();
  await response;
  await b.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await dialog.count(), 0);
  assert.equal((await listing(target)).length, 2);
  step = "grant withdrawn before paste";
  const member = as("member");
  const grant = (await owner.post("/items/" + third.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" })).share;
  const memberFolder = await member.post("/folders", { name: "Personal " + tag, space: "private" });
  const destination = await open(memberFolder, { "x-fixture-person": "member" });
  await teammate.goto(origin + "/files?view=shared");
  await teammate.getByRole("checkbox", { name: "Select " + third.name, exact: true }).check();
  await button(teammate, third.name).focus();
  await teammate.keyboard.press("Control+c");
  await received(destination);
  assert.equal(await bar(a).count(), 0);
  await owner.post("/shares/" + grant.id + "/revoke", {});
  await button(destination, "Paste here").click();
  await bar(destination)
    .getByRole("alert")
    .filter({ hasText: /selection changed/ })
    .waitFor();
  assert.equal(await destination.getByRole("dialog").count(), 0);
  assert(!(await destination.locator("body").innerText()).includes(third.name));
  assert.equal((await member.get("?folder=" + memberFolder.id)).items.length, 0);
  await button(destination, "Clear clipboard").click();
  await bar(teammate).waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "sealed clipboard, identical origin with different user and sign-in, later tab, keyboard copy, mobile shortcut, cut, grant withdrawn before paste, stale version and cancellation passed",
  );
} catch (error) {
  console.log("Failed during", step);
  for (const [i, page] of context.pages().entries()) await shot(page, "failure" + i).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
