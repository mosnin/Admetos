import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin } from "./local-client.mjs";

const owner = as("owner");
const actor = { workspace: "org_studio", person: "usr_robin" };
const folder = await owner.post("/folders", { name: "Studio reference", space: "private" });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1380, height: 960 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.name));
page.setDefaultTimeout(15000);
await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const item = (name) => page.getByRole("menuitem", { name, exact: true }).click();
const snap = async (name) => {
  const panel = page.locator(".files-desktop");
  await panel.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(220);
  const issues = await panel.evaluate(async (el) => {
    const report = await window.axe.run(el.closest(".t-modal") || el, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return report.violations.map((v) => [v.id, v.nodes.map((node) => [node.target.join(" "), node.failureSummary])]);
  });
  assert.deepEqual(issues, [], name + " " + JSON.stringify(issues));
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({
      path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png",
      mask: [page.getByLabel("Server address", { exact: true }), page.getByLabel("Temporary password", { exact: true })],
    });
};
const initial = await owner.get("/desktop");
assert.equal(initial.enabled, false);
const label = "Studio workstation " + randomUUID().slice(0, 4);
try {
  await page.goto(origin + "/files?space=private&folder=" + folder.id);
  await click("Folder actions");
  await item("Connect to computer");
  await click("Enable desktop access");
  await click("Allow connections");
  await btn("Create temporary password").waitFor();
  await page.getByLabel("Computer name", { exact: true }).fill(label);
  await page.getByRole("combobox", { name: "Access for", exact: true }).selectOption("1");
  assert.ok(await btn("Create temporary password").isDisabled());
  await page.getByLabel(/I trust this computer/).check();
  await snap("desktop-create");
  await click("Create temporary password");
  const secret = page.getByLabel("Temporary password", { exact: true });
  await secret.waitFor();
  assert.equal(await secret.getAttribute("type"), "password");
  const value = await secret.inputValue();
  assert.ok(value.length === 43);
  await click("Show password");
  assert.ok((await secret.getAttribute("type")) === "text");
  await click("Hide password");
  await snap("desktop-connect");
  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByText("How to connect", { exact: true }).click();
  await snap("desktop-phone");
  await click("Done");
  await secret.waitFor({ state: "detached" });
  const leaked = await page.evaluate(
    (token) =>
      [JSON.stringify(localStorage), JSON.stringify(sessionStorage), location.href, document.documentElement.innerHTML].some((s) =>
        s.includes(token),
      ),
    value,
  );
  assert.equal(leaked, false);
  await page.setViewportSize({ width: 1380, height: 960 });
  await click("Files settings");
  await item("Devices and transfers");
  await click("Desktop connections");
  await btn("Disconnect " + label).waitFor();
  assert.equal(await secret.count(), 0);
  await click("Disconnect " + label);
  await snap("desktop-review");
  await click("Cancel");
  await click("Disconnect " + label);
  await click("Confirm disconnect");
  await page.getByText("No computers connected.", { exact: true }).waitFor();
  await click("Disable desktop access");
  await click("Disable and disconnect");
  await btn("Enable desktop access").waitFor();
  assert.equal((await owner.get("/desktop")).enabled, false);
  assert.deepEqual(errors, []);
  console.log(
    "Desktop UI, 320px setup, password visibility and disposal, device list, confirmation, policy and four accessibility scans passed",
  );
} finally {
  await browser.close();
  const status = await owner.get("/desktop");
  if (status.enabled) await owner.post("/desktop", { op: "policy", enabled: false, actor, revision: status.revision });
  await owner.post("/items/" + folder.id + "/trash");
}
