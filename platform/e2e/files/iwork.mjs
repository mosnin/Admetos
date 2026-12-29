// Generated packages with embedded Quick Look files. No customer documents.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { zip, pdf } from "./fixtures.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium",
  tag = randomUUID().slice(0, 6),
  owner = as("owner");
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1312, height: 900 }, reducedMotion: "reduce" });
page.setDefaultTimeout(18000);
const errors = [],
  requests = [],
  unexpected = [];
const view = page.locator(".files-iwork").first();
const snap = async (label) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/iwork-" + engine + "-" + label + ".png", animations: "disabled" });
};
const check = async (label) => {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await snap(label);
  const overflow = await view.evaluate((el) =>
    [el, ...el.querySelectorAll(".files-reader-tools")]
      .filter((n) => n.scrollWidth > n.clientWidth + 1)
      .map((n) => [n.className, n.scrollWidth, n.clientWidth]),
  );
  assert.deepEqual(overflow, [], label);
  if (engine === "chromium") {
    const audit = await view.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(audit, [], label);
  }
};
const open = (item) => page.goto(origin + "/files?item=" + encodeURIComponent(item.urn));
const click = (label, root = page) => root.getByRole("button", { name: label, exact: true }).click();
const ready = () => page.waitForFunction(() => document.querySelector(".files-iwork img")?.naturalWidth === 900);
const loaded = (n) => view.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page ' + n + '"]').waitFor();
page.on("pageerror", (e) => errors.push(e.message));
try {
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  const jpeg = Buffer.from(
    await page.evaluate(() => {
      const cv = document.createElement("canvas");
      cv.width = 900;
      cv.height = 540;
      const c = cv.getContext("2d");
      c.fillStyle = "#f6f6fb";
      c.fillRect(0, 0, 900, 540);
      c.fillStyle = "#262943";
      c.font = "bold 36px sans-serif";
      c.fillText("Monthly visitors", 58, 76);
      c.font = "22px sans-serif";
      c.fillStyle = "#616682";
      c.fillText("Field station   /   Spring count", 58, 119);
      const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"];
      [82, 130, 115, 201, 218, 236].forEach((h, i) => {
        c.fillStyle = i === 5 ? "#24453f" : "#93c6b7";
        c.fillRect(60 + i * 134, 440 - h, 95, h);
        c.fillStyle = "#262943";
        c.fillText(months[i], 84 + i * 134, 477);
        c.fillText(String(h), 86 + i * 134, 425 - h);
      });
      return cv.toDataURL("image/jpeg", 0.96).split(",")[1];
    }),
    "base64",
  );
  const root = await owner.post("/folders", { space: "private", name: "Apple documents " + tag });
  const write = async (name, files) => upload(name, Buffer.from(await zip(files)), { space: "private", folder: root.id });
  const numbers = await write("Field station " + tag + ".numbers", {
    "Index/Document.iwa": "fixture",
    "preview.jpg": jpeg,
    "Data/video.mov": Buffer.alloc(9 * 1024 ** 2, 5),
  });
  const key = await write("Slides " + tag + ".key", {
    "index.apxl": "fixture",
    "QuickLook/Preview.pdf": pdf("Island lecture"),
    "QuickLook/Thumbnail.jpg": jpeg,
  });
  const pages = await write("Notes " + tag + ".pages", {
    "index.xml.gz": "fixture",
    "QuickLook/Preview.pdf": pdf("Return journey", { field: true }),
  });
  const missing = await write("No preview " + tag + ".pages", {
    "Index/Document.iwa": "fixture",
    "Data/personal.jpg": jpeg,
    "preview.jpg": '<svg><image href="https://tracking.invalid/"/></svg>',
  });
  const nested = await write("Presentations " + tag + ".zip", {
    "Introduction.key": await zip({ "Index.zip": "fixture", "preview.jpg": jpeg }),
  });
  const search = await owner.get("?view=search&q=" + encodeURIComponent("type:sheet " + tag));
  assert(
    search.items.some((it) => it.id === numbers.id),
    "Numbers must match a spreadsheet filter",
  );
  const match = (url) => new URL(url).pathname.endsWith("/" + numbers.id + "/content");
  await page.route("https://tracking.invalid/**", (route) => {
    unexpected.push(1);
    return route.abort();
  });
  page.on("response", (r) => {
    if (match(r.url()))
      requests.push({
        version: new URL(r.url()).searchParams.get("v"),
        range: r.request().headers().range,
        length: Number(r.headers()["content-length"]),
        status: r.status(),
      });
  });
  await open(numbers);
  await ready();
  await view.getByText("Saved image preview").waitFor();
  await check("sheet");
  await click("Zoom in", view);
  await click("125% · Reset zoom", view);
  await page.setViewportSize({ width: 320, height: 800 });
  await check("phone");
  assert(
    requests.length > 1 && requests.every((r) => r.version === numbers.versionId && r.status === 206 && r.range && r.length > 0),
    JSON.stringify(requests),
  );
  const total = requests.reduce((sum, r) => sum + r.length, 0);
  assert(total < 500 * 1024, "Unexpected full media read");
  await page.setViewportSize({ width: 1312, height: 900 });
  await open(pages);
  await loaded(1);
  assert.equal(await view.getByRole("button", { name: /Annotate|Fill form/ }).count(), 0);
  await click("Next page", view);
  await loaded(2);
  await click("Text", view);
  await view.getByText(/Return journey/).waitFor();
  await check("text");
  await open(key);
  await loaded(1);
  await click("Next page", view);
  await loaded(2);
  await check("slide");
  await open(missing);
  await page.getByText(/No supported preview is saved/).waitFor();
  assert.equal(await view.count(), 0);
  await open(nested);
  await page.locator('[data-archive-path="Introduction.key"]').click();
  await ready();
  if (engine === "chromium") {
    await page.goto(origin + "/files?folder=" + root.id);
    await click("Actions for " + pages.name);
    await page.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
    await click("Save in this tab");
    await page.getByText("Available offline in this tab.", { exact: true }).waitFor();
    await click("Done");
    await page.context().setOffline(true);
    await click("Open offline files");
    await page.locator(".files-offline-name").filter({ hasText: pages.name }).click();
    await loaded(1);
    await click("Next page", view);
    await loaded(2);
    await click("Close offline preview");
    await page.context().setOffline(false);
  }
  const grant = await owner.post("/items/" + numbers.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await page.setExtraHTTPHeaders({ "x-fixture-person": "member" });
  let count = 0;
  await page.route("**/files/" + numbers.id + "/content*", async (route) => {
    if (route.request().headers().range !== "bytes=0-0" && ++count === 2) await owner.post("/shares/" + grant.share.id + "/revoke");
    await route.continue();
  });
  await open(numbers);
  await page
    .getByText(/no longer have access|no longer available|can’t open this file|Preview unavailable/i)
    .first()
    .waitFor();
  assert(count >= 2);
  assert.equal(await view.count(), 0);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Apple saved previews. JPEG, PDF pages, slides, nested ZIP, blocked fake image, spreadsheet search, access loss. Fetched",
    total,
    "bytes of",
    numbers.sizeBytes,
    engine === "chromium" ? "with offline and four accessibility checks" : "",
  );
} catch (e) {
  await snap("error");
  console.error((await page.locator("body").innerText()).slice(-560));
  throw e;
} finally {
  await browser.close();
}
