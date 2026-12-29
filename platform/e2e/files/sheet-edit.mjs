import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { bytes } from "./fixtures.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const owner = as("owner"),
  tag = randomUUID().slice(0, 7);
const errors = [];
async function actor(person) {
  const page = await browser.newPage({
    extraHTTPHeaders: { "x-fixture-person": person },
    viewport: { width: 1310, height: 840 },
    reducedMotion: "reduce",
    permissions: engine === "chromium" ? ["clipboard-read", "clipboard-write"] : [],
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(14000);
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  return page;
}
const page = await actor("owner"),
  stage = page.locator(".files-stage");

const editor = page.locator(".files-window[data-editor=true]");
const cell = (name) => editor.getByLabel(name, { exact: true });
const button = (name, root = editor) => root.getByRole("button", { name, exact: true });
const popup = () => page.getByRole("dialog", { name: "Edit range", exact: true });
const snap = async (id) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/grid-edit-" + engine + "-" + id + ".png", animations: "disabled" });
};
async function check(id, root) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await snap(id);
  const overflow = await root.evaluate((el) =>
    [el, ...el.querySelectorAll(".files-reader,.files-reader-tools,.files-range-editor,.files-window-head,.files-filter-order")]
      .filter((x) => x.scrollWidth > x.clientWidth + 1)
      .map((x) => [x.className, x.scrollWidth - x.clientWidth]),
  );
  assert.deepEqual(overflow, [], id);
  if (engine === "chromium") {
    const issues = await root.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(issues, [], id);
  }
}
const bulk = async (range, mode) => {
  await button("Edit range").click();
  const d = popup();
  await d.getByLabel("Cell or range").fill(range);
  await d.getByRole("combobox", { name: /Action/ }).selectOption(mode);
  return d;
};
const accept = async (message, name = "Apply changes") => {
  const d = popup();
  await d.getByRole("status").filter({ hasText: message }).waitFor();
  await button(name, d).click();
  await d.waitFor({ state: "hidden" });
};
const verify = async (name, expected) => assert.equal(await cell(name).inputValue(), expected, name);
const save = async () => {
  await button("Save version").click();
  await stage.getByText("Lake", { exact: true }).waitFor();
};
const read = async (file, old = false) =>
  Buffer.from(await (await owner.request("/files/" + file.id + "/content" + (old ? "?v=" + file.versionId : ""))).arrayBuffer()).toString(
    "utf8",
  );
