// Integration with FFmpeg, real range reads and the browser's decoder.
// Only the connection estimate and the holds on two responses are synthetic.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { origin, upload, as } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const src = process.env.FILES_OFFICE_DIR;
if (!src) throw Error("Set FILES_OFFICE_DIR to generated office-fixtures.py samples");
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const owner = as("owner");
const p = await browser.newPage({ viewport: { width: 1210, height: 810 }, reducedMotion: "reduce" });
const errors = [],
  variants = [],
  builds = [];
p.setDefaultTimeout(35000);
p.on("pageerror", (e) => errors.push(e.message));
await p.addInitScript(() => {
  const net = Object.assign(new EventTarget(), { effectiveType: "4g", downlink: 30, saveData: false });
  Object.defineProperty(navigator, "connection", { value: net, configurable: true });
});
const bandwidth = (downlink, save = false) =>
  p.evaluate(
    ([rate, saving]) => {
      Object.assign(navigator.connection, { downlink: rate, saveData: saving });
      navigator.connection.dispatchEvent(new Event("change"));
    },
    [downlink, save],
  );
if (engine === "chromium") await p.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
const video = p.locator(".files-stage video"),
  quality = p.getByRole("combobox", { name: "Video quality", exact: true });
const choose = (format) => quality.selectOption(format);
// Leaving a page while WebKit is sending the presence heartbeat can cancel
// the request. Exercise the actual preview close and wait for the worker to
// acknowledge the departure before navigating or tearing down the context.
async function exitPreview(page) {
  const left = page.waitForResponse((response) => response.url().endsWith("/messages") && response.request().postDataJSON()?.t === "leave");
  await page.getByRole("button", { name: "Close preview", exact: true }).click();
  const response = await left;
  assert(response.ok());
  assert.equal(await response.finished(), null);
}
const loaded = (height, seconds) =>
  p.waitForFunction(
    ([h, time]) => {
      const el = document.querySelector(".files-stage video");
      return el?.videoHeight === h && el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - time) < 0.22;
    },
    [height, seconds],
  );
const inspect = async (name) => {
  const stage = p.locator(".files-stage");
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "quality-" + engine + "-" + name + ".png") });
  const overflow = await stage.evaluate((el) =>
    [el, ...el.querySelectorAll(".files-reader-tools,.files-stream")]
      .filter((node) => node.scrollWidth > node.clientWidth + 1)
      .map((node) => node.className),
  );
  assert.deepEqual(overflow, []);
  if (engine === "chromium") {
    const issues = await stage.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(issues, [], name);
  }
};
let step = "upload";
const done = Promise.withResolvers(),
  late = Promise.withResolvers(),
  release = Promise.withResolvers();
