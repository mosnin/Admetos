// Synthetic, original test publication. Its spine deliberately differs from ZIP order.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { zip } from "./fixtures.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium",
  tag = randomUUID().slice(0, 6);
const owner = as("owner"),
  member = as("member");
const root = await owner.post("/folders", { space: "private", name: "Reading " + tag });
const write = async (name, bytes, old) =>
  upload(name, Buffer.from(bytes), { folder: root.id, space: "private", ...(old && { replace: old.id, baseVersionId: old.versionId }) });
const chapter = (body) =>
  '<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Archive</title><link rel="stylesheet" href="https://tracking.invalid/x.css"/></head><body>' +
  body +
  "</body></html>";
const book = {
  mimetype: "application/epub+zip",
  "META-INF/container.xml":
    '<container><rootfiles><rootfile full-path="EPUB/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  "EPUB/content.opf":
    '<package><metadata><dc:title>Notes from the estuary</dc:title><dc:creator>Lena Rivera</dc:creator></metadata><manifest><item id="a" href="arrival.xhtml" media-type="application/xhtml+xml"/><item id="b" href="midday.xhtml" media-type="application/xhtml+xml"/><item id="c" href="eve.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/><itemref idref="c"/></spine></package>',
  "EPUB/eve.xhtml": chapter(
    "<h1>The last ferry</h1><p>The lantern on the pier came on at six. From the ferry, the station looked like a single pale window.</p>",
  ),
  "EPUB/midday.xhtml": chapter(
    "<h2>A break in the clouds</h2><p>午前の記録. The current turned before lunch. A lantern stood on the desk beneath the tide chart.</p><p>We measured the waterline against the first step.</p>",
  ),
  "EPUB/arrival.xhtml": chapter(
    '<h1>At the field station</h1><p>There were three of us on the first crossing. I had the paper maps, still damp from the walk down to the pier.</p><p>By the time we reached the station, the clouds were low enough to hide the ridge across the channel.</p><a href="https://tracking.invalid/a">Field notes</a><script>fetch("https://tracking.invalid/script")</script><img src="https://tracking.invalid/a.png"/><iframe src="https://tracking.invalid/b"/>',
  ),
};
const bytes = await zip(book);
const file = await write("Estuary " + tag + ".epub", bytes);
const locked = await write("Restricted " + tag + ".epub", await zip({ ...book, "META-INF/encryption.xml": "test" }));
const nested = await write("Library " + tag + ".zip", await zip({ "Estuary.epub": bytes }));
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1320, height: 910 }, reducedMotion: "reduce" });
page.setDefaultTimeout(17500);
const errors = [],
  external = [],
  positions = [];
