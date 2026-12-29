import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const owner = as("owner"),
  member = as("member");
const tag = randomUUID().slice(0, 8);
const folder = await owner.post("/folders", { name: "Summer campaign " + tag, space: "private" });
const add = (name) => owner.post("/folders", { parent: folder.id, name, space: "private" });
for (let n = 0; n < 104; n += 4) {
  await Promise.all(Array.from({ length: 4 }, (_, i) => add("Shoot " + String(n + i + 1).padStart(3, "0"))));
}
const summary = await upload("Delivery dates.txt", Buffer.from("Photo deadline 19 June."), { folder: folder.id, mediaType: "text/plain" });
const options = new URLSearchParams({ folder: folder.id, browse: JSON.stringify({ sort: "name", ascending: true }) });
const { selection } = await owner.post("/selection?" + options, { op: "start" });
assert.equal(selection.total, 105);
assert.equal(selection.pages, 2);
const args = { op: "page", id: selection.id, page: 1 };
const last = await owner.post("/selection", args);
assert.equal(last.items.length, 5);
assert.equal(last.items.at(-1).id, summary.id);
await member.request("/selection", args, 404);
await owner.request("/selection", args, 404, { "x-fixture-session": "second" });
await owner.request("/selection", { ...args, actor: "other" }, 400);
await owner.request("/selection", { ...args, op: "star" }, 409);
await owner.request("/selection?" + options + "&cursor=none", { op: "start" }, 400);
await owner.request("/selection", { id: selection.id, op: "confirm", count: 104, exclude: [folder.id] }, 409);
await owner.post("/selection", { op: "discard", id: selection.id });
await owner.request("/selection", args, 404);
await owner.post("/display", { layout: "list", sort: "name", ascending: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1350, height: 900 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(13000);
const button = (name, container = page) => container.getByRole("button", { name, exact: true });
const goto = () => page.goto(origin + "/files?space=private&folder=" + folder.id);
const modal = page.getByRole("dialog", { name: "Select items" });
const include = (name) => modal.getByRole("checkbox", { name: "Include " + name, exact: true });
const select = () => page.getByRole("checkbox", { name: "Select all", exact: true }).click();
const snapshot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
try {
  await goto();
  await button("Shoot 001").focus();
  await page.keyboard.press("Control+a");
  await modal.getByText("100 loaded of 105 matches").waitFor();
  await snapshot("selection-choice");
  await button("Select 100 loaded", modal).click();
  await page.getByText("100 selected", { exact: true }).waitFor();
  assert.equal(await page.locator(".files-entry").count(), 100);
  await button("Select all 105").click();
  await button("Review all matches", modal).click();
  await include("Shoot 001").uncheck();
  await button("Next", modal).click();
  await include("Delivery dates.txt").uncheck();
  await modal.getByText("103 of 105 selected").waitFor();
  await snapshot("selection-review");
  await add("Shoot 000");
  await button("Previous", modal).click();
  await include("Shoot 001").waitFor();
  assert.equal(await include("Shoot 001").isChecked(), false);
  await button("Select 103", modal).click();
  await page.getByText("103 selected", { exact: true }).waitFor();
  assert.equal(await page.locator(".files-entry").count(), 100);
  assert.equal(await page.getByLabel("Select Shoot 001", { exact: true }).isChecked(), false);
  const batch = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Expected two grouped updates")), 10000);
    let n = 0;
    const inspect = (response) => {
      if (!response.url().endsWith("/api/drive/actions") || response.request().postDataJSON()?.op !== "setStars") return;
      if (response.status() !== 200) {
        clearTimeout(timer);
        reject(new Error("Group update refused"));
        return;
      }
      if (++n === 2) {
        clearTimeout(timer);
        page.off("response", inspect);
        resolve();
      }
    };
    page.on("response", inspect);
  });
  await button("Star").click();
  await batch;
  const refreshed = await owner.get("?" + options);
  assert.equal(refreshed.items[0].name, "Shoot 000");
  assert.ok(!refreshed.items[0].starred && !refreshed.items[1].starred);
  assert.equal(refreshed.items.filter((row) => row.starred).length, 98);
  const next = await owner.get("?" + options + "&cursor=" + encodeURIComponent(refreshed.cursor));
  assert.equal(next.items.filter((row) => row.starred).length, 5);
  assert.ok(!next.items.at(-1).starred);
  const cleanup = [...refreshed.items, ...next.items].filter((row) => row.starred).map((row) => row.id);
  for (let i = 0; i < cleanup.length; i += 100) await owner.post("/actions", { op: "setStars", starred: false, ids: cleanup.slice(i, i + 100) });
  await page.setViewportSize({ width: 320, height: 820 });
  await goto();
  await button("Shoot 000").waitFor();
  await select();
  await button("Review all matches", modal).click();
  await button("Next", modal).click();
  await include("Delivery dates.txt").waitFor();
  assert.ok(await modal.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  await snapshot("selection-phone");
  const changed = await upload("Delivery dates.txt", Buffer.from("Photo deadline 25 June."), {
    folder: folder.id,
    mediaType: "text/plain",
    replace: summary.id,
    baseVersionId: summary.versionId,
  });
  assert.notEqual(summary.versionId, changed.versionId);
  await button("Select 106", modal).click();
  await modal.getByText("An item changed or is no longer available. Review the results again.").waitFor();
  await button("Check again", modal).click();
  await modal.getByText("106 of 106 selected").waitFor();
  await button("Select 106", modal).click();
  await page.getByText("106 selected", { exact: true }).waitFor();
  await button("Clear selection").click();
  assert.deepEqual(errors, []);
  console.log(
    "Scoped snapshots, loaded and matching choices, exclusion across pages, session isolation, revision changes and 320px review passed",
  );
} catch (error) {
  await snapshot("selection-failed");
  console.log(
    errors,
    await modal
      .textContent({ timeout: 500 })
      .then((t) => t.slice(0, 320))
      .catch(() => ""),
  );
  throw error;
} finally {
  await browser.close();
}
