import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const owner = as("owner"),
  tag = randomUUID().slice(0, 6);
const folder = await owner.post("/folders", { space: "private", name: "Releases " + tag });
const original = await Promise.all(
  ["North", "South", "West"].map((name) =>
    upload(name + " " + tag + ".txt", Buffer.from(name + " original"), { space: "private", folder: folder.id }),
  ),
);
const time = new Date().toISOString().slice(0, 23);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1280, height: 918 }, timezoneId: "UTC", reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(11000);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const menu = (name) => page.getByRole("menuitem", { name, exact: true }).click();
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const data = async (item) => await (await owner.request("/files/" + item.id + "/content")).text();
const replace = (item, prefix) =>
  upload(item.name, Buffer.from(prefix + " " + item.name), {
    space: "private",
    folder: folder.id,
    replace: item.id,
    baseVersionId: item.versionId,
  });
const head = async (item) => await owner.get("/files/" + item.id);
const revision = async (item) => (await head(item)).item;
try {
  const files = await Promise.all(original.map((item) => replace(item, "Edited")));
  await owner.post("/actions", { op: "lockContent", id: files[2].id, version: files[2].versionId, mode: "freeze", reason: "Print release" });
  await page.goto(origin + "/files?space=private&folder=" + folder.id);
  for (const file of files) await page.getByLabel("Select " + file.name, { exact: true }).check();
  await click("Organize");
  await menu("Restore by time");
  // datetime-local normalizes e.g. .970 to .97, and can omit :00.
  // Playwright's fill expects the browser's own serialized form.
  const field = page.getByLabel("Restore as of");
  const canonical = await field.evaluate((element, iso) => {
    const input = element.cloneNode();
    input.value = iso;
    return input.value;
  }, time);
  await field.fill(canonical);
  assert.equal(await field.evaluate((input) => input.valueAsNumber), Date.parse(time + "Z"));
  await click("Preview restore");
  await page.getByText("Locked or checked out", { exact: true }).waitFor();
  await btn("Restore 2 files").waitFor();
  await snap("rewind-preview");
  await click("Restore 2 files");
  await page.getByText(/Restore finished. 2 versions saved/).waitFor();
  await snap("rewind-history");
  assert.equal(await data(files[0]), "North original");
  assert.equal(await data(files[1]), "South original");
  assert.equal((await revision(files[2])).versionId, files[2].versionId);
  const later = await replace(await revision(files[0]), "Keep");
  await page.reload();
  await click("Files settings");
  await menu("File recovery");
  await click("Recent operations");
  await page
    .locator(".files-rewind-rows li")
    .filter({ hasText: "Restore versions" })
    .first()
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await click("Confirm undo");
  await page.getByText(/Recovery finished. 1 version saved. 1 skipped/).waitFor();
  await page.getByText("Changed after preview · 1").waitFor();
  assert.equal((await revision(files[0])).versionId, later.versionId);
  assert.equal(await data(files[1]), "Edited " + files[1].name);
  await page.goto(origin + "/files?details=1&item=" + encodeURIComponent(files[1].urn));
  await click("Actions for version 1");
  await menu("Storage and retention");
  await page.getByLabel("Reason visible in history").fill("Publication milestone");
  await page.getByRole("combobox", { name: "Keep this version", exact: true }).selectOption("90");
  await snap("version-usage");
  await click("Keep version");
  await page.getByText("Publication milestone", { exact: true }).waitFor();
  const pinned = (await head(files[1])).versions.find((v) => v.version === 1).retained;
  assert.equal(pinned.reason, "Publication milestone");
  assert.ok(Date.parse(pinned.until) > Date.now());
  assert.deepEqual(errors, []);
  console.log("Selected time restore, lock skip, persistent Undo after reload, later edit, byte usage and 90-day milestone passed");
} catch (error) {
  await snap("error-rewind");
  console.error((await page.locator("body").innerText()).slice(-1100));
  throw error;
} finally {
  await browser.close();
}
