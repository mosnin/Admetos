import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { as, origin } from "./local-client.mjs";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 390, height: 848 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
page.setDefaultTimeout(13000);
const id = randomUUID().slice(0, 7),
  name = "Studio expenses " + id;
const owner = as("owner");
const folder = await owner.post("/folders", { space: "workspace", name: "Team receipts " + id });
const available = !!(await owner.get("/usage")).ocr;
if (process.env.FILES_CHECK_OCR === "1") assert.ok(available);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const field = (name) => page.getByLabel(name, { exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const render = async (word) => {
  const b64 = await page.evaluate((w) => {
    const c = document.createElement("canvas");
    c.width = 940;
    c.height = 970;
    const g = c.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 940, 970);
    g.fillStyle = "#283948";
    g.font = "bold 54px sans-serif";
    g.fillText("Harbor Records", 88, 127);
    g.font = "34px sans-serif";
    g.fillText("Studio services  /  Receipt", 88, 200);
    g.fillRect(86, 246, 750, 2);
    g.font = "bold 40px sans-serif";
    g.fillText(w, 88, 342);
    g.font = "34px sans-serif";
    g.fillText("Paper and printing", 88, 456);
    g.fillText("54.50", 729, 456);
    g.fillText("Delivery", 88, 533);
    g.fillText("12.00", 729, 533);
    g.fillRect(86, 575, 750, 2);
    g.font = "bold 38px sans-serif";
    g.fillText("TOTAL", 88, 652);
    g.fillText("66.50", 719, 652);
    g.font = "32px sans-serif";
    g.fillText("Thank you for your order.", 88, 810);
    return c.toDataURL().split(",")[1];
  }, word);
  return { name: word + ".png", mimeType: "image/png", buffer: Buffer.from(b64, "base64") };
};
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let scans = 0;
page.on("request", (r) => {
  if (r.url().endsWith("/scans")) scans++;
});
try {
  await page.goto(origin + "/files?folder=" + folder.id);
  await click("New");
  await page.getByRole("menuitem", { name: "Scan document", exact: true }).click();
  assert.equal(await field("Take scan photo").getAttribute("capture"), "environment");
  const first = await render("PARCHMENT"),
    second = await render("WINTERGREEN");
  await field("Choose scan photos").setInputFiles([first, second]);
  await click("Move earlier");
  await click("Rotate");
  await click("Rotate");
  await click("Rotate");
  await click("Rotate");
  await page.getByText("Crop controls", { exact: true }).click();
  await field("Crop left").press("ArrowRight");
  assert.equal(await field("Crop left").inputValue(), "1");
  await page.getByText("Crop controls", { exact: true }).click();
  await click("Black & white");
  await field("PDF name").fill(name);
  await page
    .getByText(/Studio members can edit/)
    .last()
    .waitFor();
  await page.getByRole("checkbox", { name: "Save privately at the top of my files" }).check();
  await btn("Save PDF").scrollIntoViewIfNeeded();
  await snap("scan-phone");
  assert.equal(scans, 0);
  await click("Save PDF");
  await page.getByRole("dialog", { name: "Scan document" }).waitFor({ state: "hidden", timeout: 100000 });
  assert.equal(scans, Number(available));
  const record = (await owner.get("?view=search&q=" + id)).items.find((row) => row.name === name + ".pdf");
  assert.ok(record);
  assert.equal(record.space, "private");
  await as("member").request("/files/" + record.id, undefined, 404);
  const body = Buffer.from(await (await owner.request("/files/" + record.id + "/content")).arrayBuffer());
  if (process.env.FILES_OFFICE_DIR) await writeFile(process.env.FILES_OFFICE_DIR + "/Studio scan.pdf", body);
  await page.goto(origin + "/files?" + new URLSearchParams({ item: record.urn }));
  await page.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page 1"]').waitFor();
  await page.getByText("Page 1 of 2", { exact: true }).first().waitFor({ state: "attached" });
  await snap("scan-output");
  if (available) {
    await click("Find");
    await field("Find in PDF").fill("WINTERGREEN");
    await btn(/^Page 1 · \d+ match/).waitFor();
    for (let n = 0; n < 12; n++) {
      const search = await owner.get("?view=search&q=WINTERGREEN");
      if (search.items.some((i) => i.id === record.id)) break;
      if (n === 11) assert.fail("OCR search did not include the scanned receipt");
      await page.waitForTimeout(500);
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    "Camera capture input, 2 pages, reorder, rotate, crop, contrast, private destination, PDF preview" +
      (available ? ", OCR text and search" : "") +
      " passed",
  );
} catch (e) {
  await snap("scan-error");
  console.error((await page.locator("body").innerText()).slice(-680), errors);
  throw e;
} finally {
  await browser.close();
}
