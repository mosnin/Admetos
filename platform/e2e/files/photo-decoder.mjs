// Standalone optional renderer test. Generate the synthetic photos with photo-fixtures.py.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium",
  src = process.env.FILES_OFFICE_DIR;
assert(src);
const owner = as("owner"),
  other = as("member");
const prefs = await owner.get("/display");
const folder = await owner.post("/folders", { name: "Survey " + randomUUID().slice(0, 6), space: "private" });
const path = origin + "/files?space=private&folder=" + folder.id;
const files = [],
  data = [];
for (const [i, ext] of ["heic", "tiff", "png", "psd"].entries()) {
  data.push(await readFile(join(src, "Elevation." + ext)));
  const f = await upload(["A North.", "B South.", "C West.", "D Design."][i] + ext, data[i], { space: "private", folder: folder.id });
  files.push(f);
  assert.equal((await owner.get("/files/" + f.id)).mediaType, ext === "psd" ? "image/vnd.adobe.photoshop" : "image/" + ext);
}
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1400, height: 920 }, reducedMotion: "reduce" });
const button = (name, p = page) => p.getByRole("button", { name, exact: true });
const errors = [],
  converted = [],
  originalDesign = [];
page.setDefaultTimeout(24000);
page.on("pageerror", (e) => errors.push(e.message));
const read = (f) => "/files/" + f.id + "/content?v=" + f.versionId;
const proxy = (f) => read(f) + "&rendition=photo";
const snap = async (n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "codec-" + engine + "-" + n + ".png") });
};
async function verify(selector, index) {
  const img = page.locator(selector + '[alt="' + files[index].name + '"]' + (index === 2 ? "" : '[data-converted="true"]'));
  await img.waitFor();
  const props = await img.evaluate(async (el) => {
    await el.decode();
    return [el.alt, el.naturalWidth, el.naturalHeight, !!el.dataset.converted, el.src];
  });
  const url = new URL(props.pop());
  url.searchParams.delete("ctx");
  assert.equal(url.href, origin + "/api/drive" + (index === 2 ? read : proxy)(files[index]));
  assert.deepEqual(props, [files[index].name, 1120, 672, index !== 2]);
}
try {
  await owner.post("/display", { layout: "list", sort: "name", ascending: true });
  // Exercise the fallback deterministically even on devices with a native decoder.
  for (const f of files.slice(0, 2))
    await page.route(
      (url) => url.pathname === "/api/drive/files/" + f.id + "/content" && !url.searchParams.has("rendition"),
      (r) => r.fulfill({ contentType: "image/png", body: "no native decoder" }),
    );
  page.on("request", (r) => {
    if (r.url().includes("rendition=photo")) converted.push(r.url());
    else if (new URL(r.url()).pathname.endsWith("/" + files[3].id + "/content")) originalDesign.push(r.url());
  });
  await page.goto(path);
  await button(files[0].name).click();
  await verify(".files-picture img", 0);
  await page.getByText("Converted preview", { exact: true }).waitFor();
  await snap("heic");
  await button("Start slideshow").click();
  const reel = page.getByRole("dialog", { name: "Photo slideshow", exact: true });
  await button("Pause slideshow", reel).click();
  await verify(".files-photo-stage img", 0);
  await button("Next photo", reel).click();
  await verify(".files-photo-stage img", 1);
  await snap("tiff");
  await button("Next photo", reel).click();
  await verify(".files-photo-stage img", 2);
  await button("Next photo", reel).click();
  await verify(".files-photo-stage img", 3);
  await reel.getByText(/PSD composite/).waitFor();
  await button("Back to preview", reel).click();
  await button("Close preview").click();
  await button(files[3].name).click();
  await verify(".files-picture img", 3);
  await page.getByText("PSD composite · Layers in original").waitFor();
  const rgb = await page.locator(".files-picture img").evaluate((img) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 80, 100, 1, 1, 0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  });
  for (const [i, channel] of [67, 70, 147].entries()) assert(Math.abs(rgb[i] - channel) <= 10);
  assert.deepEqual(originalDesign, []);
  await snap("design");
  await button("Close preview").click();
  await button(files[1].name).focus();
  await page.keyboard.press("Alt+p");
  await verify(".files-inspector .files-picture img", 1);
  await page.locator(".files-inspector").getByText("First page preview").waitFor();
  await snap("side");
  await page.goto(path);
  await page.setViewportSize({ width: 360, height: 740 });
  await button(files[1].name).click();
  await verify(".files-picture img", 1);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await snap("small");
  assert(!converted.some((url) => url.includes(files[2].id)));
  const ticks = new Set(converted);
  assert.equal(ticks.size, 3);
  for (const index of [0, 1, 3]) {
    const f = files[index];
    const r = await owner.request(proxy(f));
    assert.equal(r.headers.get("content-type"), "image/webp");
    assert.match(r.headers.get("cache-control"), /no-store/);
    const webp = Buffer.from(await r.arrayBuffer());
    assert.equal(webp.subarray(8, 16).toString(), "WEBPVP8 ");
    assert.deepEqual([webp.readUInt16LE(26), webp.readUInt16LE(28)], [1120, 672]);
    assert.deepEqual(Buffer.from(await (await owner.request(read(f) + "&download=1")).arrayBuffer()), data[index]);
    await other.request(proxy(f), undefined, 404);
  }
  const grant = await owner.post("/items/" + folder.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  const pinned = proxy(files[0]);
  await other.request(pinned, undefined, 206, { range: "bytes=0-63" });
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await other.request(pinned, undefined, 404);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "HEIC, TIFF and PSD private previews, RGB composite, no original PSD read, first page, no native PNG conversion, slideshow, side view, phone layout, original byte comparisons and post-revocation reads passed.",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-530), errors);
  await snap("error");
  throw e;
} finally {
  await browser.close();
  await owner.post("/display", prefs);
}
