import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { documents, media } from "./fixtures.mjs";

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required"],
});
const ctx = await browser.newContext({
  viewport: { width: 1340, height: 878 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-fixture-person": "other" },
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(15000);
const unexpected = [];
await page.route("https://**/*", (route) => {
  unexpected.push(new URL(route.request().url()).hostname);
  return route.abort();
});
const test = as("other");
const run = randomUUID().slice(0, 8);
const stage = page.locator(".files-stage");
const button = (name) => page.getByRole("button", { name, exact: true });
const field = (name) => page.getByLabel(name, { exact: true });
const click = (name) => button(name).click();
const close = async () => {
  await click("Close preview");
  await stage.waitFor({ state: "hidden" });
};
const open = async (name) => {
  await click(name);
  await stage.waitFor();
};
const docText = async (s) => stage.getByText(s, { exact: true }).first().waitFor();

try {
  const folder = await test.post("/folders", { name: "Reader tests " + run, parent: null });
  const samples = { ...(await documents()), ...(await media(page, 1600)) };
  const ids = {};
  for (const [name, data] of Object.entries(samples)) ids[name] = await upload(name, data, { folder: folder.id }, test);
  const place = origin + "/files?folder=" + folder.id;
  await page.goto(place, { waitUntil: "domcontentloaded" });
  for (const [name, check] of [
    ["Search.ts", () => stage.locator('[data-token="keyword"]').first().waitFor()],
    ["Guide.md", () => stage.locator(".files-paper strong").getByText("research").waitFor()],
    ["Data.tsv", () => stage.getByText(/First\s+second/).waitFor()],
    ["Empty.txt", () => stage.getByText(/Empty file/).waitFor()],
    ["Slides.pptx", () => docText("Study locations")],
    ["Open document.odt", () => docText("Meeting notes")],
    ["Offline.binary", () => stage.getByText(/Preview unavailable/).waitFor()],
    ["Broken.docx", () => stage.getByText(/Preview unavailable/).waitFor()],
  ]) {
    await open(name);
    await check();
    assert.equal(await page.evaluate(() => !!window.inDocument), false);
    await close();
  }
  assert(!unexpected.includes("images.example.test"));
  console.log("Code, Markdown, TSV, empty, PowerPoint, OpenDocument, unsupported and malformed previews passed");

  await open("Archive.zip");
  await stage.getByRole("button", { name: /^Research/ }).click();
  await docText("Overview.txt");
  const [download] = await Promise.all([page.waitForEvent("download"), stage.getByRole("button", { name: "Download" }).click()]);
  assert.equal(await readFile(await download.path(), "utf8"), "Archive copy");
  await click("Save to Files");
  await click("Save copy");
  await page.getByText(/Saved Overview.txt/).waitFor();
  await close();
  await open("Archive.zip");
  await click("Extract all");
  const confirm = page.getByRole("dialog", { name: "Extract all files?" });
  await confirm.getByText(/Only me/).waitFor();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await click("Extract all");
  const beforeExtraction = new Set((await test.get("?space=private")).items.map((i) => i.id));
  await click("Extract files");
  await page.getByText("2 files uploaded", { exact: true }).waitFor();
  const personalRoot = await test.get("?space=private");
  const saved = personalRoot.items.find((i) => i.name === "Archive" && i.kind === "folder" && !beforeExtraction.has(i.id));
  const savedChildren = await test.get("?folder=" + saved.id);
  assert(savedChildren.items.some((i) => i.name === "Notes.md"));
  const research = savedChildren.items.find((i) => i.name === "Research");
  const nested = (await test.get("?folder=" + research.id)).items.find((i) => i.name === "Overview.txt");
  assert.equal(await (await test.request("/files/" + nested.id + "/content")).text(), "Archive copy");
  console.log("Extracting a whole ZIP into a private, nested folder with intact bytes and cancellation passed");
  await page.goto(place, { waitUntil: "domcontentloaded" });

  await open("Project.pdf");
  await page.waitForFunction(() => document.querySelector("canvas[aria-label='Page 1']")?.width > 300);
  await click("Next page");
  await docText("Page 2 of 2");
  await click("Text");
  await stage.getByText(/Workshop schedule/).waitFor();
  await close();

  await open("Sunset.png");
  await page.waitForFunction(() => document.querySelector(".files-picture img")?.naturalWidth === 640);
  await click("Rotate");
  await click("Zoom in");
  await docText("125%");
  await click("Previous file");
  await page.locator(".files-window-head h2").filter({ hasNotText: "Sunset.png" }).waitFor();
  await close();
  for (const [name, tag] of [
    ["Motion.webm", "video"],
    ["Sound check.wav", "audio"],
  ]) {
    await open(name);
    const player = stage.locator(tag);
    await player.waitFor();
    await player.evaluate(async (element) => {
      element.muted = true;
      await element.play();
    });
    await page.waitForFunction((tag) => document.querySelector(".files-stage " + tag)?.currentTime > 0.03, tag);
    if (tag === "audio") {
      // 12.8 MB of silent PCM spans multiple R2 parts and preview reads.
      const duration = await player.evaluate((element) => element.duration);
      assert(Math.abs(duration - 1600) < 0.1);
      for (const target of [1490, 36]) {
        await player.evaluate((element, at) => {
          element.currentTime = at;
        }, target);
        await page.waitForFunction((at) => {
          const audio = document.querySelector(".files-stage audio");
          return audio && !audio.seeking && !audio.paused && audio.currentTime > at + 0.03 && audio.currentTime < at + 10;
        }, target);
      }
    }
    await close();
  }
  console.log("ZIP download and extraction, PDF pages and text, gallery zoom and rotation, video playback and bidirectional audio seeking passed");

  const doc = "Brief " + run + ".txt",
    sheet = "Costs " + run + ".csv";
  await open("Brief.docx");
  await click("Edit a text copy");
  const body = field("Text file content");
  assert((await body.inputValue()).includes("Workshop proposal"));
  await field("File name").fill(doc);
  await body.fill("Edited proposal");
  await click("Cancel");
  await click("Keep editing");
  assert.equal(await body.inputValue(), "Edited proposal");
  await click("Create");
  await docText("Edited proposal");
  await close();
  await open("Forecast.xlsx");
  await docText("Team");
  await click("Find");
  await field("Find in workbook").fill("travel");
  await stage.locator("td[data-highlight=true]").getByText("Travel").waitFor();
  assert.equal(await field("Worksheet").inputValue(), "1");
  await field("Cell address").fill("C999");
  await click("Go to cell");
  await stage.getByText("Cell outside this sheet").waitFor();
  await field("Cell address").fill("b1");
  await field("Cell address").press("Enter");
  await stage.locator("td[data-highlight=true]").getByText("27").waitFor();
  await click("Close find");
  await field("Worksheet").selectOption({ label: "Costs" });
  await docText("Travel");
  await click("Edit a CSV copy");
  await field("File name").fill(sheet);
  assert.equal(await field("B1").inputValue(), "27");
  await click("+ Column");
  await field("B1").fill("50");
  await field("B1").press("Tab");
  assert(await field("C1").evaluate((input) => input === document.activeElement));
  await click("Create");
  await docText("50");
  await close();
  const mine = await test.get("?space=private");
  for (const name of ["Overview.txt", doc, sheet]) assert(mine.items.some((item) => item.name === name));
  for (const name of ["Forecast.xlsx", "Brief.docx"]) {
    const original = ids[name];
    const response = await test.request("/files/" + original.id + "/content");
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), samples[name]);
  }
  console.log("Private copies of document text and a selected worksheet, cached values, navigation and original bytes passed");

  await page.setViewportSize({ width: 360, height: 740 });
  await click("Grid");
  await page.locator(".files-browser[data-layout=grid]").waitFor();
  const fits = async () => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(overflow <= 1, "Layout overflow on mobile");
  };
  await fits();
  await open("Forecast.xlsx");
  await docText("Team");
  await click("Details");
  await fits();
  await click("Hide details");
  await close();
  await click("List");
  await field("Select Search.ts").check();
  await button("Move to trash").scrollIntoViewIfNeeded();
  await fits();
  await click("Clear selection");
  assert.deepEqual(errors, []);
  console.log("Mobile grid, list, selection and preview details passed");
} finally {
  await browser.close();
}
