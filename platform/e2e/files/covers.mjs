// Run with the same optional private processor stack as conversion.mjs.
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { as, origin, upload } from "./local-client.mjs";
const path = process.env.FILES_OFFICE_DIR;
if (!path) throw Error("Run office-fixtures.py first");
const names = ["Field report.docx", "Visitor totals.xlsx", "Harbor.pptx", "Registration.pdf", "Reference.mp4", "Station receipt.png"];
if (process.env.FILES_TEST_PHOTOS === "1") names.push("Elevation.heic", "Elevation.tiff", "Elevation.psd");
const owner = as("owner"),
  member = as("member");
const folder = await owner.post("/folders", { name: "Fieldwork " + randomUUID().slice(0, 7), space: "private", parent: null });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1320, height: 970 }, reducedMotion: "reduce" });
const errors = [],
  originals = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (/\/files\/fil_.*\/content/.test(r.url())) originals.push(r.url());
});
const options = { space: "private", folder: folder.id };
const thumb = (item, v = item.versionId) => "/files/" + item.id + "/thumbnail?v=" + v;
async function ready(file) {
  for (let i = 0; i < 85; i++) {
    const detail = await owner.get("/files/" + file.id);
    if (detail.item.thumbnail) {
      assert.equal(detail.item.versionId, file.versionId);
      const response = await owner.request(thumb(file), undefined, 200);
      const webp = Buffer.from(await response.arrayBuffer());
      assert.equal(response.headers.get("content-type"), "image/webp");
      assert.match(response.headers.get("cache-control"), /no-store/);
      assert.ok(webp.length <= 524288);
      assert.equal(webp.subarray(8, 16).toString(), "WEBPVP8 ");
      assert.ok(webp.readUInt16LE(26) <= 512 && webp.readUInt16LE(28) <= 512);
      console.log(file.name, webp.length);
      return webp;
    }
    if (i === 10) console.log("Waiting for", file.name, detail.item.kind, detail.mediaType);
    await delay(480);
  }
  throw Error("No cover for " + file.name);
}
try {
  const entries = [];
  for (const name of names) {
    const item = await upload(name, await readFile(join(path, name)), options);
    entries.push(item);
  }
  const covers = [];
  for (const entry of entries) covers.push(await ready(entry));
  const file = entries[0];
  await member.request(thumb(file), undefined, 404);
  const grant = await owner.post("/items/" + folder.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  assert.deepEqual(Buffer.from(await (await member.request(thumb(file))).arrayBuffer()), covers[0]);
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await member.request(thumb(file), undefined, 404);
  await page.goto(origin + "/files?space=private&folder=" + folder.id);
  await page.getByRole("button", { name: "Grid", exact: true }).click();
  await page.locator(".files-browser[data-layout=grid]").waitFor();
  await page.waitForFunction(
    (n) => {
      const els = Array.from(document.querySelectorAll(".files-browser img.files-thumb"));
      return els.length === n && els.every((e) => e.complete && e.naturalWidth > 0);
    },
    names.length,
    { timeout: 13000 },
  );
  assert.deepEqual(originals, []);
  const receipt = page.locator('.files-browser img.files-thumb[src*="' + entries[5].id + '"]');
  assert.equal(await receipt.evaluate((el) => getComputedStyle(el).objectFit), "contain");
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "cover-grid.png") });
  const changed = await upload(
    file.name,
    await readFile(join(path, "Saved Field report.docx")).catch(async () => await readFile(join(path, "Field report.docx"))),
    { ...options, replace: file.id, baseVersionId: file.versionId },
  );
  assert.notEqual(file.versionId, changed.versionId);
  await ready(changed);
  await owner.request(thumb(file), undefined, 404);
  await as("other").request(thumb(changed), undefined, 404);
  assert.deepEqual(errors, []);
  console.log(names.length, "bounded WebP covers on local R2, no original grid requests, revision, sharing and revocation passed");
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-690));
  throw e;
} finally {
  await browser.close();
}