try {
  const original = '\ufeffPlace,Hours,Color\r\nLake,8,Blue\r\n"Harbor, west",34,Red\r\nRiver,10,Blue';
  const file = await upload("Review " + tag + ".csv", bytes(original), { space: "private" });
  await page.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
  await button("Edit sheet", stage).click();
  await cell("B2").fill("27");
  await cell("B3").fill("30");
  await page.keyboard.press("Control+z");
  await verify("B3", "34");
  await page.keyboard.press("Control+z");
  await verify("B2", "8");
  await page.keyboard.press("Control+Shift+z");
  await verify("B2", "27");
  await page.keyboard.press("Control+y");
  await verify("B3", "30");
  await cell("B2").focus();
  const paste = '11\tGold\n12\t"Red\tBlue"\n';
  if (engine === "chromium") {
    await page.evaluate((s) => navigator.clipboard.writeText(s), paste);
    await page.keyboard.press("Control+v");
  } else {
    await cell("B2").evaluate((input, data) => {
      const e = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "clipboardData", { value: { getData: () => data } });
      input.dispatchEvent(e);
    }, paste);
  }
  await button("Undo paste").waitFor();
  await verify("C3", "Red\tBlue");
  await button("Undo paste").click();
  await verify("C3", "Red");
  await button("Redo paste").click();
  await verify("B3", "12");
  await bulk("B2:B4", "down");
  await accept("Change 2 cells");
  await verify("B4", "11");
  const colors = await bulk("C2:C4", "replace");
  await colors.getByLabel("Find text").fill("Blue");
  await colors.getByLabel("Replace with").fill("Amber");
  await colors.getByRole("status").filter({ hasText: "Change 2 cells" }).waitFor();
  await check("replace", colors);
  await accept("Change 2 cells");
  await verify("C3", "Red\tAmber");
  await verify("C4", "Amber");
  await bulk("C3:C4", "removeRows");
  await accept("Delete 2 rows", "Delete rows");
  assert.equal(await cell("A3").count(), 0);
  await button("Undo deletion").click();
  await verify("A3", "Harbor, west");
  await bulk("B2:C2", "insertColumns");
  await accept("Insert 2 columns");
  await verify("E4", "Amber");
  await cell("D1").click();
  await button("Remove D").click();
  await verify("D1", "Color");
  await page.keyboard.press("Control+z");
  await verify("D1", "Hours");
  await button("Undo insertion").click();
  await verify("C1", "Color");
  await cell("B2").click();
  await button("Sort rows…").click();
  const sort = page.getByRole("dialog", { name: "Sort rows", exact: true });
  await button("Sort rows", sort).click();
  await button("Undo sort").click();
  assert.equal(await button("Redo insertion").count(), 0);
  await page.setViewportSize({ width: 320, height: 692 });
  await check("phone", editor);
  assert((await editor.locator(".files-reader-tools").first().boundingBox()).height < 122, "Keep the editing toolbar compact on phones");
  const select = editor.getByRole("combobox", { name: "Rows and columns" });
  await select.selectOption({ label: "Add row at end" });
  await verify("A5", "");
  await button("Undo insertion").click();
  await select.selectOption({ label: "Add column at end" });
  await verify("D1", "");
  await button("Undo insertion").click();
  assert.equal(await cell("D1").count(), 0);
  const d = await bulk("C2", "value");
  await d.getByLabel("Value", { exact: true }).fill("New, gold");
  await d.getByRole("status").filter({ hasText: "Change 1 cell" }).waitFor();
  await check("phone-range", d);
  await accept("Change 1 cell");
  await verify("C2", "New, gold");
  await save();
  const published = await read(file);
  assert.equal(await read(file, true), original);
  assert.equal(published, '\ufeffPlace,Hours,Color\r\nLake,11,"New, gold"\r\n"Harbor, west",11,Red\tAmber\r\nRiver,11,Amber');
  await page.setViewportSize({ width: 1220, height: 837 });
  const tsv = await upload("Data " + tag + ".tsv", bytes("Name\tCost\nLake\t24\nTree\t60"), { space: "private" });
  await page.waitForLoadState("networkidle");
  await page.goto(origin + "/files?item=" + encodeURIComponent(tsv.urn));
  await button("Edit sheet", stage).click();
  const p = await bulk("B2:B4", "clear");
  await p.getByRole("status").filter({ hasText: "Choose cells inside this sheet" }).waitFor();
  assert.equal(await button("Apply changes", p).isDisabled(), true);
  await p.getByLabel("Cell or range").fill("B2:B3");
  await accept("Change 2 cells");
  await verify("B3", "");
  await button("Undo clear").click();
  await button("+ Row").click();
  await cell("A4").fill("East");
  await cell("B4").fill("38");
  await save();
  assert.equal(await read(tsv), "Name\tCost\nLake\t24\nTree\t60\nEast\t38");
  await page.waitForLoadState("networkidle");
  const wide = await upload(
    "Rows " + tag + ".tsv",
    bytes(Array.from({ length: 77 }, (_, r) => Array.from({ length: 26 }, (_, c) => [r + 1, c + 1].join(".")).join("\t")).join("\n")),
    { space: "private" },
  );
  await page.goto(origin + "/files?item=" + encodeURIComponent(wide.urn));
  await button("Edit sheet", stage).click();
  await button("Next rows").click();
  await button("Remove row 76").click();
  await verify("A76", "77.1");
  await button("Undo deletion").click();
  await verify("A76", "76.1");
  await editor.getByRole("combobox", { name: "Columns", exact: true }).selectOption("1");
  await button("Remove Y").click();
  await verify("Y76", "76.26");
  await button("Undo deletion").click();
  await verify("Y76", "76.25");
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "multi-step undo and redo, paste, fill, replace, inserts, deletions, sort, 320px, BOM, quoted CSV, TSV and saved version bytes passed",
  );
} catch (error) {
  await snap("failure").catch(() => {});
  if (errors.length) console.error(errors);
  throw error;
} finally {
  await browser.close();
}
