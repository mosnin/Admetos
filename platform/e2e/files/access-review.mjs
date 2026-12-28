import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const owner = as("owner"),
  member = as("member"),
  tag = "Handbook" + randomUUID().slice(0, 6),
  name = "=" + tag + ", Q2.txt";
const input = { to: { kind: "link", days: 7 }, role: "viewer" };
const guide = await upload(name, Buffer.from(tag + " memo"), { space: "workspace" });
const issued = await owner.post("/items/" + guide.id + "/shares", input);
const hidden = await upload("Private " + tag + ".txt", Buffer.from("private"), { space: "private" }, member);
await member.post("/items/" + hidden.id + "/shares", input);
await member.request("/actions", { op: "audit", filter: {} }, 403);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({
  extraHTTPHeaders: { "x-fixture-person": "owner" },
  reducedMotion: "reduce",
  viewport: { width: 1350, height: 905 },
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(12000);
const btn = (name) => page.getByRole("button", { name, exact: true }),
  click = (name) => btn(name).click();
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const download = async () => {
  const [dl] = await Promise.all([page.waitForEvent("download"), click("Export loaded CSV")]);
  const raw = await readFile(await dl.path(), "utf8");
  assert.ok(raw.includes("\"'=" + tag + ', Q2.txt"'), "Filename must be safe in a spreadsheet");
  assert(!raw.includes(hidden.name) && !raw.includes(hidden.id) && !raw.includes(issued.linkUrl.split("/").at(-1)));
  return raw;
};
try {
  await page.goto(origin + "/files?q=" + tag);
  const badge = page
    .locator(".files-entry")
    .filter({ has: btn(name) })
    .locator(".files-exposure");
  await badge.waitFor();
  assert.match(await badge.getAttribute("title"), /Public link/);
  await click("Files settings");
  await page.getByRole("menuitem", { name: "Access review", exact: true }).click();
  const record = btn("Review public link for " + name);
  await record.waitFor();
  assert(!(await page.locator(".files-review").innerText()).includes(hidden.name));
  await snap("external-register");
  await download();
  await record.click();
  await click("Cancel");
  await record.click();
  await click("Revoke access");
  await page.getByText("Public link closed for " + name + ".", { exact: true }).waitFor();
  assert.equal(await record.count(), 0);
  await click("Event log");
  await page.getByLabel("Action contains").fill("unshared");
  await page.getByLabel("Target ID", { exact: true }).fill(guide.id);
  await click("Find events");
  await page
    .locator(".files-review article")
    .filter({ hasText: "file.unshared · " + name })
    .waitFor();
  await page.getByText("1 record loaded", { exact: true }).waitFor();
  const csv = await download();
  assert.match(csv, /file.unshared/);
  await snap("event-log");
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.locator(".files-review").evaluate((e) => e.clientWidth + 1 >= e.scrollWidth));
  await click("Done");
  await badge.waitFor({ state: "hidden" });
  assert(!(await owner.get("/files/" + guide.id)).shares.some((r) => r.id === issued.share.id));
  assert.deepEqual(errors, []);
  console.log("Public badge, private exclusion, reviewed revoke, actor log, mobile layout and CSV formula quoting passed");
} catch (e) {
  console.error(errors, (await page.locator("body").innerText()).slice(-610));
  await snap("admin-problem");
  throw e;
} finally {
  await browser.close();
}
