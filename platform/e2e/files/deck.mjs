import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { as, origin } from "./local-client.mjs";
const owner = as("owner"),
  tag = randomUUID().slice(0, 7),
  name = "Coast " + tag + ".pptx";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const context = await browser.newContext({ viewport: { width: 1460, height: 950 }, reducedMotion: "reduce", hasTouch: true });
const page = await context.newPage();
const errors = [];
page.setDefaultTimeout(14000);
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => {
  if (m.type() === "error" && !m.text().includes("501") && /CSP|failed|Content Security|Error:|react/i.test(m.text()))
    console.error(m.text().slice(0, 190));
});
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) console.log(name);
  await btn(name).click();
};
const field = (name) => page.getByLabel(name, { exact: true });
const value = (text) => field("Object text").fill(text);
const choose = (index) => field("Object").selectOption(String(index));
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const save = async (name) => {
  await click(name);
  await btn(name).waitFor({ state: "detached" });
};
const stage = page.locator(".deck-holder .deck-stage");
async function read() {
  await btn("Text view").or(page.locator(".deck-reader")).first().waitFor();
  if (await btn("Text view").count()) await click("Text view");
  await page.locator(".deck-reader").waitFor();
}
async function chart() {
  const base64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 960;
    c.height = 360;
    const g = c.getContext("2d");
    g.fillStyle = "#f8f6ec";
    g.fillRect(0, 0, 960, 360);
    const places = ["Harbor", "North Shore", "Forest", "Lookout"];
    for (const [i, n] of [46, 81, 37, 68].entries()) {
      g.fillStyle = "#1e463b";
      g.font = "bold 28px sans-serif";
      g.fillText(places[i], 36, 70 + i * 80);
      g.fillStyle = i === 1 ? "#cb4916" : "#466959";
      g.fillRect(240, 42 + i * 80, n * 7, 33);
      g.fillStyle = "#1e463b";
      g.fillText(n, 254 + n * 7, 70 + i * 80);
    }
    return c.toDataURL("image/png").split(",")[1];
  });
  return { name: "Entries.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
}
try {
  await page.goto(origin + "/files?space=private");
  await click("New");
  await page.getByRole("menuitem", { name: "Presentation · PowerPoint" }).click();
  await field("File name").click();
  await field("File name").fill(name);
  await field("Theme").selectOption("Grove");
  await value("North Shore\nVisitor survey");
  await choose(6);
  await value("April & May   /   Conservation team");
  await page.getByRole("textbox", { name: "Speaker notes", exact: true }).fill("Start with the walking routes.");
  const layer = stage.locator(".deck-layer[data-selected=true]");
  const rect = await layer.boundingBox();
  assert.ok(rect);
  await page.mouse.move(rect.x + 10, rect.y + 7);
  await page.mouse.down();
  await page.mouse.move(rect.x + 24, rect.y + 17, { steps: 6 });
  await page.mouse.up();
  assert.ok(Number(await field("Left").inputValue()) > 89);
  await click("Undo");
  assert.equal(await field("Left").inputValue(), "89");
  await click("New slide");
  await click("Key figure");
  await value("81");
  await choose(3);
  await value("Peak morning\nvisitors");
  await choose(4);
  await value("Weekend numbers reached their high point on the second Saturday.");
  await page.getByRole("textbox", { name: "Speaker notes", exact: true }).fill("Discuss the new count station.");
  await click("New slide");
  await click("Title and text");
  await value("Visits by trail");
  await choose(2);
  await click("Remove object");
  await click("Picture");
  await field("Picture file").setInputFiles(await chart());
  await field("Image description").fill("Survey counts across four trails");
  await click("Insert picture");
  await stage.getByRole("img").waitFor();
  await field("Left").fill("160");
  await field("Left").press("Enter");
  await field("Width").fill("960");
  await field("Width").press("Enter");
  await field("Top").fill("240");
  await field("Top").press("Enter");
  await click("Duplicate slide");
  await page.getByText("Slide 4 of 4").waitFor();
  await click("Move slide earlier");
  await page.getByText("Slide 3 of 4").waitFor();
  await click("Remove slide");
  await page.getByText("Slide 3 of 3").waitFor();
  await page.locator(".deck-editor .deck-mini").first().click();
  await stage.getByText(/North Shore/).waitFor();
  await page.getByText(/Private draft saved/).waitFor();
  await snap("slides");
  await click("Present");
  const screen = page.locator(".deck-screen");
  await screen.getByText(/North Shore/).waitFor();
  await page.keyboard.press("ArrowRight");
  await screen.getByText("81", { exact: true }).waitFor();

  const scaled = await screen.getByText("81", { exact: true }).evaluate((el) => {
    return [el, el.parentElement].map((n) => [getComputedStyle(n).fontSize, getComputedStyle(n).color]);
  });
  assert.ok(parseFloat(scaled[0][0]) > 80 && scaled[0][1] !== "rgb(255, 255, 255)", JSON.stringify(scaled));
  await snap("slides-show");
  await click("Blank");
  assert.equal(await screen.locator(".deck-stage").count(), 0);
  await click("Show");
  const surface = screen.locator(".deck-projector");
  await surface.dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: 450, clientY: 240 }] });
  await surface.dispatchEvent("touchend", { changedTouches: [{ identifier: 1, clientX: 50, clientY: 240 }] });
  await screen.getByText("Visits by trail").waitFor();
  await page.keyboard.press("Escape");
  await screen.waitFor({ state: "hidden" });
  await page.getByText("Slide 3 of 3").waitFor();
  await snap("slides-picture");
  await click("Cancel");
  await click("Keep draft");
  await page.locator(".files-window[data-editor=true]").waitFor({ state: "hidden" });
  await page.reload();
  await click("Files settings");
  await page.getByRole("menuitem", { name: "Private drafts", exact: true }).click();
  await page.locator(".files-working-list section").filter({ hasText: name }).getByRole("button", { name: "Resume editing" }).click();
  await page.getByText("Slide 1 of 3").waitFor();
  await save("Create presentation");
  await read();
  await click("Next slide");
  await click("Notes");
  await page.getByText("Discuss the new count station.").waitFor();
  await page.context().grantPermissions(["clipboard-write", "clipboard-read"], { origin });
  await click("Copy link to this slide");
  await page.getByText("Copied · Slide 2", { exact: true }).waitFor();
  const address = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  assert.equal(address.origin, origin);
  assert.equal(address.pathname, "/files");
  assert.deepEqual([...address.searchParams.keys()], ["workspace", "item", "version", "slide"]);
  assert.equal(address.searchParams.get("slide"), "2");
  const linked = await page.context().newPage();
  await linked.goto(address.href);
  await linked.locator(".deck-reader").getByText("2 / 3", { exact: true }).waitFor();
  await linked.getByRole("button", { name: "Notes", exact: true }).click();
  await linked.getByText("Discuss the new count station.").waitFor();
  await linked.close();
  await page.bringToFront();
  await btn("Comment on slide").waitFor();
  await click("Mark area");
  const box = await stage.locator(".files-marks[data-active=true]").boundingBox();
  assert.ok(box && box.height > 10);
  const point = (x, y) => page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 4 });
  await point(0.06, 0.18);
  await page.mouse.down();
  await point(0.44, 0.76);
  await page.mouse.up();
  await page
    .locator(".files-review-selected")
    .filter({ hasText: /Slide 2 · Marked area/ })
    .waitFor();
  const input = page.locator(".disc > .disc-compose textarea");
  await input.fill("Confirm this visitor count");
  await input.press("Enter");
  const comment = page.locator("[data-file-thread]").filter({ hasText: "Confirm this visitor count" });
  await comment.waitFor();
  const thread = await comment.getAttribute("data-file-thread");
  await stage.getByText("81", { exact: true }).waitFor();
  await page.getByText("Discuss the new count station.").waitFor();
  await click("Previous slide");
  assert.equal(await stage.locator(".files-marks span").count(), 0);
  await comment.locator(".files-review-jump").click();
  const area = stage.locator(".files-marks span");
  await area.waitFor();
  const bounds = await stage.boundingBox(),
    selected = await area.boundingBox();
  assert.ok(Math.abs(selected.width / bounds.width - 0.38) < 0.01);
  assert.ok(Math.abs(selected.height / bounds.height - 0.58) < 0.01);
  await snap("slides-region");
  const checkFrame = async () => {
    const layout = await page.evaluate(() =>
      Object.fromEntries(
        ["files-window", "files-window-frame", "files-viewer", "files-window-head", "files-view-body", "files-side", "files-stage"].map(
          (c) => {
            const el = document.querySelector("." + c),
              r = el.getBoundingClientRect();
            return [c, [Math.round(r.y), el.clientHeight, el.scrollHeight, el.scrollTop, el.scrollWidth - el.clientWidth]];
          },
        ),
      ),
    );
    if (process.env.FILES_CAPTURE_DIR) console.log(layout);
    assert.ok(layout["files-window-head"][0] >= layout["files-window"][0] - 1, JSON.stringify(layout));
    assert.ok(
      layout["files-side"][0] + layout["files-side"][1] <= layout["files-window"][0] + layout["files-window"][1] + 3,
      JSON.stringify(layout),
    );
  };
  await checkFrame();
  await page.evaluate(() => {
    window.print = () => {
      document.body.dataset.printed = "y";
    };
  });
  await click("Print current preview");
  const print = page.locator('body[data-printed="y"] .files-print-page .deck-stage');
  await print.waitFor({ state: "attached" });
  assert.match(await print.textContent(), /Peak morning/);
  assert.equal(await print.locator(".files-marks").count(), 0);
  assert.doesNotMatch(await print.textContent(), /count station|North Shore/);
  if (process.env.FILES_OFFICE_DIR)
    await writeFile(process.env.FILES_OFFICE_DIR + "/Slide print.pdf", await page.pdf({ landscape: true, printBackground: true }));
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  const result = (await owner.get("?view=search&q=" + tag)).items.find((i) => i.name === name);
  assert.ok(result);
  const bytes = async (v) => Buffer.from(await (await owner.request("/files/" + result.id + "/content?v=" + v)).arrayBuffer());
  if (process.env.FILES_OFFICE_DIR) await writeFile(process.env.FILES_OFFICE_DIR + "/Admetos deck.pptx", await bytes(result.versionId));
  await page.reload();
  await click("Edit slides");
  await page.setViewportSize({ width: 400, height: 848 });
  await page.locator(".deck-editor .deck-mini").nth(1).click();
  await value("86");
  await snap("slides-phone");
  assert.ok(await page.locator(".deck-editor").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await save("Save version");
  await read();
  await click("Next slide");
  await stage.getByText("86", { exact: true }).waitFor();
  const next = await owner.get("/files/" + result.id);
  assert.equal(next.versions.length, 2);
  await page.setViewportSize({ width: 1390, height: 900 });
  await page.goto(origin + "/files?item=" + encodeURIComponent(result.urn) + "&details=1&thread=" + thread);
  await page
    .locator(".files-review-jump")
    .filter({ hasText: /older · Slide 2 · Marked area/ })
    .waitFor();
  await stage.getByText("81", { exact: true }).waitFor();
  await area.waitFor();
  assert.equal(await stage.getByText("86", { exact: true }).count(), 0);
  await snap("slides-region-older");
  await checkFrame();
  if (process.env.FILES_OFFICE_DIR) await writeFile(process.env.FILES_OFFICE_DIR + "/Updated deck.pptx", await bytes(next.item.versionId));
  assert.deepEqual(errors, []);
  console.log(
    "Slides, revision-specific regions, editable objects, image and notes, touch, keyboard, private recovery, mobile and PPTX revisions passed",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-1050));
  console.error(errors);
  await snap("slides-failed");
  throw e;
} finally {
  await browser.close();
}
