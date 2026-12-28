import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { origin, as, upload } from "./local-client.mjs";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1420, height: 940 }, reducedMotion: "reduce" });
const page = await ctx.newPage();
const owner = as("owner"),
  tag = randomUUID().slice(0, 7);
const name = "Notebook " + tag + ".txt";
const file = await upload(name, Buffer.from("Text for export"), { space: "private" });
const sdk = await readFile(new URL("../../packages/sdk/dist/files.js", import.meta.url), "utf8");
const errors = [],
  network = [];
ctx.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(10000);
await page.setExtraHTTPHeaders({ "x-test-viewer": "notes" });
await ctx.route("https://**/*", (route) => {
  const url = route.request().url();
  network.push(url);
  if (url === "https://notes.example.test/format")
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><output></output><script type="module">
 import {takeFileAction} from "/sdk.js";document.querySelector("output").textContent=takeFileAction();</script>`,
    });
  if (url === "https://notes.example.test/sdk.js") return route.fulfill({ contentType: "text/javascript", body: sdk });
  return route.abort();
});
const snap = async (tag) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/viewer-action-" + tag + ".png" });
};
const button = (name) => page.getByRole("button", { name, exact: true });
const grants = () => owner.post("/actions", { op: "apps", file: file.id });
const choose = async () => {
  await button("Open with").click();
  await page.getByRole("menuitem", { name: "Format text · notes" }).click();
  await page.getByText("Read and save changes", { exact: true }).waitFor();
};
try {
  await page.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
  await choose();
  await button("Cancel").click();
  assert.deepEqual(await grants(), []);
  assert.deepEqual(network, []);
  await choose();
  await page.getByLabel("Allow access for").selectOption("7");
  await snap("review");
  const [app] = await Promise.all([page.waitForEvent("popup"), button("Allow and open").click()]);
  await app.locator("output").filter({ hasText: /^fga_/ }).waitFor();
  const id = await app.locator("output").textContent();
  assert.equal(app.url(), "https://notes.example.test/format");
  assert.equal(await app.evaluate(() => window.opener === null), true);
  assert.equal(
    network.some((url) => url.includes(id) || url.includes(file.id) || url.includes("usr_")),
    false,
  );
  const active = await grants();
  assert.equal(active[0].grant.id, id);
  assert.equal(active[0].viewerAction, "format");
  assert.ok(Date.parse(active[0].grant.expiresAt) > Date.now() + 6 * 86400000);
  await app.close();
  await page.bringToFront();
  await page.goto(origin + "/files?space=private");
  await button("Files settings").click();
  await page.getByRole("menuitem", { name: "Connected apps", exact: true }).click();
  const connection = page.locator(".files-picker-review section").filter({ hasText: name });
  await connection.getByRole("button", { name: "View app details" }).click();
  await connection.getByText(/hasn’t shared any fields/).waitFor();
  await connection.getByRole("button", { name: "Stop access" }).click();
  await connection.getByRole("button", { name: "Revoke access" }).click();
  await connection.waitFor({ state: "hidden" });
  assert.deepEqual(await grants(), []);
  assert.deepEqual(errors, []);
  console.log("Action discovery, preview, cancel, one approved grant, separate tab, fragment removal, displayed fields and revocation passed");
} catch (e) {
  await snap("error");
  console.error(errors, network, (await page.locator("body").innerText()).slice(-720));
  throw e;
} finally {
  await browser.close();
}