const view = page.locator(".files-epub").first();
const text = view.locator(".files-epub-text");
const chapterSelect = view.getByRole("combobox", { name: "Chapter" });
const capture = async (label) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/book-" + engine + "-" + label + ".png", animations: "disabled" });
};
const inspect = async (label) => {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await capture(label);
  assert.deepEqual(
    await view.evaluate((el) =>
      [el, ...el.querySelectorAll(".files-reader-tools,.files-reader-body,.files-paper,.files-epub-text")]
        .filter((n) => n.scrollWidth > n.clientWidth + 1)
        .map((n) => [n.className, n.clientWidth, n.scrollWidth]),
    ),
    [],
    label,
  );
  if (engine === "chromium") {
    const report = await view.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(report, [], label);
  }
};
const open = (f) => page.goto(origin + "/files?item=" + encodeURIComponent(f.urn));
const click = (name, scope = view) => scope.getByRole("button", { name, exact: true }).click();
page.on("pageerror", (e) => errors.push(e.message));
await page.route("https://tracking.invalid/**", (route) => {
  external.push(1);
  return route.abort();
});
page.on("request", (r) => {
  const url = new URL(r.url());
  if (url.hostname === "tracking.invalid" || url.href.includes("lantern") || r.postData()?.includes("lantern")) external.push(1);
  if (url.pathname === "/api/drive/actions" && r.method() === "POST") {
    const data = r.postDataJSON();
    if (data.op === "position" && data.position) positions.push(data);
  }
});
try {
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await open(file);
  await text.getByText(/first crossing/).waitFor();
  assert.equal(await view.locator("a,script,img,iframe,style,object").count(), 0);
  await inspect("first");
  await click("Next chapter");
  await view.getByText("Chapter 2 of 3").waitFor();
  await view.getByRole("region", { name: "Book text" }).press("ArrowRight");
  await view.getByText("Chapter 3 of 3").waitFor();
  await page.setViewportSize({ width: 320, height: 800 });
  await click("Zoom in");
  await page.waitForFunction(() => {
    const node = document.querySelector(".files-epub-text");
    return node && getComputedStyle(node).fontSize === "22.5px";
  });
  await inspect("phone");
  await chapterSelect.selectOption("0");
  await text.getByText(/first crossing/).waitFor();
  await click("Find in file");
  const input = view.getByLabel("Find text in file");
  await input.fill("lantern");
  await input.press("Enter");
  await text.locator("mark").filter({ hasText: "lantern" }).waitFor();
  await view.getByText("Chapter 2 of 3").waitFor();
  assert.match(await text.innerText(), /午前/);
  await click("Next match");
  await view.getByText("Chapter 3 of 3").waitFor();
  assert.match(await text.innerText(), /pale window/);
  await inspect("find");
  await input.fill("the last ferry");
  await input.press("Enter");
  await text.locator("h2 mark").filter({ hasText: "The last ferry" }).waitFor();
  await view.getByText("Chapter 3 of 3").waitFor();
  await click("Close find");
  await page.setViewportSize({ width: 1320, height: 910 });
  const written = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/drive/actions" && r.request().postDataJSON()?.position?.value === 2 && r.status() === 200,
  );
  await click("Previous chapter");
  await written;
  await page.reload();
  await click("Continue at chapter 2");
  await view.getByText("Chapter 2 of 3").waitFor();
  const query = { op: "position", id: file.id, version: file.versionId };
  assert.deepEqual(await owner.post("/actions", query), { kind: "page", value: 2 });
  const grant = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  assert.equal(await member.post("/actions", query), null);
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await open(locked);
  await page.getByText(/rights or encryption information/).waitFor();
  assert.equal(await view.count(), 0);
  await open(nested);
  await page.locator('[data-archive-path="Estuary.epub"]').click();
  await click("Next chapter");
  await view.getByText("Chapter 2 of 3").waitFor();
  assert(positions.every((p) => p.id === file.id && p.version === file.versionId));
  if (engine === "chromium") {
    await page.goto(origin + "/files?folder=" + root.id);
    await click("Actions for " + file.name, page);
    await page.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
    await click("Save in this tab", page);
    await page.getByText("Available offline in this tab.", { exact: true }).waitFor();
    await click("Done", page);
    await page.context().setOffline(true);
    await click("Open offline files", page);
    await page.locator(".files-offline-name").filter({ hasText: file.name }).click();
    await chapterSelect.selectOption("2");
    await text.getByText(/pale window/).waitFor();
    await click("Close offline preview", page);
    await page.context().setOffline(false);
  }
  const other = await write(file.name, await zip({ ...book, "EPUB/arrival.xhtml": chapter("<h1>New edition</h1>") }), file);
  assert.equal(await owner.post("/actions", { ...query, version: other.versionId }), null);
  await open(other);
  await text.getByRole("heading", { name: "New edition" }).waitFor();
  assert.equal(await view.getByText("Continue at chapter 2").count(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log(
    engine,
    "EPUB spine, chapter controls, keyboard, private place, revision, Unicode Find, no external content, protected publication, ZIP, mobile" +
      (engine === "chromium" ? ", offline and three accessibility scans" : "") +
      " passed",
  );
} catch (error) {
  await capture("failure");
  console.error((await page.locator("body").innerText()).slice(-460));
  throw error;
} finally {
  await browser.close();
}
