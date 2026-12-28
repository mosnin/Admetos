import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const owner = as("owner"),
  member = as("member"),
  tag = randomUUID().slice(0, 7);
const name = "Field report " + tag + ".docx";
const source = await upload("Route survey " + tag + ".txt", Buffer.from("Only the project lead can read the details."), { space: "private" });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({
  viewport: { width: 1460, height: 950 },
  reducedMotion: "reduce",
  permissions: ["clipboard-read", "clipboard-write"],
});
const errors = [],
  requests = [];
page.setDefaultTimeout(11500);
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (/example\.invalid/.test(r.url())) requests.push(r.url().slice(0, 100));
});
page.on("console", (m) => {
  if (m.type() === "error" && !m.text().includes("501") && /CSP|failed|Content Security|Error:|react/i.test(m.text()))
    console.error(m.text().slice(0, 190));
});
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) console.log("Action", name);
  await btn(name).click();
};
const field = (name) => page.getByLabel(name, { exact: true });
const editor = page.getByRole("textbox", { name: "Document body" });
const press = (value) => page.keyboard.press(value),
  type = (value) => page.keyboard.insertText(value);
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
async function chart() {
  const base64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 920;
    c.height = 240;
    const g = c.getContext("2d");
    g.fillStyle = "#e9f5f1";
    g.fillRect(0, 0, 920, 240);
    g.fillStyle = "#185b54";
    g.font = "600 26px sans-serif";
    g.fillText("Morning trail counts", 46, 46);
    const values = [18, 32, 48, 62, 51, 34, 22, 15, 27, 36, 52, 81, 73, 51, 49, 38, 27, 25, 52, 68];
    for (let i = 0; i < values.length; i++) {
      const h = values[i] * 1.65;
      g.fillStyle = i === 11 ? "#ffab54" : "#327e78";
      g.fillRect(46 + i * 42, 207 - h, 24, h);
    }
    return c.toDataURL("image/png").split(",")[1];
  });
  return { name: "Chart.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
}
const sourceFile = "/files/" + source.id;
const save = async (name) => {
  await click(name);
  await btn(name).waitFor({ state: "detached" });
};
const viewer = page.locator("article.writer-page");
const readable = async () => {
  await btn("Text view").or(viewer).first().waitFor();
  if (await btn("Text view").count()) await click("Text view");
  await viewer.waitFor();
};
try {
  await page.goto(origin + "/files?space=private");
  await click("New");
  await page.getByRole("menuitem", { name: "Document · Word" }).click();
  await field("File name").click();
  await field("File name").fill(name);
  await editor.waitFor();
  await click("Project brief");
  await editor.getByText("Milestones").waitFor();
  await click("Undo");
  await btn("Meeting notes").waitFor();
  await editor.click();
  await type("North Shore field report");
  await field("Paragraph style").selectOption("h1");
  await press("End");
  await press("Enter");
  await type("Spring survey   ·   Field team");
  await press("Enter");
  await type("Observations");
  await field("Paragraph style").selectOption("h2");
  await press("End");
  await press("Enter");
  await type("The estuary trail was busiest on the second Saturday. The team counted ");
  await press("Control+b");
  await type("81 visitors");
  await press("Control+b");
  await type(" before noon.");
  await press("Enter");
  await click("Picture");
  await field("Choose a picture").setInputFiles(await chart());
  await field("Image description").fill("Daily trail visits with a peak on day twelve");
  await page.getByRole("combobox", { name: /Width/ }).selectOption("100");
  await click("Insert picture");
  await editor.locator("figure img").waitFor();
  await press("Control+End");
  await press("End");
  await click("Table");
  await field("Columns").fill("3");
  await click("Insert table");
  await editor.locator("th").first().waitFor();
  await editor.locator("th").first().click();
  for (const [index, value] of [
    "Site",
    "Observation",
    "Follow-up",
    "North Shore",
    "Weekend peak",
    "Add a count station",
    "Harbor",
    "Steady visits",
    "Keep current hours",
  ].entries()) {
    if (index) await press("Tab");
    await type(value);
  }
  await click("Add row");
  assert.equal(await editor.locator("tr").count(), 4);
  await click("Undo");
  assert.equal(await editor.locator("tr").count(), 3);
  await click("Outline");
  await snap("writer-table");
  await press("Control+End");
  await click("Page break");
  await editor.locator("hr.writer-page-break").waitFor();
  await press("Control+End");
  await type("References");
  await field("Paragraph style").selectOption("h2");
  await press("End");
  await press("Enter");
  await click("Link to a file");
  await field("Find in Files").fill(source.name);
  await click("Select " + source.name);
  await click("Review 1 file");
  await page.getByText(/still requires its own permission/).waitFor();
  await click("Link to Files");
  await editor.getByRole("link", { name: source.name }).waitFor();
  await press("Control+End");
  await press("Enter");
  await click("Insert link");
  await field("Text").fill("Field guide");
  await field("Web address").fill("javascript:alert(1)");
  assert.ok(await page.getByRole("dialog", { name: "Insert link" }).getByRole("button", { name: "Insert link", exact: true }).isDisabled());
  await field("Web address").fill("https://example.invalid/field?site=sea&view=1");
  await page.getByRole("dialog", { name: "Insert link" }).getByRole("button", { name: "Insert link", exact: true }).click();
  await editor.getByRole("link", { name: "Field guide" }).waitFor();
  await press("Control+End");
  await press("Enter");
  await click("Bulleted list");
  await type("Collect two more weekends of data.");
  await press("Enter");
  await type("Review the weather logs.");
  await editor.locator("ul li").nth(1).waitFor();
  await press("Enter");
  await press("Enter");
  await page.evaluate(async () => {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob(["Survey complete."], { type: "text/plain" }),
        "text/html": new Blob(['<img src="https://example.invalid/should-never-load"><b>Survey complete.</b>'], { type: "text/html" }),
      }),
    ]);
  });
  await press("Control+v");
  await editor.getByText("Survey complete.").waitFor();
  await click("Find and replace");
  await field("Find text").fill("weather logs");
  await field("Replacement").fill("rainfall logs");
  await click("Replace all");
  await editor.getByText(/rainfall logs/).waitFor();
  await click("Close find");
  await click("Outline");
  await click("North Shore field report");
  await page.getByText("Private draft saved · 7 days", { exact: true }).waitFor();
  await snap("writer");
  await click("Cancel");
  await click("Keep draft");
  await page.locator(".files-window[data-editor=true]").waitFor({ state: "hidden" });
  await page.reload();
  await page.getByRole("button",{name:/^Inbox(,|$)/}).waitFor();
  await click("Files settings");
  await page.getByRole("menuitem", { name: "Private drafts", exact: true }).click();
  await page.locator(".files-working-list section").filter({ hasText: name }).getByRole("button", { name: "Resume editing" }).click();
  await editor.locator("strong").first().waitFor();
  await save("Create document");
  await readable();
  await viewer.getByText("Observations").waitFor();
  await viewer.getByText("Keep current hours").waitFor();
  await viewer.getByText(/rainfall logs/).waitFor();
  await viewer.getByRole("img", { name: "Daily trail visits with a peak on day twelve" }).waitFor();
  assert.equal(await viewer.locator("img").count(), 1);
  assert.ok((await viewer.getByRole("link", { name: source.name }).getAttribute("href")).includes(source.id));
  assert.deepEqual(requests, []);
  await member.request(sourceFile, undefined, 404);
  await viewer.getByText("Observations").click();
  await btn("Comment on paragraph 3").waitFor();
  await snap("writer-read");
  const result = (await owner.get("?space=private&q=" + tag)).items.find((i) => i.name === name);
  assert.ok(result);
  const bytes = async (v) => Buffer.from(await (await owner.request("/files/" + result.id + "/content?v=" + v)).arrayBuffer());
  if (process.env.FILES_OFFICE_DIR) await writeFile(process.env.FILES_OFFICE_DIR + "/Admetos document.docx", await bytes(result.versionId));
  await page.evaluate(() => {
    window.print = () => {
      document.body.dataset.printed = "1";
    };
  });
  await click("Print current preview");
  await page.locator('body[data-printed="1"] .files-print-page article').waitFor({ state: "attached" });
  await page.emulateMedia({ media: "print" });
  const preview = await page.pdf({
    format: "A4",
    printBackground: true,
    margin: { top: "0.9in", bottom: "0.9in", left: "0.8in", right: "0.8in" },
  });
  assert.ok(preview.length > 12000);
  if (process.env.FILES_OFFICE_DIR) await writeFile(process.env.FILES_OFFICE_DIR + "/Writer print.pdf", preview);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await page.emulateMedia({ media: "screen" });
  await page.reload();
  await click("Edit document");
  await editor.waitFor();
  await page.setViewportSize({ width: 404, height: 846 });
  await editor.locator("h1").click();
  await press("End");
  await type(" · Final");
  await editor.getByText("North Shore field report · Final").waitFor();
  await snap("writer-phone");
  assert.ok(await page.locator(".writer-scroller").evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
  await save("Save version");
  await readable();
  await viewer.getByText("North Shore field report · Final").waitFor();
  const next = await owner.get("/files/" + result.id);
  assert.equal(next.versions.length, 2);
  if (process.env.FILES_OFFICE_DIR) await writeFile(process.env.FILES_OFFICE_DIR + "/Updated document.docx", await bytes(next.item.versionId));
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  console.log(
    "Rich document, clipboard, linked file permissions, picture, list, styled table, template, find, recovery, comments, print, mobile and DOCX versions passed",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-1450));
  console.error(errors);
  console.error(await editor.allInnerTexts());
  await snap("writer-error");
  throw e;
} finally {
  await browser.close();
}
