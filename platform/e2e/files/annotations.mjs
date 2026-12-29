import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { documents, media } from "./fixtures.mjs";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1366, height: 910 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(8500);
const button = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => button(name).click();
const field = (name) => page.getByLabel(name, { exact: true });
const capture = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const owner = as("owner"),
  stamp = randomUUID().slice(0, 8);
const post = async (text, pattern) => {
  const section = page.locator(".files-review-selected");
  await section.filter({ hasText: pattern }).waitFor();
  const input = page.locator(".disc > .disc-compose textarea");
  await input.fill(text);
  await input.press("Enter");
  const t = page.locator("[data-file-thread]").filter({ hasText: text });
  await t.waitFor();
  return t.getAttribute("data-file-thread");
};
const rect = async () => {
  await click("Mark area");
  const el = page.locator(".files-marks[data-active=true]");
  await el.waitFor();
  const r = await el.boundingBox();
  assert(r?.height > 0);
  await page.mouse.move(r.x + r.width * 0.2, r.y + r.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * 0.6, r.y + r.height * 0.5, { steps: 5 });
  await page.mouse.up();
};
try {
  const docs = { ...(await documents()), ...(await media(page, 10)) };
  const files = {};
  const folder = await owner.post("/folders", { name: "Review " + stamp, parent: null });
  for (const name of ["Project.pdf", "Sunset.png", "Guide.md", "Forecast.xlsx"])
    files[name] = await upload(name, docs[name], { folder: folder.id });
  const wide = Buffer.from(Array.from({ length: 42 }, (_, i) => "Column " + (1 + i)).join(",") + "\n" + new Array(42).fill("42").join(","));
  await upload("Wide.csv", wide, { folder: folder.id });
  const path = origin + "/files?folder=" + folder.id;
  await page.goto(path);
  await click("Project.pdf");
  await page.locator(".pdf-letters span").first().waitFor({ state: "attached" });
  await click("Pages");
  await page.waitForFunction(() => document.querySelector(".pdf-thumb canvas")?.width > 116);
  await click("Go to page 2");
  await page.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page 2"]').waitFor();
  await capture("pdf-rail");
  await click("Bookmarks");
  await page.getByText("No internal bookmarks in this PDF.").waitFor();
  await click("Find");
  await field("Find in PDF").fill("Workshop");
  await click(/^Page 2 · \d+ match/);
  await page.locator(".pdf-match").first().waitFor();
  await capture("pdf-find");
  await click("Close navigation");
  await page
    .locator(".pdf-letters span")
    .filter({ hasText: "Workshop" })
    .dblclick({ position: { x: 28, y: 14 } });
  await click("Comment on selection");
  const thread = await post("Read this in the next workshop", /Page 2 · Marked area/);
  await click("Hide details");
  await click("Previous page");
  await click("Next page");
  await page.locator(".files-marks button").first().waitFor();
  await page.locator(".files-marks button").first().click();
  await page.locator("[data-file-thread][data-active=true]").waitFor();
  await click("Zoom in");
  await page.locator(".files-marks span").waitFor();
  await capture("pdf-comment");
  await click("Close preview");
  await click("Project.pdf");
  await page.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page 2"]').waitFor();
  // The transparent text selection layer and canvas share the new viewport.
  for (const angle of [90, 180, 270, 0]) {
    await click("Rotate page clockwise");
    const page2 = page.locator('.pdf-surface[data-loaded=true][data-turn="' + angle + '"]');
    const words = page2
      .locator('.pdf-letters[data-main-rotation="' + angle + '"] span')
      .filter({ hasText: "Workshop" })
      .first();
    await words.waitFor();
    const box = await words.boundingBox(),
      paper = await page2.boundingBox();
    assert(box && paper);
    assert(
      box.x >= paper.x - 1 &&
        box.y >= paper.y - 1 &&
        box.x + box.width <= paper.x + paper.width + 1 &&
        box.y + box.height <= paper.y + paper.height + 1,
      JSON.stringify({ angle, box, paper }),
    );
    assert.equal(box.width < box.height, angle % 180 !== 0);
    if (angle === 90) await capture("pdf-rotated");
  }
  await field("Page number").fill("1");
  await field("Page number").press("Enter");
  await page.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page 1"]').waitFor();
  await page.keyboard.press("PageDown");
  await page.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page 2"]').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await click("Pages");
  await button("Go to page 1").waitFor();
  await capture("pdf-phone");
  await click("Go to page 1");
  await page.locator(".pdf-rail").waitFor({ state: "hidden" });
  await click("Close preview");
  await page.setViewportSize({ width: 1366, height: 910 });
  await click("Sunset.png");
  await page.waitForFunction(() => document.querySelector(".files-picture img")?.naturalWidth === 640);
  await click("Rotate");
  await rect();
  await post("Check the color here", /Marked area/);
  await click("Rotate");
  await page.locator(".files-review-jump").click();
  await page.locator(".files-marks span").waitFor();
  await capture("photo-region");
  await click("Close preview");
  await click("Guide.md");
  await page.locator(".files-paper strong").click();
  await click("Comment on paragraph 2");
  await post("A second source?", /Paragraph 2/);
  await click("Close preview");
  await click("Wide.csv");
  const cell = page.locator('[data-cell="0-0"]');
  await cell.click();
  for (let n = 0; n < 14; n++) await page.keyboard.press("ArrowRight");
  await page.locator('[data-cell="0-14"]:focus').waitFor();
  assert((await page.locator(".files-grid-body").evaluate((el) => el.scrollLeft)) > 0);
  await click("Close preview");
  await click("Forecast.xlsx");
  await page.getByRole("combobox", { name: "Worksheet", exact: true }).selectOption({ label: "Costs" });
  await page.locator('[data-cell="0-1"]').click();
  await page.keyboard.press("Enter");
  await post("Recheck these costs", /Sheet 2 · B1/);
  await page.getByRole("combobox", { name: "Worksheet", exact: true }).selectOption({ label: "Review" });
  await page.locator(".files-review-jump").click();
  await page.locator('[data-cell="0-1"]').waitFor();
  await capture("review-cell");
  await click("Close preview");
  const old = files["Project.pdf"];
  await upload("Project.pdf", docs["Project.pdf"], { folder: folder.id, replace: old.id, baseVersionId: old.versionId });
  await page.goto(origin + "/files?item=" + encodeURIComponent(old.urn) + "&details=1&thread=" + thread);
  await page
    .locator("[data-active=true] .files-review-jump")
    .filter({ hasText: /older · Page 2/ })
    .waitFor();
  await page.locator(".files-marks span").waitFor();
  await capture("review-older");
  assert.deepEqual(errors, []);
  console.log(
    "PDF navigation, passage and image annotations, keyboard sheet review, private resume and revision-aware comment links passed",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-850), errors);
  await capture("annotations-error");
  throw e;
} finally {
  await browser.close();
}
