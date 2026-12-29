// OPFS supplies native file handles without touching a user's documents.
// Only the operating system picker is substituted.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";
import { documents, zip } from "./fixtures.mjs";

const src = process.env.FILES_OFFICE_DIR;
const owner = as("owner");
const original = src ? await readFile(join(src, "Visitor totals.xlsx")) : (await documents())["Forecast.xlsx"];
const replacement = src
  ? await readFile(join(src, "Saved Visitor totals.xlsx"))
  : await zip({
      "xl/workbook.xml": '<workbook xmlns:r="urn:relations"><sheets><sheet name="Results" r:id="first"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="first" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/worksheets/sheet1.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Revised</t></is></c></row></sheetData></worksheet>',
    });
const name = "Visitor totals " + randomUUID().slice(0, 6) + ".xlsx";
const file = await upload(name, original, { space: "private" });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1360, height: 960 }, reducedMotion: "reduce" });
const errors = [],
  uploads = [];
page.setDefaultTimeout(16500);
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (r.method() === "POST" && new URL(r.url()).pathname === "/api/drive/uploads") uploads.push(r.postDataJSON());
});
const button = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => button(name).click();
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "computer-" + name + ".png") });
};
const save = async (data) =>
  page.evaluate(async (bytes) => {
    const target = await window.localDocument.createWritable();
    await target.write(new Uint8Array(bytes));
    await target.close();
  }, Array.from(data));
const disk = async () =>
  Buffer.from(await page.evaluate(async () => Array.from(new Uint8Array(await (await window.localDocument.getFile()).arrayBuffer()))));
const cloud = async (version) =>
  Buffer.from(await (await owner.request(`/files/${file.id}/content?v=${version}&download=1`)).arrayBuffer());
const status = () => owner.post("/actions", { op: "approvals", id: file.id });
const url = origin + "/files?space=private&details=1&item=" + encodeURIComponent(file.urn);
try {
  await page.addInitScript(() => {
    window.showSaveFilePicker = async (opts) => {
      if (!navigator.userActivation.isActive) throw Error("Requires user gesture");
      window.lastPick = opts;
      if (!window.localDocument) {
        window.localDocument = await (await navigator.storage.getDirectory()).getFileHandle(opts.suggestedName, { create: true });
        throw new DOMException("Canceled", "AbortError");
      }
      return window.localDocument;
    };
  });
  await page.goto(url);
  await click("Check out");
  await page.getByLabel("Reason visible to readers").fill("Refresh March totals");
  await click("Confirm check-out");
  await button("Edit on computer").waitFor();
  const lock = (await status()).lock;
  assert.equal(lock.mode, "checkout");
  await click("Edit on computer");
  await page.waitForFunction(() => !!window.localDocument);
  assert.equal(await page.evaluate(() => window.lastPick.suggestedName), name);
  await save(Buffer.from("Keep this"));
  await click("Edit on computer");
  await page.getByText(/won’t overwrite/).waitFor();
  assert.equal((await disk()).toString(), "Keep this");
  await save(Buffer.alloc(0));
  await click("Edit on computer");
  await button("Review local changes").waitFor();
  assert.deepEqual(await disk(), Buffer.from(original));
  await click("Review local changes");
  await page.getByText(/No changes found/).waitFor();
  await click("Hide details");
  await click("Details");
  await button("Review local changes").scrollIntoViewIfNeeded();
  await snap("ready");
  await save(replacement);
  assert.equal(uploads.length, 0);
  await click("Review local changes");
  const review = page.getByRole("dialog", { name: "Review check-in" });
  await review.waitFor();
  await snap("review");
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal((await status()).lock.token, lock.token);
  assert.equal(uploads.length, 0);
  await click("Review local changes");
  await review.waitFor();
  await save(Buffer.from("Edited again"));
  await click("Check in changes");
  await page.getByText(/local file changed after review/i).waitFor();
  assert.equal(uploads.length, 0);
  await save(replacement);
  await click("Review local changes");
  await click("Check in changes");
  await page.getByText(/Version 2 · Current/).waitFor();
  const current = await status();
  assert.equal(current.lock, undefined);
  assert.notEqual(current.version, file.versionId);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].checkoutToken, lock.token);
  assert.equal(uploads[0].baseVersionId, file.versionId);
  assert.equal(uploads[0].actor.person, "usr_robin");
  assert.deepEqual(await cloud(file.versionId), Buffer.from(original));
  assert.deepEqual(await cloud(current.version), Buffer.from(replacement));
  assert.deepEqual(await disk(), Buffer.from(replacement));
  assert.equal(await button("Review local changes").count(), 0);
  await snap("saved");
  assert.deepEqual(errors, []);
  console.log(
    "Desktop editing using a browser file handle, cancellation, existing data, changed bytes, confirmation, version and check-out checks passed",
  );
} catch (e) {
  console.error(errors, (await page.locator("body").innerText()).slice(-720));
  await snap("problem");
  throw e;
} finally {
  await browser.close();
}
