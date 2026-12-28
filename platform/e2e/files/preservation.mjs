import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const key = randomUUID().slice(0, 8);
const reference = "CASE-" + key;
const name = "Purchase order " + key + ".txt";
const first = Buffer.from("Wintergreen inventory report " + key);
const original = await upload(name, first, { space: "workspace" });
await upload(name, Buffer.from("Second order"), { space: "workspace", replace: original.id, baseVersionId: original.versionId });
const owner = as("owner"),
  reviewer = as("reviewer");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
async function session(who, width) {
  const p = await browser.newPage({
    extraHTTPHeaders: { "x-fixture-person": who, "x-fixture-cases": "enabled" },
    viewport: { width, height: width < 500 ? 850 : 950 },
    reducedMotion: "reduce",
  });
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400 && r.url().endsWith("/api/drive/actions")) console.log(who, r.status(), JSON.parse(r.request().postData() || "{}").op);
  });
  p.setDefaultTimeout(12000);
  return p;
}
const admin = await session("owner", 1366),
  reader = await session("reviewer", 390);
const snap = async (p, n) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/case-" + n + ".png" });
};
const modal = (p) => p.getByRole("dialog");
const button = (p, name) => modal(p).getByRole("button", { name, exact: true });
const click = async (p, name) => {
  console.log(name);
  await button(p, name).click();
};
const open = async (p) => {
  await p.goto(origin + "/files?view=home");
  await p.getByRole("button", { name: "Files settings", exact: true }).click();
  await p.getByRole("menuitem", { name: "Preservation", exact: true }).click();
  await modal(p).getByText("Cases", { exact: true }).waitFor();
};
const select = async (p) =>
  modal(p)
    .getByRole("button", { name: new RegExp(reference) })
    .click();
const fits = async (p) => assert.ok(await modal(p).evaluate((x) => x.scrollWidth <= x.clientWidth + 1));
try {
  await open(admin);
  await click(admin, "New hold");
  await admin.getByLabel("Case reference").fill(reference);
  await admin.getByLabel("Find shared files").fill(key);
  await click(admin, "Find files");
  await admin.getByLabel("Preserve " + name, { exact: true }).check();
  await click(admin, "Review hold");
  await admin.getByLabel("I’m authorized", { exact: false }).check();
  await snap(admin, "hold");
  await click(admin, "Start hold");
  await click(admin, "Reviewer access");
  await admin.getByRole("combobox", { name: /Reviewer/ }).selectOption("usr_lee");
  await admin.getByLabel("Export original bytes", { exact: false }).check();
  await admin.getByLabel("Read case activity").check();
  await admin.getByLabel("I authorize local copies", { exact: false }).check();
  await snap(admin, "permissions");
  await click(admin, "Save permissions");
  await admin.getByText("Case permissions updated.", { exact: true }).waitFor();
  assert.equal(await button(admin, "Search versions").count(), 0);
  await owner.post("/items/" + original.id + "/trash", {});
  await owner.request("/items/" + original.id + "/purge", {}, 423);
  await open(reader);
  await select(reader);
  await click(reader, "Search versions");
  await reader.getByLabel("Search held versions").fill("Wintergreen");
  await reader.getByLabel("Also search available text").check();
  await click(reader, "Search");
  await modal(reader)
    .getByText("Wintergreen inventory report " + key)
    .waitFor();
  await reader.getByLabel("Export " + name + " version 1").check();
  await fits(reader);
  await snap(reader, "review");
  await click(reader, "Review export");
  await click(reader, "Prepare export");
  const zip = modal(reader).getByRole("link", { name: "Download ZIP" });
  await zip.waitFor();
  await fits(reader);
  await snap(reader, "export");
  const path = (await zip.getAttribute("href")).slice("/api/drive".length);
  await reviewer.request(path, undefined, 404, { "x-fixture-session": "second" });
  const download = reader.waitForEvent("download");
  await zip.click();
  const data = await readFile(await (await download).path());
  assert.ok(data.includes(first));
  assert.ok(!data.includes(Buffer.from("Second order")));
  assert.ok(data.includes(Buffer.from("manifest.json")));
  const manifest = await reviewer.get(path.replace(/zip$/, "manifest"));
  assert.equal(manifest.versions.length, 1);
  assert.equal(manifest.versions[0].id, original.versionId);
  await click(reader, "Back");
  await click(reader, "Case activity");
  await modal(reader)
    .getByText(/Opened original/)
    .first()
    .waitFor();
  await snap(reader, "events");
  await click(admin, "Request release");
  await click(admin, "Confirm request");
  await admin.getByText(/Release requested. A different/).waitFor();
  await open(reader);
  await select(reader);
  await click(reader, "Review release");
  await click(reader, "Release hold");
  await reader.getByText(/Hold released. Ordinary/).waitFor();
  await reviewer.request(path, undefined, 404);
  await owner.post("/items/" + original.id + "/purge");
  assert.deepEqual(errors, []);
  console.log(
    "Hold review, named reviewer, trash protection, search of earlier text, session-bound ZIP and manifest, independent release and final deletion passed",
  );
} catch (e) {
  await snap(admin, "error");
  await snap(reader, "error-mobile");
  throw e;
} finally {
  await browser.close();
}
