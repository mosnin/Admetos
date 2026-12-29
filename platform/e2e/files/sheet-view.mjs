import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { documents, bytes } from "./fixtures.mjs";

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
const cell = (r, c) => stage.locator('td[data-cell="' + r + "-" + c + '"]');
const button = (name, root = stage) => root.getByRole("button", { name, exact: true });
const dialog = (name) => page.getByRole("dialog", { name, exact: true });
const summary = stage.locator(".files-sheet-summary");
const open = (file, p = page) => p.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
async function snap(id, p = page) {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/sheet-" + engine + "-" + id + ".png", animations: "disabled" });
}
async function check(id, root = stage) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await snap(id);
  const overflow = await root.evaluate((el) =>
    [
      el,
      ...el.querySelectorAll(
        ".files-reader,.files-reader-tools,.files-sheet-summary,.files-filter-rows,.files-sheet-view,.files-filter-rule,.files-select-cells",
      ),
    ]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => [e.className, e.scrollWidth - e.clientWidth]),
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
const filters = dialog("Filter and sort");
async function filter() {
  await button("Filter and sort").click();
  await filters.getByRole("combobox", { name: /Sort by/ }).selectOption("2");
  await filters.getByRole("combobox", { name: /Direction/ }).selectOption("down");
  await filters.getByLabel("Column 1", { exact: true }).selectOption("1");
  await filters.getByLabel("Value 1", { exact: true }).fill("West");
  await button("Add condition", filters).click();
  await filters.getByLabel("Column 2", { exact: true }).selectOption("2");
  await filters.getByLabel("Comparison 2", { exact: true }).selectOption("atLeast");
  assert.equal(await button("Apply view", filters).isDisabled(), true);
  await filters.getByLabel("Value 2", { exact: true }).fill("5");
  await filters.getByText("3 matching rows", { exact: true }).waitFor();
  await check(page.viewportSize().width < 500 ? "phone-filter" : "filter", filters);
  const inside = await filters.evaluate((el) => {
    const a = el.getBoundingClientRect();
    return [el.querySelector("h2"), el.querySelector(":scope > div > div:last-child > button:last-child")].every((node) => {
      const r = node.getBoundingClientRect();
      return r.top >= a.top && r.bottom <= a.bottom;
    });
  });
  assert(inside, "Keep filter dialog title and actions visible");
  await button("Apply view", filters).click();
  await button("Clear view").waitFor();
  assert.deepEqual(await stage.locator("tbody th").allTextContents(), ["1", "4", "6", "2"]);
}
async function select(address, hidden) {
  await button("Select cells").click();
  const pick = dialog("Select cells"),
    input = pick.getByLabel("Cell or range");
  const submit = button("Select range", pick);
  if (hidden) {
    await input.fill(hidden);
    assert.equal(await submit.isDisabled(), true);
  }
  await input.fill(address);
  await submit.click();
  await summary.waitFor();
}
try {
  const source =
    "Place,Region,Hours,Label\nLake,West,8,open\nHarbor,East,6,@ship\nCabin,West,24,=2+3\nHill,West,3,closed\nDunes,West,14,green";
  const file = await upload("Field hours " + tag + ".csv", bytes(source), { space: "private" });
  await open(file);
  await filter();
  await cell(1, 2).click();
  await button("Comment on C4").waitFor();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await summary.getByText("C4:C2", { exact: true }).waitFor();
  assert.equal(await stage.locator('td[data-selected="true"]').count(), 3);
  await summary.getByText("Sum 46", { exact: true }).waitFor();
  await check("summary");
  await page.keyboard.press("Escape");
  await summary.waitFor({ state: "hidden" });
  await cell(1, 0).click();
  await cell(3, 1).click({ modifiers: ["Shift"] });
  await summary.getByText("6 cells", { exact: true }).waitFor();
  await button("Clear selection").click();
  const center = async (el) => {
    const b = await el.boundingBox();
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  const start = await center(cell(1, 1)),
    end = await center(cell(2, 3));
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...end, { steps: 8 });
  await page.mouse.up();
  await summary.getByText("B4:D6", { exact: true }).waitFor();
  await select("A4:D2", "C2:C3");
  await summary.getByText("12 cells", { exact: true }).waitFor();
  const expected = "Cabin\tWest\t24\t'=2+3\nDunes\tWest\t14\tgreen\nLake\tWest\t8\topen";
  if (engine === "chromium") {
    await button("Copy values").click();
    await summary.getByText("Copied values", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
    await cell(3, 3).focus();
    await page.evaluate(() => navigator.clipboard.writeText("initial"));
    await page.keyboard.press("Control+c");
    await page.waitForFunction(async (text) => (await navigator.clipboard.readText()) === text, expected);
  }
  await button("Clear selection").click();
  await cell(1, 2).click();
  await page.keyboard.press("Enter");
  await page
    .locator(".files-review-selected")
    .filter({ hasText: /Sheet 1 · C4/ })
    .waitFor();
  const input = page.locator(".disc > .disc-compose textarea");
  await input.fill("Check the cabin total");
  await input.press("Enter");
  const thread = page.locator("[data-file-thread]").filter({ hasText: "Check the cabin total" });
  await thread.waitFor();
  await thread.locator(".files-review-jump").click();
  await stage.locator('[data-cell="3-2"][data-highlight=true]').waitFor();
  assert.equal(await cell(3, 2).textContent(), "24");
  // Leave the comment panel before navigating so in-flight room
  // refreshes have a chance to finish in WebKit.
  await button("Close preview", page).click();
  await stage.waitFor({ state: "hidden" });
  await page.waitForLoadState("networkidle");
  await open(file);
  await page.setViewportSize({ width: 320, height: 702 });
  await page.emulateMedia({ colorScheme: "dark" });
  await filter();
  await select("C4:C2");
  await check("phone");
  await button("Clear view").click();
  await cell(2, 0).click();
  await page.keyboard.press("Control+f");
  await page.getByLabel("Find in workbook", { exact: true }).fill("Harbor");
  await stage.locator('[data-cell="2-0"][data-highlight=true]').waitFor();
  assert.equal(await (await owner.request("/files/" + file.id + "/content?v=" + file.versionId)).text(), source);
  await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await owner.post("/actions", { op: "delivery", id: file.id, set: { scope: "readers", actions: ["copy"], revision: 0 } });
  const member = await actor("member");
  await open(file, member);
  const other = member.locator(".files-stage");
  await other.locator('td[data-cell="1-0"]').click();
  await member.keyboard.press("Control+a");
  await other.locator(".files-sheet-summary").getByText("24 cells", { exact: true }).waitFor();
  assert.equal(await button("Copy values", other).count(), 0);
  if (engine === "chromium") {
    await member.evaluate(() => navigator.clipboard.writeText("unchanged"));
    await member.keyboard.press("Control+c");
    assert.equal(await member.evaluate(() => navigator.clipboard.readText()), "unchanged");
  }
  await member.waitForLoadState("networkidle");
  await member.close();
  await page.setViewportSize({ width: 1180, height: 810 });
  const wide = await upload(
    "Wide " + tag + ".tsv",
    bytes(Array.from({ length: 80 }, (_, r) => Array.from({ length: 26 }, (_, x) => String(r + x)).join("\t")).join("\n")),
    { space: "private" },
  );
  await open(wide);
  await select("X75");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  await summary.getByText("X75:Y76", { exact: true }).waitFor();
  await stage.locator('[data-cell="75-24"]:focus').waitFor();
  await select("X74:Z77");
  await summary.getByText("12 cells", { exact: true }).waitFor();
  const book = await upload("Forecast " + tag + ".xlsx", (await documents())["Forecast.xlsx"], { space: "private" });
  await open(book);
  const tabs = stage.getByRole("combobox", { name: "Worksheet", exact: true });
  await tabs.selectOption({ label: "Costs" });
  await select("A1:B1");
  await summary.getByText("Sum 27", { exact: true }).waitFor();
  await tabs.selectOption({ label: "Review" });
  await summary.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "personal filters, visible ranges, totals, guarded copy, source cell comments, unchanged CSV, paged TSV and workbook tabs passed",
  );
} catch (e) {
  await snap("failure").catch(() => {});
  if (errors.length) console.error(errors);
  throw e;
} finally {
  await browser.close();
}
