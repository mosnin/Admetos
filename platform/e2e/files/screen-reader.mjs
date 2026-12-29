// Run in a private graphical test session with a screen reader active.
// All data come from the loopback fixture.
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const owner = as("owner");
const folder = await owner.post("/folders", { name: "Pine studio " + randomUUID().slice(0, 5), space: "private" });
const names = ["Acorn brief.txt", "Basil budget.csv", "Clover notes.md"];
for (const name of names) await upload(name, Buffer.from("Sample for the garden project."), { folder: folder.id, mediaType: "text/plain" });
const browser = await chromium.launch({
  headless: false,
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--force-renderer-accessibility", "--ozone-platform=x11", "--disable-background-networking", "--disable-extensions"],
});
const page = await browser.newPage({ viewport: { width: 1320, height: 845 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const btn = (name) => page.getByRole("button", { name, exact: true });
page.setDefaultTimeout(15000);
const hold = () => page.waitForTimeout(650);
async function key(name) {
  await page.keyboard.press(name);
  await hold();
}
const savedDisplay = await owner.get("/display");
try {
  // The spoken name checks below follow alphabetical order.
  await owner.post("/display", { layout: "list", ascending: true, sort: "name" });
  await page.goto(origin + "/files?space=private&folder=" + folder.id);
  await btn(names[0]).waitFor();
  await page.bringToFront();
  await btn("List").click();
  await page.locator('.files-browser[data-layout="list"]').waitFor();
  await hold();
  await key("Alt+j");
  await key("Home");
  assert.equal(await btn(names[0]).evaluate((e) => document.activeElement === e), true);
  await key("Space");
  assert.equal(await btn(names[0]).getAttribute("aria-pressed"), "true");
  await key("Shift+ArrowDown");
  await page.getByText("2 selected", { exact: true }).waitFor();
  await page.locator('.files-browser [role="status"]').filter({ hasText: "Selected 2 items" }).waitFor();
  await key("Escape");
  await page.locator('.files-browser [role="status"]').filter({ hasText: "Selection cleared" }).waitFor();
  await key("Shift+F10");
  await page.getByRole("menuitem", { name: "Preview", exact: true }).waitFor();
  await key("ArrowDown");
  await key("Escape");
  await key("Alt+Enter");
  await btn("Close details").waitFor();
  await key("Escape");
  await key("ArrowDown");
  await key("Enter");
  await btn("Close preview").waitFor();
  await page.getByRole("dialog", { name: names[2] + ", 3 of 3", exact: true }).waitFor();
  await key("Escape");
  assert.equal(await btn(names[2]).evaluate((e) => document.activeElement === e), true);
  await key("/");
  await page.waitForFunction(() => document.activeElement?.matches(".files-search input"));
  assert.deepEqual(errors, []);
  console.log("Signed-in desktop selection, menu, inspection, preview, focus return and search completed in the screen reader session");
} finally {
  await browser.close();
  await owner.post("/display", savedDisplay);
}
