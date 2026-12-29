// Inspect the rendered pixels as well as the rebuilt drawing and original.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { chromium, firefox, webkit } from "playwright-core";
import { origin, as, upload } from "./local-client.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner");
const key = randomUUID().slice(0, 7);
const root = await owner.post("/folders", { space: "private", name: "Prints " + key });
const name = "Cliffs " + key + ".svg";
const source = `<?xml version="1.0" encoding="UTF-8"?>
<svg viewBox="0 0 720 440" xmlns="http://www.w3.org/2000/svg" onload="document.title='unused'">
<title>Coastal cliffs</title>
<defs>
  <linearGradient id="sky" x1="0" x2="0" y1="0" y2="1">
    <stop offset="0%" stop-color="#5bbbbd"/>
    <stop offset="100%" stop-color="#ffe1a8"/>
  </linearGradient>
  <g id="sail"><path d="M-13 0h26l-3 4h-18Z" fill="#123551"/><path d="M-6 -2L0 -20L8 -2Z" fill="#ffffff"/></g>
</defs>
<style>.sun{fill:#ffdf73}.light{fill:#fff}</style>
<rect width="720" height="440" fill="#064c67"/>
<rect width="720" height="270" fill="url(#sky)"/>
<circle class="sun" cx="503" cy="122" r="66"/>
<path d="M0 150L160 201L298 174L399 238L520 250L720 180V270H0Z" fill="#379299"/>
<path d="M0 80L214 149L270 231L416 264L324 293L92 302L0 383Z" fill="#12504e"/>
<path d="M0 160L66 171L149 232L224 260L162 329L0 354Z" fill="#123441"/>
<path d="M0 373L152 331L250 333L378 381L604 440H0Z" fill="#ffd89f"/>
<path d="M0 392L167 342L271 376L370 440H0Z" fill="#0c2727"/>
<use href="#sail" x="460" y="320"/><use href="#sail" x="580" y="344"/>
<text x="32" y="46" font-size="16" font-family="sans-serif" font-weight="bold" letter-spacing="3" class="light">COASTAL STUDIES</text>
<image href="https://assets.invalid/unused"/>
<foreignObject><iframe src="https://assets.invalid/unused"></iframe></foreignObject>
<script>document.title='unused'</script>
</svg>`;
const write = (name, svg) => upload(name, Buffer.from(svg), { space: "private", folder: root.id, mediaType: "image/svg+xml" });
const stored = await write(name, source);
const broken = "Unsupported.svg";
await write(broken, '<svg viewBox="0 0 0 10"><rect height="50"/></svg>');
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1160, height: 802 }, reducedMotion: "reduce" });
const errors = [],
  outside = [];
page.setDefaultTimeout(15000);
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  const u = new URL(r.url());
  if (/^https?:$/.test(u.protocol) && u.origin !== origin) outside.push(u.hostname);
});
await page.route("https://**/*", (route) => route.abort());
const click = (label) => page.getByRole("button", { name: label, exact: true }).click();
const stage = page.locator(".files-stage");
const inspect = async (label) => {
  const area = stage.locator(".files-vector");
  await area.waitFor();
  await page.waitForTimeout(160);
  assert(await area.evaluate((n) => n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().right <= innerWidth + 1));
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/vector-" + engine + "-" + label + ".png", animations: "disabled" });
  if (engine === "chromium") {
    const issues = await area.evaluate(async (node) =>
      (
        await axe.run(node, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(issues, []);
  }
};
let step = "source";
try {
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  // The application's connect-src deliberately excludes blob: URLs.
  // Observe our synthetic drawing as it is handed to the image decoder.
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    const drawings = new Map();
    window.drawings = drawings;
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      if (blob.type === "image/svg+xml") drawings.set(url, blob);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      drawings.delete(url);
      return revoke(url);
    };
  });
  await page.goto(origin + "/files?folder=" + root.id);
  await click(name);
  await stage.locator(".files-text").filter({ hasText: "Coastal cliffs" }).waitFor();
  assert.equal(await stage.locator("iframe,img,.files-vector").count(), 0);
  await click("Preview SVG");
  const img = stage.getByRole("img", { name: "Coastal cliffs" });
  await img.waitFor();
  await stage.getByText(/Some features were omitted/).waitFor();
  step = "pixels";
  const result = await img.evaluate(async (img) => {
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    // WebKit draws an attached SVG into its current CSS box. Sample a
    // second decode at the actual dimensions of the same rebuilt bytes.
    const pixels = new Image();
    pixels.src = img.src;
    await pixels.decode();
    ctx.drawImage(pixels, 0, 0, canvas.width, canvas.height);
    const pixel = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    return {
      width: canvas.width,
      height: canvas.height,
      sun: pixel(503, 122),
      sea: pixel(630, 395),
      boat: pixel(460, 314),
      source: await window.drawings.get(img.src).text(),
    };
  });
  assert.deepEqual([result.width, result.height], [720, 440]);
  assert.deepEqual(result.sun, [255, 223, 115, 255]);
  assert.deepEqual(result.sea, [6, 76, 103, 255]);
  assert.deepEqual(result.boat, [255, 255, 255, 255]);
  assert.doesNotMatch(result.source, /unused|https:|foreignObject|script|href|onload|<image/i);
  assert.match(result.source, /fill="url\(#paint0\)"/);
  await inspect("fit");
  step = "phone";
  await page.setViewportSize({ width: 320, height: 680 });
  await stage.getByLabel("Drawing background").selectOption("dark");
  await stage.getByLabel("Drawing zoom").selectOption("200");
  await page.waitForFunction(() => document.querySelector(".files-vector-stage img")?.getBoundingClientRect().width === 1440);
  await stage.locator(".files-vector-stage").evaluate((n) => n.scrollTo(530, 200));
  await inspect("zoom");
  await stage.getByLabel("Drawing zoom").selectOption("0");
  await stage.getByLabel("Drawing background").selectOption("check");
  await page.waitForFunction(() => document.querySelector(".files-vector-stage img")?.getBoundingClientRect().width <= 320);
  await inspect("phone");
  step = "source again";
  await click("Back to source");
  await stage.locator(".files-text").filter({ hasText: "Coastal cliffs" }).waitFor();
  assert.equal(await stage.locator(".files-vector").count(), 0);
  await page.waitForFunction(() => window.drawings.size === 0);
  await click("Close preview");
  await click(broken);
  await click("Preview SVG");
  await stage
    .getByRole("alert")
    .filter({ hasText: /unsupported features/ })
    .waitFor();
  await click("Back to source");
  await click("Close preview");
  const original = await owner.request("/files/" + stored.id + "/content");
  assert.match(original.headers.get("content-disposition") ?? "", /attachment/);
  assert.equal(await original.text(), source);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log(
    engine,
    "SVG source, gradient, local references, RGB pixels, 320px zoom, unsupported drawing, no remote requests and unmodified attachment passed.",
  );
} catch (error) {
  console.error(step, errors, outside, (await page.locator("body").innerText()).slice(-500));
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/vector-" + engine + "-failure.png" });
  throw error;
} finally {
  await browser.close();
}
