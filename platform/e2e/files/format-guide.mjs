import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { as, origin, upload } from "./local-client.mjs";

const owner = as("owner");
const id = randomUUID().slice(0, 8);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, reducedMotion: "reduce" });
const errors = [],
  external = [];
page.setDefaultTimeout(10000);
page.on("pageerror", (e) => errors.push(e.message));
await page.route("https://**/*", (route) => {
  external.push(new URL(route.request().url()).hostname);
  return route.abort();
});
const b = (name) => page.getByRole("button", { name, exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const folder = await owner.post("/folders", { name: "Publishing " + id, space: "private" });
const file = { space: "private", folder: folder.id };
const html = `<!doctype html><html><head><style>h1{color:#1f5582} .lead{color:#136357;font-weight:600} article{padding:20px;background-color:#f1f7fb;border-radius:12px} img{background:url(https://assets.invalid/photo.jpg)}</style></head>
<body><p class="lead">STUDIO · FIELD NOTES</p><h1>A guide to the west garden</h1>
<article><strong>Opening hours</strong><p>Plan a quiet morning visit. The glasshouse opens at nine.</p></article>
<h2>On the path</h2><ul><li>Old oak · Entrance</li><li>Herbs · Terrace</li><li>Water lilies · North pond</li></ul>
<img src="https://assets.invalid/beacon" alt="Map"><iframe src="https://assets.invalid/frame"></iframe><a href="/files">Home</a>
<script>document.title='Unwanted title'</script><form><input name="absent"/></form></body></html>`;
await upload("Garden.html", Buffer.from(html), { ...file, mediaType: "text/html" });
await upload("Palette.ase", Buffer.from([0, 1, 2, 255, 16, 112, 115, 100]), file);
const fixture = await mkdtemp(join(tmpdir(), "files-large-"));
try {
  const archive = join(fixture, "Photos.7z");
  const handle = await open(archive, "wx", 0o600);
  try {
    await handle.truncate(24 * 1024 ** 2 + 1);
  } finally {
    await handle.close();
  }
  await page.goto(origin + "/files?folder=" + folder.id);
  await b("Garden.html").click();
  await page.locator(".files-stage .files-source").waitFor();
  assert.equal(await page.locator(".files-stage iframe").count(), 0);
  await b("Preview HTML").click();
  const frame = page.frameLocator('iframe[title="Static HTML preview"]');
  await frame.getByRole("heading", { name: "A guide to the west garden" }).waitFor();
  assert.equal(await frame.locator("h1").evaluate((n) => getComputedStyle(n).color), "rgb(31, 85, 130)");
  assert.equal(await frame.locator("a,link,script,form,input,iframe,img").count(), 0);
  assert.equal(await frame.locator("body").evaluate(() => self.origin), "null");
  await snap("safe-html");
  await b("Back to source").click();
  await b("Close preview").click();
  await b("Palette.ase").click();
  await page.locator(".files-stage").getByRole("button", { name: "Supported formats" }).click();
  const guide = page.getByRole("dialog", { name: "Supported formats" });
  await guide.getByText("Unavailable previews in this session").click();
  await guide.getByText("Other files · 1").waitFor();
  await guide.getByRole("searchbox").fill(".xlsx");
  await guide.getByText(/Edit simple values or analyze a copy.*formulas, rules, charts and summary tables/).waitFor();
  await snap("format-guide");
  await b("Clear counts").click();
  await b("Done").click();
  await b("Close preview").click();
  const before = await owner.get("/usage");
  await page.setViewportSize({ width: 390, height: 830 });
  await page.getByLabel("Upload files", { exact: true }).setInputFiles(archive);
  const prompt = page.getByRole("dialog", { name: "Before you upload" });
  await prompt.getByText(/Download to open.*24 MiB/).waitFor();
  await snap("format-warning");
  await prompt.getByRole("button", { name: "Cancel" }).click();
  const after = await owner.get("/usage");
  assert.equal(before.reservedBytes, after.reservedBytes);
  assert.equal(before.bytes, after.bytes);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log("Opt-in inert HTML, opaque origin, no remote content, private session counters, format guide and mobile preflight passed");
} catch (err) {
  console.error((await page.locator("body").innerText()).slice(-700));
  await snap("format-error");
  throw err;
} finally {
  await rm(fixture, { recursive: true, force: true });
  await browser.close();
}