try {
  const original = await readFile(join(src, "Reference.mp4"));
  const file = await upload("Field study " + randomUUID().slice(0, 7) + ".mp4", original, { space: "private" });
  const content = "/api/drive/files/" + file.id + "/content";
  let hold = true;
  await p.route("**/api/drive/actions", async (route) => {
    const data = route.request().postDataJSON();
    if (data.op === "rendition" && data.prepare) {
      builds.push(data.format);
      if (hold && data.format === "compact") {
        hold = false;
        const response = await route.fetch();
        done.resolve(response.status());
        await late.promise;
        return route.fulfill({ response });
      }
    }
    return route.continue();
  });
  p.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === content) variants.push([url.searchParams.get("rendition") ?? "original", url.searchParams.get("v")]);
  });
  step = "original";
  await p.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
  await loaded(720, 0);
  assert.equal(await quality.inputValue(), "original");
  await video.evaluate((el) => {
    el.muted = true;
    el.currentTime = 2.75;
    el.playbackRate = 1.5;
  });
  await loaded(720, 2.75);
  await bandwidth(0.6, true);
  assert.deepEqual(builds, []);
  step = "cancel";
  await choose("compact");
  const cancel = p.getByRole("button", { name: "Cancel switch" });
  await cancel.waitFor();
  await inspect("waiting");
  await cancel.click();
  assert(await quality.evaluate((el) => el === document.activeElement));
  await loaded(720, 2.75);
  assert.equal(
    await Promise.race([
      done.promise,
      new Promise((_, reject) => {
        const handle = setTimeout(() => reject(Error("Missing renderer")), 35000);
        handle.unref();
      }),
    ]),
    200,
  );
  const completed = p.waitForResponse(
    (response) =>
      response.url().endsWith("/api/drive/actions") &&
      response.request().postDataJSON()?.format === "compact" &&
      response.request().postDataJSON()?.prepare,
  );
  late.resolve();
  await completed;
  await quality.waitFor();
  assert.equal(await quality.inputValue(), "original");
  assert(variants.every(([variant]) => variant === "original"));
  step = "auto";
  await bandwidth(30);
  await choose("auto");
  await loaded(720, 2.75);
  await bandwidth(2);
  await loaded(480, 2.75);
  assert.equal(await quality.inputValue(), "auto");
  assert.deepEqual(await video.evaluate((el) => [el.paused, el.muted, el.playbackRate]), [true, true, 1.5]);
  await inspect("auto");
  step = "compact";
  const switchAt = variants.length;
  await bandwidth(0.4);
  await loaded(240, 2.75);
  assert(variants.slice(switchAt).every(([variant]) => variant === "compact"));
  assert.equal(await quality.locator("option:checked").innerText(), "Auto · 240p");
  assert.deepEqual(await video.evaluate((el) => [el.paused, el.muted, el.playbackRate]), [true, true, 1.5]);
  await p.setViewportSize({ width: 350, height: 820 });
  await inspect("phone");
  await bandwidth(50);
  await video.evaluate((el) => {
    el.currentTime = 4.75;
  });
  await loaded(240, 4.75);
  step = "manual";
  await choose("mobile");
  await loaded(480, 4.75);
  await bandwidth(0.25, true);
  await video.evaluate((el) => {
    el.currentTime = 2;
  });
  await loaded(480, 2);
  await quality.focus();
  await choose("original");
  await loaded(720, 2);
  assert(await quality.evaluate((el) => el === document.activeElement));
  assert(variants.every(([, rev]) => rev === file.versionId));
  assert.deepEqual(builds, ["compact", "mobile"]);
  step = "stalled";
  // A fresh context prevents reuse of an already decoded video after
  // reload. No network hints here, only an actual held initial read.
  // The browser must decide to change quality without a synthetic event.
  const cold = await browser.newPage({ reducedMotion: "reduce" });
  cold.on("pageerror", (e) => errors.push(e.message));
  cold.setDefaultTimeout(35000);
  await cold.addInitScript(() => {
    Object.defineProperty(navigator, "connection", { value: undefined, configurable: true });
  });
  let held = 0;
  await cold.route(
    (url) => url.pathname === content && !url.searchParams.has("rendition"),
    async (route) => {
      held++;
      await release.promise;
      await route.abort().catch(() => {});
    },
  );
  await cold.goto(origin + "/files?item=" + encodeURIComponent(file.urn), { waitUntil: "domcontentloaded" });
  const selector = cold.getByRole("combobox", { name: "Video quality", exact: true });
  await selector.selectOption("auto");
  await cold.waitForFunction(() => {
    const el = document.querySelector(".files-stage video");
    return el?.videoHeight === 480 && el.readyState >= 1;
  });
  assert(held > 0);
  release.resolve();
  assert.equal(await selector.locator("option:checked").innerText(), "Auto · 480p");
  await exitPreview(cold);
  await cold.close();
  assert.deepEqual(builds, ["compact", "mobile"]);
  step = "efficient";
  await exitPreview(p);
  await p.setViewportSize({ width: 1210, height: 810 });
  const tiny = await upload("Still " + randomUUID().slice(0, 7) + ".mp4", await readFile(join(src, "Still.mp4")), { space: "private" });
  await p.goto(origin + "/files?item=" + encodeURIComponent(tiny.urn));
  await loaded(180, 0);
  await p.evaluate(() => {
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: Object.assign(new EventTarget(), { downlink: 0.4, saveData: true }),
    });
  });
  await choose("auto");
  await p.getByText("This copy won’t save data.", { exact: false }).waitFor();
  await inspect("efficient");
  assert.equal(await quality.locator("option:checked").innerText(), "Auto · Original");
  assert(!new URL(await video.evaluate((el) => el.currentSrc)).searchParams.has("rendition"));
  await p.getByRole("button", { name: "Dismiss", exact: true }).click();
  assert.equal(await quality.inputValue(), "original");
  step = "rights";
  await exitPreview(p);
  const link = "/files/" + file.id + "/content?v=" + file.versionId;
  const grant = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  const member = as("member"),
    headers = { range: "bytes=0-127" };
  const lengths = [original.length];
  for (const format of ["mobile", "compact"]) {
    const response = await member.request(link + "&rendition=" + format, undefined, 206, headers);
    assert.equal((await response.arrayBuffer()).byteLength, 128);
    lengths.push(Number(response.headers.get("content-range").split("/")[1]));
  }
  assert(lengths[0] > lengths[1] && lengths[1] > lengths[2] && lengths[2] > 0);
  await owner.post("/shares/" + grant.share.id + "/revoke");
  for (const format of ["mobile", "compact"]) await member.request(link + "&rendition=" + format, undefined, 404, headers);
  await owner.request(link + "&rendition=compact&rendition=mobile", undefined, 400);
  assert.deepEqual(Buffer.from(await (await owner.request(link + "&download=1")).arrayBuffer()), original);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Original, 480p and 240p bytes",
    lengths,
    "automatic changes, held reads, efficient original, manual overrides, late cancellation, seek, speed, mute, cached variants, revocation, narrow layout and original download passed",
  );
} catch (e) {
  console.error(
    step,
    variants.slice(-6).map((x) => x[0]),
    errors,
    (await p.locator("body").innerText()).slice(-430),
  );
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "quality-" + engine + "-failed.png") });
  throw e;
} finally {
  release.resolve();
  late.resolve();
  await browser.close();
}
