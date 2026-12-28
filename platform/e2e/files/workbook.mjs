import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const owner = as("owner"),
  tag = randomUUID().slice(0, 7);
const name = "Trail visits " + tag + ".xlsx";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({
  viewport: { width: 1460, height: 950 },
  reducedMotion: "reduce",
  permissions: ["clipboard-read", "clipboard-write"],
});
const errors = [];
page.setDefaultTimeout(12000);
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => {
  if (m.type() === "error" && !m.text().includes("501") && /CSP|failed|Content Security|worker|wasm|Error:/i.test(m.text()))
    console.error(m.text().slice(0, 190));
});
page.on("response", (r) => {
  if (/wasm|calculation/.test(r.url())) console.log(r.status(), r.url().split("/").at(-1));
});
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const field = (name) => page.getByLabel(name, { exact: true });
const cell = (name) => page.getByRole("gridcell", { name, exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const value = async (name, v) => {
  await cell(name).click();
  await field("Formula bar").fill(v);
  await field("Formula bar").press("Enter");
};
const calculated = async (name, s) => cell(name).getByText(s, { exact: true }).waitFor({ timeout: 5800 });
const grid = async (name, s) => cell(name).filter({ hasText: s }).waitFor();
const edit = async () => {
  await click("Edit workbook");
  await cell("A1").waitFor();
};
const save = async (name) => {
  await click(name);
  await btn(name).waitFor({ state: "detached" });
};
try {
  await page.goto(origin + "/files?space=private");
  await click("New");
  await page.getByRole("menuitem", { name: "Workbook · Excel" }).click();
  await field("File name").click();
  await field("File name").fill(name);
  await page.getByRole("button", { name: "bold", exact: true }).waitFor();
  assert.equal(await field("File name").inputValue(), name);
  await cell("A1").click();
  await page.evaluate(
    (text) => navigator.clipboard.writeText(text),
    "Site\tRegion\tVisits\tRevenue\nHarbor\tNorth\t21\t35\nDunes\tSouth\t12\t14\nForest\tNorth\t8\t10",
  );
  await cell("A1").press("Control+v");
  await grid("C2", "21");
  await cell("A1").click();
  await cell("D1").click({ modifiers: ["Shift"] });
  await click("bold");
  await field("Cell fill").fill("#d7ede4");
  await value("E1", "Cost");
  await value("E2", "=C2*D2");
  await grid("E2", "735");
  await cell("E2").click();
  await field("Number format").selectOption("currency");
  await grid("E2", "735.00");
  await cell("C2").click();
  await click("Validation");
  await click("Apply rule");
  await value("C2", "3.5");
  await page.getByText(/cells need attention/).waitFor();
  assert.ok(await btn("Create workbook").isDisabled());
  await value("C2", "21");
  await click("Chart");
  await field("Chart title").fill("Visits by site");
  await page.getByRole("combobox", { name: /^Values/ }).selectOption("2");
  await click("Add chart");
  await page.getByRole("img", { name: "Visits by site" }).waitFor();
  await grid("E2", "735.00");
  await snap("workbook");
  await click("Pivot");
  await page.getByRole("combobox", { name: /Group rows by/ }).selectOption("1");
  await page.getByRole("combobox", { name: /^Values/ }).selectOption("2");
  await field("New sheet name").fill("Regions");
  await snap("workbook-pivot");
  await click("Create summary");
  await grid("A2", "North");
  await grid("B2", "29.00");
  await click("Data");
  await value("C2", "22");
  await grid("E2", "770.00");
  await click("Regions");
  await grid("B2", "30.00");
  await snap("workbook-summary");
  await page.getByText("Private draft saved · 7 days", { exact: true }).waitFor();
  await click("Data");
  await value("F2", "=SUM(");
  await page.getByText(/Check the formula in/).waitFor();
  await click("Cancel");
  await click("Keep draft");
  await page.locator(".files-window[data-editor=true]").waitFor({ state: "hidden" });
  // Hold the account response long enough for a warm chunk to load.
  // No provisional menu or modal should disappear when the viewer arrives.
  const delayed = Promise.withResolvers(),
    arrived = Promise.withResolvers();
  await page.route("**/api/session", async (route) => {
    arrived.resolve();
    await delayed.promise;
    await route.continue();
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await arrived.promise;
  await page.getByText("Checking your Admetos account…", { exact: true }).waitFor();
  assert.equal(await btn("Files settings").count(), 0);
  delayed.resolve();
  await click("Files settings");
  await page.getByRole("menuitem", { name: "Private drafts", exact: true }).click();
  await page.locator(".files-working-list section").filter({ hasText: name }).getByRole("button", { name: "Resume editing" }).click();
  await page.getByText(/Check the formula in/).waitFor();
  await value("F2", "");
  await grid("E2", "770.00");
  await save("Create workbook");
  await btn("Edit workbook").waitFor();
  const result = (await owner.get("?space=private&q=" + tag)).items.find((i) => i.name === name);
  assert.ok(result);
  const bytes = async (v) => Buffer.from(await (await owner.request("/files/" + result.id + "/content?v=" + v)).arrayBuffer());
  if (process.env.FILES_OFFICE_DIR) await writeFile(process.env.FILES_OFFICE_DIR + "/Admetos workbook.xlsx", await bytes(result.versionId));
  await page.reload();
  await edit();
  await grid("E2", "770.00");
  await value("D2", "40");
  await grid("E2", "880.00");
  await save("Save version");
  await btn("Edit workbook").waitFor();
  const second = await owner.get("/files/" + result.id);
  assert.equal(second.versions.length, 2);
  if (process.env.FILES_OFFICE_DIR) await writeFile(process.env.FILES_OFFICE_DIR + "/Updated workbook.xlsx", await bytes(second.item.versionId));
  await edit();
  await page.setViewportSize({ width: 404, height: 830 });
  await click("Sheets");
  await snap("workbook-phone");
  await click("Close panel");
  assert.ok(await page.locator(".book").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await click("Cancel");
  const csv = await upload("Literal " + tag + ".csv", Buffer.from("Item,Code\nA,=4+4\nB,0012"), { space: "private" });
  await page.goto(origin + "/files?item=" + encodeURIComponent(csv.urn));
  await click("Analyze a copy");
  await grid("B2", "=4+4");
  await grid("B3", "0012");
  await page.getByText(/Analysis copy/).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Local recalculation, native XLSX chart, worksheet validation, cross-tab formulas, recovery draft, mobile UI, private CSV analysis and published versions passed",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-1220));
  console.error(errors);
  await snap("workbook-error");
  throw e;
} finally {
  await browser.close();
}
