import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const owner = as("owner"),
  tag = "Studio" + randomUUID().slice(0, 6);
const name = tag + " notes.md",
  second = tag + " budget.csv";
const directions = "The ferry leaves at six. Bring your workshop badge.";
const bytes = Buffer.from("# Launch brief\n" + tag + " opens on March 20.\n" + directions);
const file = await upload(name, bytes, { space: "private" });
const budget = await upload(second, Buffer.from("Month,Budget\nMarch,2500\n"), { space: "private" });
const act = (a) => owner.post("/actions", a);
const collection = (await act({ op: "collection", name: tag })).id;
await act({ op: "bookmark", location: collection, ids: [file.id, budget.id] });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({
  extraHTTPHeaders: { "x-fixture-person": "owner" },
  reducedMotion: "reduce",
  viewport: { width: 1350, height: 905 },
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(11500);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const note = page.locator(".files-evidence blockquote span").filter({ hasText: "opens on March 20" });
const ask = page.locator(".files-inquiry");
try {
  await page.goto(origin + "/files?q=" + tag);
  await click("Find an answer");
  await note.waitFor();
  const cite = await page.locator(".files-evidence blockquote a").first().getAttribute("href");
  assert.equal(new URL(cite, origin).searchParams.get("version"), file.versionId);
  assert.ok(await btn(name).count());
  await snap("search-answers");
  await click("Review sources");
  await page.getByLabel("Question for Files").fill("What is the payroll forecast?");
  await click("Ask Files");
  await ask.getByText("No supporting passage found").waitFor();
  await page.getByLabel("Question for Files").fill("When does " + tag + " open?");
  await click("Open in Chat");
  await page.waitForURL("**/chat");
  assert.equal(await page.getByLabel("Question for Files").inputValue(), "When does " + tag + " open?");
  await page.getByRole("dialog").getByRole("button", { name: "Ask Files", exact: true }).click();
  await note.waitFor();
  await page.getByLabel("Question for Files").fill("What should I bring on the ferry?");
  await page.getByRole("dialog").getByRole("button", { name: "Ask Files", exact: true }).click();
  const passage = page.locator(".files-evidence blockquote").filter({ hasText: directions });
  const link = new URL(await passage.getByRole("link").getAttribute("href"), origin);
  assert.equal(link.searchParams.get("version"), file.versionId);
  assert.equal(link.searchParams.get("line"), "3");
  await click("Choose sources");
  await page.getByLabel("Look in", { exact: true }).selectOption(collection);
  const picker = page.locator(".embed-results");
  await picker.getByRole("button", { name: "Select " + name }).waitFor();
  assert.equal(await picker.locator("button").count(), 2);
  await picker.getByRole("button", { name: "Select " + second }).click();
  await click("Use 1 file");
  await click("Highlights");
  const highlights = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/drive/actions" && r.postDataJSON().op === "evidence",
  );
  await click("Get highlights");
  assert.equal((await highlights).postDataJSON().question, "");
  await note.waitFor();
  await snap("ask-chat");
  assert(!page.url().includes("March"));
  await click("Done");
  await page.goto(origin + cite);
  await page.locator(".files-viewer").waitFor();
  await page.waitForFunction(() => document.querySelector(".files-viewer")?.textContent.includes("March 20"));
  const revised = await upload(name, Buffer.from(tag + " opens on March 30."), {
    space: "private",
    replace: file.id,
    baseVersionId: file.versionId,
  });
  await act({ op: "versionNote", id: file.id, version: revised.versionId, revision: 0, note: "Opening day moved" });
  await page.goto(origin + "/files");
  await page.locator(".files-catch-up summary").click();
  const changes = page.locator(".files-catch-up article").filter({ hasText: name });
  await changes.getByText("Opening day moved").waitFor();
  await snap("catch-up");
  await changes.getByRole("button", { name: "Compare changes" }).click();
  const comparison = page.getByRole("dialog", { name: "Compare versions" });
  await comparison.locator(".files-diff-line[data-change=added]").filter({ hasText: "March 30" }).waitFor();
  assert.equal(await comparison.getByLabel("From version").inputValue(), file.versionId);
  assert.equal(await comparison.getByLabel("To version").inputValue(), revised.versionId);
  const previousLine = comparison.getByRole("link", { name: "Open line 2 of v1" });
  const lineUrl = new URL(await previousLine.getAttribute("href"), origin);
  assert.equal(lineUrl.searchParams.get("version"), file.versionId);
  assert.equal(lineUrl.searchParams.get("line"), "2");
  await snap("catch-up-compare");
  await comparison.getByRole("button", { name: "Close comparison" }).click();
  assert(
    (await act({ op: "catchUp" })).items.some((r) => r.id === file.id),
    "Comparing unexpectedly advanced the last-opened revision",
  );
  await changes.getByRole("link", { name: "Previous v1" }).click();
  await page.locator(".files-viewer").waitFor();
  assert(
    (await act({ op: "catchUp" })).items.some((r) => r.id === file.id),
    "Historical view unexpectedly acknowledged the new version",
  );
  await page.goto(origin + "/files?view=collection&collection=" + collection);
  await click("Highlights");
  await click("Get highlights");
  await ask.getByText(tag + " opens on March 30.", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 835 });
  assert(await ask.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await snap("highlights-phone");
  await click("Done");
  await page.setViewportSize({ width: 1350, height: 905 });
  await click("Actions for " + name);
  await page.getByRole("menuitem", { name: "Ask about this file" }).click();
  await page.getByLabel("Question for Files").fill("snow");
  await upload(name, Buffer.from("Fresh snow"), { space: "private", replace: file.id, baseVersionId: revised.versionId });
  await click("Ask Files");
  await ask.getByText(/changed or unavailable/).waitFor();
  assert.doesNotMatch(await ask.innerText(), /Fresh snow/);
  assert.deepEqual(errors, []);
  console.log(
    "Citations, absent evidence, same-tab Chat handoff, collections, mobile highlights, precise seen revision and replacement exclusion passed",
  );
} catch (e) {
  console.error(errors, (await page.locator("body").innerText()).slice(-680));
  await snap("sources-problem");
  throw e;
} finally {
  await browser.close();
}
