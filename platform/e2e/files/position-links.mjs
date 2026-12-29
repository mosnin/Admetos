// A position link should identify an exact revision and a stable location.
// A private sort must never change the cell another person lands on.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { bytes, documents, silence } from "./fixtures.mjs";
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const tag = randomUUID().slice(0, 8);
const owner = as("owner");
const sample = await documents();
const button = (p, name) => p.getByRole("button", { name, exact: true });
async function open(person, width) {
  const page = await browser.newPage({
    viewport: { width, height: 832 },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": person },
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(18000);
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  return page;
}
const a = await open("owner", 1320),
  b = await open("member", 363);
let step = "prepare";
async function check(p, id) {
  const stage = p.locator(".files-stage");
  await p.evaluate(() => document.fonts.ready.then(() => true));
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/location-" + engine + "-" + id + ".png", animations: "disabled" });
  const overflow = await stage.evaluate((el) =>
    [el, ...el.querySelectorAll(".files-position-copy,.files-reader-tools")]
      .filter((node) => node.scrollWidth > node.clientWidth + 1)
      .map((node) => node.className),
  );
  assert.deepEqual(overflow, [], id);
  if (engine === "chromium") {
    const violations = await stage.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(violations, [], id);
  }
}
async function address(page, file, kind, position) {
  const btn = button(page, "Copy link to this " + kind);
  await btn.click();
  const input = page.getByRole("textbox", { name: "Link to this " + kind, exact: true });
  const url = new URL(await input.inputValue());
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, "/files");
  assert.equal(url.hash, "");
  assert.deepEqual(Object.fromEntries(url.searchParams), { workspace: "org_studio", item: file.urn, version: file.versionId, ...position });
  assert(await input.evaluate((el) => el.selectionStart === 0 && el.selectionEnd === el.value.length));
  await check(page, step + "-manual");
  await input.press("Escape");
  await input.waitFor({ state: "hidden" });
  assert(await btn.evaluate((el) => el === document.activeElement));
  return url.href;
}
try {
  const directory = await owner.post("/folders", { name: "Studio " + tag, space: "private" });
  const share = await owner.post("/items/" + directory.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  const add = async (name, data) => {
    const file = await upload(tag + " " + name, data, { folder: directory.id });
    await a.goto(origin + "/files?folder=" + directory.id + "&item=" + encodeURIComponent(file.urn));
    return file;
  };
  step = "sort";
  const csv = await add("Research.csv", bytes("Location,Count\nCove,15\nRiver,22\nHarbor,42\n"));
  await button(a, "Filter and sort").click();
  const view = a.getByRole("dialog", { name: "Filter and sort", exact: true });
  await view.getByRole("combobox", { name: /Sort by/ }).selectOption("1");
  await view.getByRole("combobox", { name: /Direction/ }).selectOption("down");
  await button(view, "Apply view").click();
  const first = a.locator('[data-cell="1-1"]');
  await first.filter({ hasText: "42" }).click();
  const sorted = await address(a, csv, "cell", { worksheet: "1", cell: "4.2" });
  await b.goto(sorted);
  await b.locator('[data-highlight=true][data-cell="3-1"]').filter({ hasText: "42" }).waitFor();
  await check(b, "cell");
  step = "workbook";
  const book = await add("Costs.xlsx", sample["Forecast.xlsx"]);
  const tab = a.getByLabel("Worksheet", { exact: true });
  await tab.selectOption({ label: "Costs" });
  await a.locator('[data-cell="0-1"]').filter({ hasText: "27" }).click();
  const cell = await address(a, book, "cell", { worksheet: "2", cell: "1.2" });
  await b.goto(cell);
  await b.locator('[data-highlight=true][data-cell="0-1"]').filter({ hasText: "27" }).waitFor();
  step = "pdf";
  const file = await add("Schedule.pdf", sample["Project.pdf"]);
  await button(a, "Next page").click();
  await a.locator('canvas[aria-label="Page 2"]').waitFor();
  const link = await address(a, file, "page", { page: "2" });
  await b.goto(link);
  await b.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page 2"]').waitFor();
  await check(b, "page");
  step = "audio";
  const sound = await add("Field recording.wav", silence(30));
  await button(a, "Forward 10 seconds").click();
  const audio = await address(a, sound, "time", { time: "10000" });
  await b.goto(audio);
  await b.waitForFunction(() => {
    const el = document.querySelector(".files-stage audio");
    return el && el.paused && Math.abs(el.currentTime - 10) < 0.05;
  });
  await check(b, "audio");
  step = "phone";
  await address(b, sound, "time", { time: "10000" });
  step = "revoked";
  await owner.post("/shares/" + share.share.id + "/revoke");
  await b.goto(sorted);
  await b.getByRole("heading", { name: "Item unavailable" }).waitFor();
  assert.equal(await b.locator("[data-cell]").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Position links, manual copy, sorted source cell, second worksheet, PDF, audio, phone, focus, role and revocation passed",
  );
} catch (e) {
  console.error(step, errors, (await a.locator("body").innerText()).slice(-310), (await b.locator("body").innerText()).slice(-200));
  if (process.env.FILES_CAPTURE_DIR)
    for (const [i, p] of [a, b].entries())
      await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/location-" + engine + "-failed" + i + ".png" });
  throw e;
} finally {
  await browser.close();
}
