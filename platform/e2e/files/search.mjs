import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";
const tag = "shore" + randomUUID().slice(0, 6);
const misspelled = "shroe" + tag.slice(5);
const owner = as("owner");
const folder = await owner.post("/folders", { name: "Archive " + tag, space: "workspace" });
const one = "Budget " + tag + ".txt",
  two = "Notes " + tag + ".txt",
  three = "Draft " + tag + ".csv";
await upload(one, Buffer.from("Analysis: coastal budget estimates"), { folder: folder.id });
await upload(two, Buffer.from("Analysis: coastal large budget plans"), { folder: folder.id });
await upload(three, Buffer.from("Field,Value\nCoastal budget,350"), { folder: folder.id }, as("member"));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1366, height: 910 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.setDefaultTimeout(13000);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = async (name) => btn(name).click();
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ animations: "disabled", path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const search = page.getByRole("searchbox");
const q = () => new URL(page.url()).searchParams.get("q");
const run = async (text) => {
  const response = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return url.pathname === "/api/drive" && url.searchParams.get("q") === text;
  });
  await search.fill(text);
  await search.press("Enter");
  const result = await response;
  assert.equal(result.status(), 200);
  return result.json();
};
try {
  await page.goto(origin + "/files?space=workspace");
  await search.waitFor();
  const results = await run(misspelled);
  assert.equal(results.suggestion, tag);
  await btn(tag).waitFor();
  await snap("search-correct");
  await click(tag);
  await btn(two).waitFor();
  await click("Undo correction");
  await btn(tag).waitFor();
  assert.equal(q(), misspelled);
  const byPath = await run("Archive " + tag + "/Budget");
  assert.deepEqual(
    byPath.items.map((d) => d.name),
    [one],
  );
  await page.getByText("Folder and name", { exact: true }).waitFor();
  const phrase = await run('"coastal budget" within:' + folder.id);
  assert.deepEqual(phrase.items.map((d) => d.name).sort(), [one, three].sort());
  await btn(one).waitFor();
  assert.equal(await btn(two).count(), 0);
  await page.getByLabel("Type", { exact: true }).selectOption("sheet");
  await btn("Remove Spreadsheets").waitFor();
  assert.match(q(), /type:sheet/);
  await page.reload();
  await btn(three).waitFor();
  assert.equal(await btn(one).count(), 0);
  await click("Remove Spreadsheets");
  await btn(one).waitFor();
  await click("Clear search");
  await search.fill(tag + " from:le");
  await page.getByRole("option", { name: /Added by Lena/ }).waitFor();
  await snap("search-hints");
  await search.press("ArrowDown");
  await search.press("Enter");
  await btn("Remove By Lena").waitFor();
  await btn(three).waitFor();
  assert.equal(q(), tag + " from:usr_lena");
  assert.equal(await btn(one).count(), 0);
  await search.fill(tag + " type:she");
  await page.getByRole("option", { name: /File type Spreadsheets/ }).click();
  await btn("Remove Spreadsheets").waitFor();
  await btn("Remove By Lena").waitFor();
  await page.reload();
  await btn(three).waitFor();
  await click("Grid");
  await page.locator(".files-browser[data-layout=grid]").waitFor();
  await page.waitForFunction(() => document.querySelector(".files-emblem")?.clientWidth > 80);
  await snap("search-team");
  await click("List");
  await page.locator(".files-browser[data-layout=list]").waitFor();
  await snap("search-list");
  await page.getByLabel("Type", { exact: true }).focus();
  await page.keyboard.press("/");
  assert.equal(await search.evaluate((n) => n === document.activeElement), true);
  await page.setViewportSize({ width: 390, height: 844 });
  await click("Clear search");
  await search.fill(tag + " @Le");
  await page.getByRole("option", { name: /Added by Lena/ }).waitFor();
  await snap("search-mobile");
  await page.getByRole("option", { name: /Added by Lena/ }).click();
  await btn(three).waitFor();
  assert.deepEqual(errors, []);
  console.log("Accessible spelling suggestion and undo, folder path, phrase, type, member and mobile filters passed");
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-850), q(), errors);
  await snap("search-failed");
  throw e;
} finally {
  await browser.close();
}
