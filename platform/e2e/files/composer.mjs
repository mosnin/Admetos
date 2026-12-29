// The conversation service is pending in Web. Emulate ONLY that host port,
// and send no messages off-device. Files, identity and storage are real
// local Workers plus their D1 and R2 bindings.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const host = "agt_writer01",
  person = as("owner"),
  token = randomUUID().slice(0, 8);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1366, height: 910 }, reducedMotion: "reduce" });
const dist = process.env.FILES_HOST_BUILD;
assert(dist, "Build the isolated files-test host first");
await page.route(origin + "/chat/" + host, (r) => r.fulfill({ path: join(dist, "index.html") }));
await page.route(origin + "/assets/**", (r) => {
  const path = new URL(r.request().url()).pathname;
  return /^\/assets\/[\w.-]+$/.test(path) ? r.fulfill({ path: join(dist, path) }) : r.abort();
});
const issues = [];
page.on("pageerror", (e) => issues.push(e.message));
page.setDefaultTimeout(8500);
const btn = (name) => page.getByRole("button", { name, exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
let refuse = true;
const messages = [{ id: "msg_01", from: "agent", text: "Here is your draft for the project review.", at: new Date().toISOString() }];
const agent = {
  id: host,
  name: "Writer",
  home: { kind: "govern", app: "govern", label: "Govern" },
  mode: "on_demand",
  state: "idle",
  doing: null,
  focus: null,
  lastActiveAt: null,
  owner: null,
  spendMicros: 0,
  budgetMicros: null,
  callsToday: 0,
  asked30d: 0,
  scorecard: null,
  mandates: 1,
};
await page.route(origin + "/api/agents/" + host, (r) => r.fulfill({ json: { agent, runs: [], mandates: [], connections: [] } }));
await page.route(origin + "/api/chat/" + host, async (r) => {
  if (r.request().method() === "POST") {
    if (refuse) return r.fulfill({ status: 503, json: { error: "unavailable" } });
    messages.push({ id: "msg_" + messages.length, from: "person", text: r.request().postDataJSON().text, at: new Date().toISOString() });
  }
  await r.fulfill({ json: messages });
});
try {
  const name = "Roadmap " + token + ".md";
  const doc = await upload(name, Buffer.from("Draft one"), { space: "private" });
  const grants = async (id = doc.id) => (await person.get("/files/" + id)).shares.filter((s) => s.ref === host);
  await page.goto(origin + "/chat/" + host);
  await btn("Choose from Files").click();
  const device = "Sketch " + token + ".txt";
  const stored = page.waitForResponse((r) => r.url().endsWith("/complete") && r.request().method() === "POST");
  await page
    .locator('input[aria-label="Choose files on device"]')
    .setInputFiles({ name: device, mimeType: "text/plain", buffer: Buffer.from("Initial sketch.") });
  await btn("Upload privately").click();
  const staged = await (await stored).json();
  await btn("Select 1 upload").click();
  assert.equal(messages.length, 1);
  assert.equal((await grants(staged.id)).length, 0);
  await btn("Attach 1 file").click();
  const tray = page.getByRole("complementary", { name: "Uploads" });
  assert.equal(await tray.count(), 0);
  // An unrelated upload is still visible after dismissing its picker.
  await btn("Choose from Files").click();
  await page
    .locator('input[aria-label="Choose files on device"]')
    .setInputFiles({ name: "Background " + device, mimeType: "text/plain", buffer: Buffer.from("More.") });
  await btn("Upload privately").click();
  await btn("Select 1 upload").waitFor();
  await btn("Back").click();
  await page.getByRole("dialog", { name: "Choose from Files" }).getByRole("button", { name: "Cancel", exact: true }).click();
  await tray.getByText("Background " + device, { exact: true }).waitFor();
  await page.getByLabel("Message", { exact: true }).fill("Review this sketch.");
  const withinPage = () =>
    tray.evaluate((el) => {
      const t = el.getBoundingClientRect(),
        m = document.querySelector(".chat-composer").getBoundingClientRect();
      const prev = document.querySelector(".chat-msgs").getBoundingClientRect();
      return t.bottom <= m.top + 1 && t.top >= prev.bottom - 1 && t.left >= 0 && t.right <= innerWidth + 1;
    });
  assert(await withinPage());
  await snap("composer-background");
  await btn("Send").click();
  const plan = page.getByRole("dialog", { name: "Check access" });
  await plan.getByLabel("Access for " + device).waitFor();
  await plan.getByRole("button", { name: "Cancel", exact: true }).click();
  await btn("Remove " + device).click();
  await page.setViewportSize({ width: 365, height: 755 });
  await btn("Send").click({ trial: true });
  assert(await withinPage());
  await snap("composer-background-phone");
  await tray.getByRole("button", { name: "Clear", exact: true }).click();
  await page.setViewportSize({ width: 1366, height: 910 });
  assert.equal((await grants(staged.id)).length, 0);
  assert.equal(messages.length, 1);
  await btn("Choose from Files").click();
  await page.getByLabel("Find in Files").fill(token);
  await btn("Select " + name).click();
  await snap("composer-picker");
  await btn("Attach 1 file").click();
  await page.getByLabel("Version for " + name).selectOption("keep");
  await page.getByLabel("Message", { exact: true }).fill("Review this please.");
  await btn("Send").click();
  const review = page.getByRole("dialog", { name: "Check access" });
  await review.waitFor();
  assert.equal((await grants()).length, 0);
  assert(await btn("Share and send").isDisabled());
  await page.getByLabel("Access for " + name).selectOption("share");
  await snap("composer-access");
  await btn("Share and send").click();
  await review.getByRole("alert").waitFor();
  assert.equal((await grants()).length, 0, "failed posting must revoke the new grant");
  refuse = false;
  await btn("Share and send").click();
  const card = page.locator(".embed-card").filter({ hasText: name }).first();
  await card.waitFor();
  assert.equal((await grants()).length, 1);
  const ref = new URL(messages.at(-1).text.split("\n").at(-1));
  assert.equal(ref.searchParams.get("version"), doc.versionId);
  assert.equal(ref.searchParams.get("workspace"), "org_studio");
  assert.equal(ref.origin, origin);
  assert(!messages.at(-1).text.includes(name));
  await upload(name, Buffer.from("Revised"), { space: "private", replace: doc.id, baseVersionId: doc.versionId });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await card.getByText(/newer available/).waitFor();
  await snap("composer-card");
  await person.post("/shares/" + (await grants())[0].id + "/revoke");
  await page.getByLabel("Message", { exact: true }).fill("Read " + origin + "/files?item=" + encodeURIComponent(doc.urn));
  await btn("Send").click();
  await review.waitFor();
  await page.getByLabel("Access for " + name).selectOption("copy");
  await btn("Share and send").click();
  await review.waitFor({ state: "hidden" });
  const copied = new URL(messages.at(-1).text.split(" ").at(-1));
  const id = copied.searchParams.get("item").split(":").at(-1);
  assert.notEqual(id, doc.id);
  assert.equal((await grants()).length, 0);
  assert.equal((await grants(id)).length, 1);
  const save = "Project review " + token + ".md";
  for (let n = 0; n < 2; n++) {
    await btn("Save to Files").first().click();
    await page.getByLabel("File name", { exact: true }).fill(save);
    await btn("Save here").click();
    if (n === 1) await btn("Save new version").click();
    const link = page.getByRole("link", { name: "Open in Files", exact: true });
    await link.waitFor();
    const saved = new URL(await link.getAttribute("href"), origin).searchParams.get("item").split(":").at(-1);
    const detail = await person.get("/files/" + saved);
    assert.equal(detail.version, n + 1);
    assert.equal(detail.item.space, "private");
    await btn("Done").click();
  }
  await card.getByRole("link", { name: "Open", exact: true }).click();
  await page.locator(".files-viewer").waitFor();
  await page.getByText("Draft one", { exact: true }).first().waitFor();
  assert.deepEqual(issues, []);
  console.log("Composer, rollback, audience, pinned link, independent copy, output collision and reopen passed");
} catch (e) {
  console.error(
    e.message.slice(0, 550),
    e.stack?.split("\n").at(-1),
    (await page.locator("body").innerText()).slice(-650),
    issues.slice(-2),
  );
  await snap("composer-failure");
  process.exitCode = 1;
} finally {
  await browser.close();
}
