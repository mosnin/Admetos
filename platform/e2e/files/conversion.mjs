// Optional test stack. Supply a directory from office-fixtures.py and
// a loopback store from processor-config.mjs, with render-bridge running.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { origin, upload, as } from "./local-client.mjs";
const src = process.env.FILES_OFFICE_DIR;
if (!src) throw new Error("Set FILES_OFFICE_DIR to the directory of generated fixtures");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1340, height: 880 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(22000);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = async (name) => btn(name).click();
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, name + ".png") });
};
const pdf = async (n) => page.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page ' + n + '"]').waitFor();
const owner = as("owner");
try {
  const data = {};
  const folder = await owner.post("/folders", { name: "Summer records " + randomUUID().slice(0, 6), space: "private", parent: null });
  for (const name of ["Field report.docx", "Harbor.pptx", "Visitor totals.xlsx", "Reference.mp4", "Station receipt.png"]) {
    data[name] = await upload(name, await readFile(join(src, name)), { folder: folder.id, space: "private" });
  }
  const url = origin + "/files?folder=" + folder.id;
  await page.goto(url);
  await click("Field report.docx");
  await pdf(1);
  await page.locator(".pdf-letters span").filter({ hasText: "Summer field report" }).first().waitFor();
  await click("Pages");
  await snap("word-layout");
  await click("Go to page 2");
  await pdf(2);
  await page.locator(".pdf-letters span").filter({ hasText: "Sketching" }).first().waitFor();
  const [output] = await Promise.all([page.waitForEvent("download"), click("Export PDF")]);
  assert.equal((await readFile(await output.path())).subarray(0, 5).toString(), "%PDF-");
  await click("Text view");
  await page.getByText("Summer field report").first().waitFor();
  await click("Close preview");
  const doc = data["Field report.docx"];
  const path = "/files/" + doc.id + "/content?v=" + doc.versionId;
  assert.deepEqual(
    Buffer.from(await (await owner.request(path + "&download=1")).arrayBuffer()),
    await readFile(join(src, "Field report.docx")),
  );
  await as("member").request(path + "&rendition=paper", undefined, 404);
  await owner.post("/items/" + doc.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  const viewer = await browser.newPage({ extraHTTPHeaders: { "x-fixture-person": "member" }, reducedMotion: "reduce" });
  const exported = [];
  viewer.on("pageerror", (e) => errors.push(e.message));
  viewer.on("download", (d) => exported.push(d));
  const openLayout = async () => {
    await viewer.goto(origin + "/files?item=" + encodeURIComponent(doc.urn));
    await viewer.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page 1"]').waitFor();
  };
  await openLayout();
  const exportButton = viewer.getByRole("button", { name: "Export PDF", exact: true });
  await exportButton.waitFor();
  await owner.post("/actions", { op: "delivery", id: doc.id, set: { actions: ["copy"], scope: "readers", revision: 0 } });
  await exportButton.click();
  await viewer.getByRole("dialog", { name: "Export unavailable" }).waitFor();
  await openLayout();
  assert.equal(await exportButton.count(), 0);
  assert.equal(exported.length, 0);
  await viewer.close();
  await click("Harbor.pptx");
  await pdf(1);
  await click("Present");
  await page.locator(".pdf-present").waitFor();
  await page.keyboard.press("ArrowRight");
  await pdf(2);
  await snap("presentation");
  await page.keyboard.press("ArrowLeft");
  await pdf(1);
  await click("Exit");
  await click("Close preview");
  await click("Visitor totals.xlsx");
  await page.getByText("April", { exact: true }).waitFor();
  await click("Page layout");
  await pdf(1);
  await page.locator(".pdf-letters span").filter({ hasText: "975" }).first().waitFor();
  await page.locator(".pdf-letters span").filter({ hasText: "Monthly visits" }).first().waitFor();
  await page.locator(".pdf-letters span").filter({ hasText: "Monthly visits" }).first().scrollIntoViewIfNeeded();
  await snap("excel-chart");
  await click("Worksheets");
  await page.getByText("April", { exact: true }).waitFor();
  await click("Close preview");
  const sourceVideo = data["Reference.mp4"];
  const videoPath = "/api/drive/files/" + sourceVideo.id + "/content";
  const requests = [];
  let interrupt = "mobile";
  await page.route(
    (url) => url.pathname === videoPath,
    (r) => {
      const u = new URL(r.request().url());
      const stream = u.searchParams.get("rendition") ?? "original";
      requests.push({ stream, version: u.searchParams.get("v") });
      return interrupt === stream ? r.abort("connectionreset") : r.continue();
    },
  );
  await click("Reference.mp4");
  const video = page.locator(".files-stage video");
  await page.waitForFunction(() => document.querySelector(".files-stage video")?.videoWidth === 1280);
  await video.evaluate((el) => {
    el.muted = true;
    el.playbackRate = 1.25;
    el.currentTime = 2;
  });
  await page.waitForFunction(() => Math.abs(document.querySelector(".files-stage video")?.currentTime - 2) < 0.1);
  const quality = page.getByRole("combobox", { name: "Video quality" });
  await quality.selectOption("mobile");
  const broken = page.locator(".files-stage").getByRole("button", { name: /^Retry (stream|original)$/ });
  await broken.waitFor();
  assert.equal(requests.at(-1).stream, "mobile");
  assert(await video.evaluate((v) => !!v.error));
  await snap("mobile-video-retry");
  interrupt = "";
  await broken.click();
  await page.waitForFunction(() => document.querySelector(".files-stage video")?.videoHeight === 480);
  assert(Math.abs((await video.evaluate((v) => v.currentTime)) - 2) < 0.3);
  assert.deepEqual(await video.evaluate((v) => [v.paused, v.playbackRate, v.muted]), [true, 1.25, true]);
  await click("Scenes");
  await page.locator(".files-scenes canvas[data-ready=true]").nth(3).waitFor();
  await snap("mobile-video");
  await page.locator(".files-scenes button").nth(3).click();
  await page.waitForFunction(() => document.querySelector(".files-stage video")?.currentTime > 3);
  await click("Scenes");
  interrupt = "original";
  await video.evaluate(async (el) => {
    el.currentTime = 1;
    el.playbackRate = 0.75;
    await el.play();
  });
  await page.waitForFunction(() => document.querySelector(".files-stage video").currentTime > 1.6);
  await quality.selectOption("original");
  await broken.waitFor();
  assert.equal(requests.at(-1).stream, "original");
  interrupt = "";
  await broken.click();
  await page.waitForFunction(() => document.querySelector(".files-stage video")?.videoHeight === 720);
  await page.waitForFunction(() => {
    const v = document.querySelector(".files-stage video");
    return v && !v.paused && v.currentTime > 1.6;
  });
  await video.evaluate((v) => v.pause());
  assert.deepEqual(await video.evaluate((v) => [v.playbackRate, v.muted]), [0.75, true]);
  assert(requests.every((r) => r.version === sourceVideo.versionId));
  const original = "/files/" + sourceVideo.id + "/content?v=" + sourceVideo.versionId;
  await as("member").request(original + "&rendition=mobile", undefined, 404, { range: "bytes=0-999" });
  const portion = await owner.request(original + "&rendition=mobile", undefined, 206, { range: "bytes=0-999" });
  assert.equal((await portion.arrayBuffer()).byteLength, 1000);
  assert.deepEqual(
    Buffer.from(await (await owner.request(original + "&download=1")).arrayBuffer()),
    await readFile(join(src, "Reference.mp4")),
  );
  await click("Close preview");
  const receipt = data["Station receipt.png"];
  const status = await owner.post("/actions", { op: "index", id: receipt.id });
  if (status.canRecognize) await owner.post("/actions", { op: "recognize", id: receipt.id, version: receipt.versionId, confirm: true });
  for (let i = 0; i < 90; i++) {
    const info = await owner.post("/actions", { op: "index", id: receipt.id });
    if (info.status !== "pending") break;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  const found = await owner.get("?view=search&q=HELIOTROPE");
  assert(found.items.some((r) => r.id === data["Station receipt.png"].id));
  assert.deepEqual(errors, []);
  console.log(
    "Private DOCX and PPTX page layout, restricted exports, slideshow, original fidelity, Excel layout, formulas and chart, receipt OCR, 480p switching, network failure, playback speed, scene seeking and access passed",
  );
} catch (err) {
  console.error((await page.locator("body").innerText()).slice(-800), errors);
  await snap("conversion-error");
  throw err;
} finally {
  await browser.close();
}
