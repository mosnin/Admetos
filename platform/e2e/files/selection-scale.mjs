// Optional alongside the isolated integration test. Use real folder writes
// so both authority and pagination run through the same Worker as the UI.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
import { as, origin } from "./local-client.mjs";
const owner = as("owner");
const name = "Selection sample " + randomUUID().slice(0, 8);
const root = await owner.post("/folders", { name, space: "private" });
const count = 2016;
const url = origin + "/files?space=private&folder=" + root.id;
const display = JSON.stringify({ sort: "name", ascending: true });
const summary = async () => {
  const args = new URLSearchParams({ view: "starred", browse: display });
  const all = await owner.get("?" + args);
  return all.total ?? 0;
};
const baseline = await summary();
const start = Date.now();
for (let i = 0; i < count; i += 8) {
  await Promise.all(
    Array.from({ length: 8 }, (_, n) =>
      owner.post("/folders", { name: "Folder " + String(i + n).padStart(4, "0"), parent: root.id, space: "private" }),
    ),
  );
  if (i % 320 === 0) console.log("Created", i + 8);
}
console.log("Created", count, "in", Date.now() - start, "ms");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce" });
page.setDefaultTimeout(45000);
const errors = [];
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
page.on("pageerror", (e) => errors.push(e.message));
const btn = (name) => page.getByRole("button", { name, exact: true });
const begin = async () => {
  await page.goto(url);
  await page.getByRole("checkbox", { name: "Select all", exact: true }).click();
  await btn("Review all matches").click();
  await page.getByRole("combobox", { name: "Selection page" }).selectOption("20");
  await page.getByRole("checkbox", { name: "Include Folder 2015", exact: true }).uncheck();
  await btn("Select 2,015").click();
  const dialog = page.getByRole("dialog", { name: "Selection actions" });
  await dialog.waitFor();
  assert.equal(await page.locator(".files-entry").count(), 100);
};
try {
  await begin();
  await btn("Add to starred").click();
  await snap("selection-actions");
  let first = Date.now();
  await btn("Add to starred · 2,015").click();
  await page.getByText("2,015 updated", { exact: true }).waitFor();
  const timing = Date.now() - first;
  assert.equal(await summary(), baseline + 2015);
  const last = await owner.get("?" + new URLSearchParams({ folder: root.id, browse: display }));
  assert.ok(last.items.every((d) => d.starred));
  console.log("Starred", 2015, "in", timing, "ms");
  await begin();
  await btn("Remove from starred").click();
  await btn("Remove from starred · 2,015").click();
  await page.getByText("2,015 updated", { exact: true }).waitFor();
  assert.equal(await summary(), baseline);
  assert.deepEqual(errors, []);
  console.log("Server selection with individual exclusions across 21 pages, bounded UI, group star and unstar verified");
} catch (error) {
  await snap("selection-large-failed");
  console.log(errors);
  throw error;
} finally {
  await browser.close();
}
