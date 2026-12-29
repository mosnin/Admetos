import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const owner = as("owner"),
  name = "Release notes " + randomUUID().slice(0, 6) + ".md";
const original = "# Station hours\r\n\r\nOpen at 9 am.\r\nLast entry at 3 pm.\r\n";
const file = await upload(name, Buffer.from(original), { space: "private" });
await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "commenter" });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
const page = await browser.newPage({ viewport: { width: 1330, height: 900 }, reducedMotion: "reduce" });
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(11000);
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const open = (doc) => page.goto(origin + "/files?details=1&item=" + encodeURIComponent(doc.urn));
const body = async (version) => await (await owner.request("/files/" + file.id + "/content?v=" + version)).text();
try {
  await page.setExtraHTTPHeaders({ "x-fixture-person": "member" });
  await open(file);
  await click("Suggest an edit");
  await page.getByLabel("Proposed text").fill(original.replace("3 pm", "5 pm"));
  await page.getByPlaceholder("Optional", { exact: true }).fill("Summer closing time");
  await page.locator(".files-diff-line[data-change=added]").filter({ hasText: "5 pm" }).waitFor();
  await snap("suggestion");
  await click("Submit suggestion");
  await btn("Suggested edits (1)").waitFor();
  assert.equal(await body(file.versionId), original);
  await page.setExtraHTTPHeaders({ "x-fixture-person": "owner" });
  await open(file);
  await click("Suggested edits (1)");
  await page.getByText("Summer closing time", { exact: true }).waitFor();
  await click("Accept and save");
  await btn("Compare versions").waitFor();
  const after = await owner.get("/files/" + file.id);
  assert.equal(after.version, 2);
  assert.equal(await body(after.item.versionId), original.replace("3 pm", "5 pm"));
  assert.equal(await body(file.versionId), original);
  assert.ok(after.versions[1].retained);
  await click("Actions for version 2");
  await page.getByRole("menuitem", { name: "Edit change note" }).click();
  await page.getByLabel("What changed?").fill("New summer hours from Lena");
  await click("Save note");
  await page.getByText("New summer hours from Lena", { exact: true }).waitFor();
  await click("Compare versions");
  await page.getByText("1 added · 1 removed").waitFor();
  await snap("compare-text");
  await click("Swap");
  await page.locator(".files-diff-line[data-change=removed]").filter({ hasText: "5 pm" }).waitFor();
  await click("Close comparison");
  const sheet = async (name, a, b, field) => {
    const before = await upload(name, a, { space: "private" });
    const doc = await upload(name, b, { space: "private", replace: before.id, baseVersionId: before.versionId });
    await open(doc);
    await click("Compare versions");
    const excel = field === "excel";
    // The current workbook can finish rendering behind the modal and has
    // the same values. Only the comparison table pairs before and after.
    const comparison = page.getByRole("dialog", { name: "Compare versions", exact: true });
    const rows = comparison.getByRole("row");
    await rows
      .filter({ hasText: excel ? "108" : "1002" })
      .filter({ hasText: excel ? "81" : "975" })
      .first()
      .waitFor();
    if (excel) {
      await rows.filter({ hasText: "Early April" }).waitFor();
      await rows.filter({ hasText: "Rates" }).filter({ hasText: "24.85" }).waitFor();
    }
    await comparison.getByLabel("Find changed cells").fill(excel ? "B2" : "1002");
    await rows.filter({ hasText: excel ? "Early April" : "135" }).waitFor({ state: "hidden" });
    await rows
      .filter({ hasText: excel ? "Rates" : "1002" })
      .first()
      .waitFor();
    await snap("compare-" + field);
    await click("Close comparison");
  };
  await sheet("Visits.csv", Buffer.from("Zone,Visits\nEast,975\nWest,120\n"), Buffer.from("Zone,Visits\nEast,1002\nWest,135\n"), "csv");
  const dir = process.env.FILES_OFFICE_DIR;
  if (dir)
    await sheet("Visitors.xlsx", await readFile(dir + "/Visitor totals.xlsx"), await readFile(dir + "/Saved Visitor totals.xlsx"), "excel");
  assert.deepEqual(errors, []);
  console.log(
    "Commenter proposal, acceptance, retained CRLF bytes, revision note, line comparison, swap and cell comparison passed",
    dir ? "with Excel" : "",
  );
} catch (error) {
  await snap("error-compare");
  console.error((await page.locator("body").innerText()).slice(-1100));
  throw error;
} finally {
  await browser.close();
}
