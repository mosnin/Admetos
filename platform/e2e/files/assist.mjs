import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const owner = as("owner"),
  member = as("member");
const tag = randomUUID().slice(0, 7);
const folder = await owner.post("/folders", { space: "private", name: "Cypress " + tag });
const file = await upload("Cypress " + tag + " report.txt", Buffer.from("Company confidential\nWorking out a budget."), { space: "private" });
const other = await upload("Misc " + tag + ".txt", Buffer.from("Other pages"), { space: "private" });
const label = await owner.post("/actions", { op: "defineLabel", name: "Sensitivity " + tag, choices: ["Internal", "Confidential"] });
const grant = (await owner.post("/items/" + folder.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" })).share.id;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({
  viewport: { width: 1380, height: 875 },
  extraHTTPHeaders: { "x-fixture-person": "owner" },
  reducedMotion: "reduce",
});
page.setDefaultTimeout(11000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ animations: "disabled", path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const click = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) console.log(name);
  await page.getByRole("button", { name, exact: true }).click();
};
const dialog = page.locator("dialog[open]");
const open = async (multi = false) => {
  await page.goto(origin + "/files?q=" + tag);
  if (multi) {
    await page.getByLabel("Select " + file.name, { exact: true }).click();
    await page.getByLabel("Select " + other.name, { exact: true }).click();
    await click("Organize");
  } else await click("Actions for " + file.name);
  await page.getByRole("menuitem", { name: "Plan file actions…" }).click();
  await page.getByLabel("File action", { exact: true }).waitFor();
};
const inclusion = () => dialog.getByLabel("Include " + file.name);
const action = async (q) => page.getByLabel("File action", { exact: true }).fill(q);
const meta = () => owner.post("/actions", { op: "metadata", id: file.id });
const visible = async () => !!(await member.post("/actions", { op: "access", id: file.id }).catch(() => null));
try {
  await open(true);
  await click("Organize these files");
  await click("Preview actions");
  await dialog.getByText(/Will inherit/).waitFor();
  assert.ok(!(await inclusion().isChecked()));
  assert.ok(!(await visible()));
  await inclusion().check();
  await shot("assist-plan");
  await click("Apply 1");
  await dialog.getByText("Moved", { exact: true }).waitFor();
  assert.ok(await visible());
  await click("Undo changes");
  await dialog.getByText("Undone", { exact: true }).waitFor();
  assert.ok(!(await visible()));
  await click("Done");
  await open();
  await action("Please move this to Cypress " + tag);
  await click("Preview actions");
  await inclusion().check();
  await owner.post("/shares/" + grant + "/revoke");
  await click("Apply 1");
  await dialog.getByText(/Changed · Review again/).waitFor();
  assert.ok(!(await visible()));
  await click("Done");
  await open();
  await page.setViewportSize({ width: 390, height: 844 });
  await action("Find sensitive files");
  await dialog.getByLabel("Label to review").selectOption(label.id);
  await click("Preview actions");
  await dialog.getByText("Confidentiality notice", { exact: false }).waitFor();
  const choice = dialog.getByLabel("Decision for " + file.name);
  assert.equal(await choice.inputValue(), "set:Confidential");
  assert.equal((await meta()).labels[label.id], undefined);
  await choice.selectOption("set:Internal");
  await shot("assist-mobile");
  assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  await click("Apply 1");
  await dialog.getByText(/Applied · Internal/).waitFor();
  assert.equal((await meta()).labels[label.id], "Internal");
  await click("Undo changes");
  await dialog.getByText("Undone", { exact: true }).waitFor();
  assert.equal((await meta()).labels[label.id], undefined);
  await click("Done");
  await page.setViewportSize({ width: 1350, height: 880 });
  await open();
  await action("Share with Lena as a commenter");
  await click("Review sharing");
  assert.equal(await dialog.getByLabel("Share with").inputValue(), "usr_lena");
  assert.equal(await dialog.getByLabel("Role", { exact: true }).inputValue(), "commenter");
  assert.ok(!(await visible()));
  await click("Share 1");
  await dialog.getByText(/Shared · Can comment/).waitFor();
  assert.equal((await member.post("/actions", { op: "access", id: file.id })).role, "commenter");
  assert.deepEqual(errors, []);
  console.log("Natural-language selection, audience review, excluded file, stale move, undo, corrected label and explicit sharing passed");
} catch (e) {
  await shot("assist-failed");
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
