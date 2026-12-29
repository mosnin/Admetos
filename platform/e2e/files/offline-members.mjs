// Cold offline readers for an archive, then standalone sources. Each case
// starts in its own tab with all preview code previously unloaded.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { documents, zip } from "./fixtures.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner");
const folder = await owner.post("/folders", { name: "Notebook " + randomUUID().slice(0, 7), space: "private" });
const examples = await documents();
const field = "Visit.html";
const html =
  '<article><h2>Boarding pass</h2><p>Meet at the dock.</p><iframe src="https://absent.example/frame"></iframe><script>document.title="Wrong"</script><img src="https://absent.example/a.png"></article>';
const map = "Harbor.svg";
const drawing =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 220"><title>Harbor marker</title><rect width="300" height="220" fill="#228999"/><path fill="gold" d="M100 100h120L100 30z"/><image href="https://absent.example/banner.png"/></svg>';
const packet = await zip({
  ...examples,
  [field]: html,
  [map]: drawing,
  "Trip.eml":
    "From: team@example.test\r\nSubject: Arriving soon\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nLook for the boat at nine.",
});
const write = (name, value) => upload(name, Buffer.from(value), { folder: folder.id, space: "private" });
const bundle = await write("Travel.zip", packet);
await write(field, html);
await write(map, drawing);
await write("Times.txt", "The ferry leaves the quay at eleven.");
await write("Search.ts", examples["Search.ts"]);
await write("Guide.md", examples["Guide.md"]);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
let page,
  label = "initial";
const failures = [],
  unexpected = [],
  fetches = [];
const btn = (name, area = page) => area.getByRole("button", { name, exact: true });
const click = (name, area = page) => btn(name, area).click();
const saved = async (...names) => {
  const context = await browser.newContext({ viewport: { width: 1134, height: 780 }, reducedMotion: "reduce" });
  page = await context.newPage();
  let offline = false;
  page.setDefaultTimeout(17000);
  page.on("pageerror", (e) => failures.push(e.message));
  context.on("request", (r) => {
    const u = new URL(r.url());
    if (!/^https?:$/.test(u.protocol)) return;
    if (u.origin !== origin) unexpected.push(u.hostname);
    if (offline && /^\/(assets\/|api\/drive\/(?:calculation|files\/.*\/content))/.test(u.pathname)) fetches.push(u.pathname);
  });
  await context.route("https://**/*", (r) => r.abort());
  await page.goto(origin + "/files?folder=" + folder.id);
  for (const name of names) {
    label = "saving " + name;
    await click("Actions for " + name);
    await page.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
    await click("Save in this tab");
    await page.getByText("Available offline in this tab.", { exact: true }).waitFor();
    await click("Done");
  }
  offline = true;
  await context.setOffline(true);
  await click("Open offline files");
};
const preview = async (name) => {
  label = "offline " + name;
  await page.locator(".files-offline-name").filter({ hasText: name }).click();
};
const htmlView = async (area) => {
  await click("Preview HTML", area);
  const frame = area.frameLocator('iframe[title="Static HTML preview"]');
  await frame.getByRole("heading", { name: "Boarding pass" }).waitFor();
  assert.equal(await frame.locator("iframe,script,img").count(), 0);
  assert.equal(await frame.locator("body").evaluate(() => self.origin), "null");
  await click("Back to source", area);
};
const verify = async (name, area) => {
  if (name === "Times.txt") {
    await click("Find in file", area);
    const q = area.getByRole("searchbox", { name: "Find text in file" });
    await q.fill("quay");
    await q.press("Enter");
    await area.locator("mark").filter({ hasText: "quay" }).first().waitFor();
    await click("Close find", area);
    return;
  }
  if (name === "Guide.md") return area.getByRole("heading", { name: "Fieldwork" }).waitFor();
  if (name === "Search.ts") return area.locator('[data-token="keyword"]').filter({ hasText: "export" }).first().waitFor();
  if (name === field) return htmlView(area);
  if (name === map) {
    await click("Preview SVG", area);
    const drawing = area.getByRole("img", { name: "Harbor marker" });
    await drawing.waitFor();
    assert.equal(
      await drawing.evaluate(async (img) => {
        await img.decode();
        return img.naturalWidth;
      }),
      300,
    );
    await click("Back to source", area);
    return;
  }
  if (name === "Project.pdf") return area.locator('canvas[aria-label="Page 1"]').first().waitFor();
  if (name === "Forecast.xlsx") return area.locator(".files-sheet").getByText("Team", { exact: true }).first().waitFor();
  const text = {
    "Brief.docx": "Workshop proposal",
    "Slides.pptx": "Study locations",
    "Open document.odt": "Meeting notes",
    "Trip.eml": "Look for the boat at nine.",
  }[name];
  assert.ok(text);
  return area.getByText(text, { exact: true }).first().waitFor();
};
try {
  await saved(bundle.name);
  await preview(bundle.name);
  const stage = page.locator(".files-offline-stage");
  const member = stage.locator(".files-zip-content");
  for (const name of [
    "Guide.md",
    "Search.ts",
    field,
    map,
    "Project.pdf",
    "Forecast.xlsx",
    "Brief.docx",
    "Slides.pptx",
    "Open document.odt",
    "Trip.eml",
  ]) {
    label = "member " + name;
    await click(name, stage);
    await verify(name, member);
    assert.equal(await btn("Save to Files", stage).count(), 0);
    await click("‹ Back to ZIP", stage);
  }
  label = "nested ZIP";
  await click("Archive.zip", stage);
  await click("Notes.md", stage);
  await verify("Guide.md", member);
  await click("Close offline preview");
  await page.context().close();
  const names = [map, field, "Guide.md", "Search.ts", "Times.txt"];
  await saved(...names);
  for (const name of names) {
    await preview(name);
    await verify(name, page.locator(".files-offline-stage"));
    await click("Close offline preview");
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(fetches, []);
  console.log(
    engine,
    "offline ZIP with 10 preview types, nested ZIP and cold standalone SVG, HTML, Markdown, plain text Find and code passed with no content or reader fetches.",
  );
} catch (error) {
  console.error(label, failures, unexpected, fetches, (await page?.locator("body").innerText())?.slice(-550));
  if (process.env.FILES_CAPTURE_DIR)
    await page?.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/offline-members-" + engine + "-failure.png" });
  throw error;
} finally {
  await browser.close();
}
