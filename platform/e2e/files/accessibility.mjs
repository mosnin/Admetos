// Automated coverage for the Files panel only. Keep manual keyboard,
// assistive-technology and physical-device checks alongside these scans.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const require = createRequire(import.meta.url);
const src = require.resolve("axe-core/axe.min.js");
const owner = as("owner"),
  tag = randomUUID().slice(0, 7);
const root = await owner.post("/folders", { name: "Studio library " + tag, space: "private" });
const target = { space: "private", folder: root.id };
await owner.post("/folders", { name: "Campaign assets", space: "private", parent: root.id });
const title = "Project brief.md";
await upload(title, Buffer.from("# Project brief\n\nDeliver the second proof for review on June 18.\n\n- Captions\n- Access notes\n"), {
  ...target,
  mediaType: "text/markdown",
});
await upload("Budget.csv", Buffer.from("Month,Total\nApril,1200\nMay,840\nJune,2520\n"), { ...target, mediaType: "text/csv" });
await upload("Example.ts", Buffer.from("export const title = 'Studio';"), { ...target, mediaType: "text/plain" });
const address = origin + "/files?space=private&folder=" + root.id;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const issues = [],
  errors = [];
let scanned = 0;
async function verify(page, area, selector = ".files-panel") {
  await page.locator(selector).first().waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(180);
  const report = await page.evaluate(async (selector) => {
    const result = await window.axe.run(document.querySelector(selector), {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return result.violations.map((v) => ({
      id: v.id,
      n: v.nodes.length,
      help: v.help,
      example: v.nodes.slice(0, 10).map((m) => [m.target.join(" "), m.failureSummary?.split("\n").at(-1)]),
    }));
  }, selector);
  scanned++;
  for (const v of report) {
    issues.push([area, v.id, v.n]);
    console.log(area, JSON.stringify(v));
  }
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/a11y-" + area + ".png" });
}
async function scenario(theme, width, forcedColors = "none") {
  const desktop = width > 700;
  const ctx = await browser.newContext({
    viewport: { width, height: desktop ? 900 : 844 },
    colorScheme: theme,
    forcedColors,
    reducedMotion: "reduce",
  });
  await ctx.addInitScript({ path: src });
  const page = await ctx.newPage();
  page.setDefaultTimeout(16000);
  page.on("pageerror", (e) => errors.push(e.message));
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const act = (name) => page.getByRole("menuitem", { name, exact: true });
  const esc = () => page.keyboard.press("Escape");
  const key = forcedColors === "active" ? "contrast" : desktop ? theme : "phone";
  await page.goto(address);
  await btn(title).waitFor();
  await btn("List").click();
  await verify(page, key + "-folder");
  await btn("Folder actions").click();
  await act("Search in folder").waitFor();
  await verify(page, key + "-folder-actions", desktop ? ".files-command-list" : ".files-command-sheet");
  await esc();
  await btn("New").click();
  await act("Upload files").waitFor();
  await verify(page, key + "-new", desktop ? ".files-command-list" : ".files-command-sheet");
  await esc();
  await btn("Actions for " + title).click();
  await act("View details").waitFor();
  await verify(page, key + "-menu", desktop ? ".files-command-list" : ".files-command-sheet");
  await act("View details").click();
  await btn("Close details").waitFor();
  await verify(page, key + "-inspector", ".files-inspector");
  await page.locator(".files-inspector").getByRole("button", { name: "Preview", exact: true }).click();
  await page.locator(".files-side-reader").getByText("Project brief", { exact: true }).waitFor();
  await verify(page, key + "-side-preview", ".files-inspector");
  await btn("Close details").click();
  await page.getByLabel("Select " + title, { exact: true }).check();
  await verify(page, key + "-selection");
  await page.getByLabel("Select Budget.csv", { exact: true }).check();
  await btn("Organize").click();
  await act("Ask about selection").click();
  await btn("Highlights").click();
  await btn("Get highlights").click();
  await btn("Compare sources").click();
  await page.locator(".files-source-rows").waitFor();
  await verify(page, key + "-compare", "dialog[open]");
  await btn("Save excerpts").click();
  await page.locator(".embed-browser .embed-access").waitFor();
  const saving = 'dialog[open][aria-label="Save to Files"]';
  await verify(page, key + "-save", saving);
  await page.locator(saving).getByRole("button", { name: "Cancel", exact: true }).click();
  await btn("Choose sources").click();
  const picker = 'dialog[open][aria-label="Choose from Files"]';
  await page.locator(picker + " .embed-results").waitFor();
  await verify(page, key + "-picker", picker);
  await page
    .locator(picker + " input[type=file]")
    .setInputFiles({ name: "Review comments.txt", mimeType: "text/plain", buffer: Buffer.from("Review by Friday") });
  const upload = 'dialog[open][aria-label="Upload to Files"]';
  await page.locator(upload + " .embed-access").waitFor();
  await verify(page, key + "-upload", upload);
  await page.locator(upload).getByRole("button", { name: "Cancel", exact: true }).click();
  await page.locator(picker).getByRole("button", { name: "Cancel", exact: true }).click();
  await btn("Done").click();
  await page.getByLabel("Select " + title, { exact: true }).check();
  await page.getByLabel("Select Budget.csv", { exact: true }).check();
  await btn("Organize").click();
  await act("Make available offline").click();
  const batch = 'dialog[open][aria-label="Prepare offline files"]';
  await page.locator(batch + ' input[type="checkbox"]').first().waitFor();
  await page.locator(batch + ' button:enabled').filter({ hasText: "Save in this tab" }).waitFor();
  await verify(page, key + "-offline-batch", batch);
  await page.locator(batch).getByRole("button", { name: "Cancel", exact: true }).click();
  if (await btn("Clear selection").isVisible()) await btn("Clear selection").click();
  await btn("Grid").click();
  await page.locator(".files-browser[data-layout=grid]").waitFor();
  await verify(page, key + "-grid");
  await btn(title).click();
  await btn("Close preview").waitFor();
  await verify(page, key + "-reader", ".files-window[open]");
  await btn("Find in file").click();
  const field = page.getByLabel("Find text in file");
  await field.fill("second proof");
  await field.press("Enter");
  await page.locator(".files-text mark").filter({ hasText: "second proof" }).waitFor();
  await verify(page, key + "-find", ".files-window[open]");
  await esc();
  await btn("Find in file").waitFor();
  await esc();
  await page.locator(".files-window[open]").waitFor({ state: "detached" });
  await btn("List").click();
  await btn("Actions for " + title).click();
  await act("Share").click();
  await page.getByLabel("Find a person").waitFor();
  await verify(page, key + "-share", "dialog[open]");
  await esc();
  await page.goto(origin + "/files?view=overview");
  await page.locator(".files-resume").first().waitFor();
  await verify(page, key + "-suggestions", ".files-suggestions");
  await page.goto(origin + "/files?view=storage");
  await btn("Storage costs").waitFor();
  await verify(page, key + "-storage", ".files-storage-summary");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log(key, "checked");
  await ctx.close();
}
try {
  await scenario("light", 1370);
  await scenario("dark", 1320);
  await scenario("light", 320);
  await scenario("light", 1210, "active");
  console.log(scanned, "axe scans", JSON.stringify(issues));
  assert.deepEqual(errors, []);
  assert.deepEqual(issues, []);
} finally {
  await browser.close();
}
