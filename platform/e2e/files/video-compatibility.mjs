// Use generated silent clips that commonly have no native browser decoder.
// Run against the loopback Files stack with the private renderer fixture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { origin, as, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const engine = process.env.FILES_ENGINE || "chromium";
const ffmpeg = process.env.FILES_FFMPEG || "ffmpeg";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const work = await mkdtemp(join(tmpdir(), "files-compat-"));
const owner = as("owner"),
  member = as("member");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
let page;
const shot = async (stage) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "playback-" + engine + "-" + stage + ".png") });
};
async function revokeBeforePlaying(file, errors) {
  // An already cached preview must be checked again between offering a
  // conversion and using it, even if its URL never reached this reader.
  const { share } = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  page = await browser.newPage({
    extraHTTPHeaders: { "x-fixture-person": "member" },
    viewport: { width: 360, height: 790 },
    reducedMotion: "reduce",
  });
  const uses = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname.endsWith("/content") && url.searchParams.has("rendition")) uses.push("read");
    if (url.pathname.endsWith("/actions") && r.method() === "POST" && r.postDataJSON()?.prepare) uses.push("convert");
  });
  await page.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
  const stage = page.locator(".files-stage");
  const play = stage.getByRole("button", { name: "Play as MP4" });
  await play.waitFor();
  await owner.post("/shares/" + share.id + "/revoke");
  await play.click();
  const retry = stage.getByRole("button", { name: "Retry conversion" });
  await retry.waitFor();
  await stage.getByText("This version is unavailable. Check that you still have access.").waitFor();
  await shot("revoked");
  const denial = page.waitForResponse(
    (r) => r.url().endsWith("/actions") && r.request().postDataJSON()?.op === "rendition" && r.status() === 404,
  );
  await retry.click();
  await denial;
  await stage.getByRole("button", { name: "Dismiss", exact: true }).click();
  await stage.getByRole("button", { name: "Retry stream" }).waitFor();
  assert.equal(await stage.locator("video").evaluate((el) => el.readyState), 0);
  assert.deepEqual(uses, []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log(engine, "Revoking access before Play as MP4 also blocked retry and the cached preview.");
}
try {
  for (const [ext, mime] of [
    ["avi", "video/x-msvideo"],
    ["mkv", "video/x-matroska"],
  ]) {
    const name = "Field test " + randomUUID().slice(0, 7) + "." + ext;
    const path = join(work, name);
    execFileSync(ffmpeg, [
      "-v",
      "error",
      "-nostdin",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=400x224:rate=12:duration=5",
      "-an",
      "-threads",
      "1",
      "-c:v",
      "ffv1",
      path,
    ]);
    const original = await readFile(path);
    const file = await upload(name, original, { space: "private" });
    const link = "/files/" + file.id + "/content?v=" + file.versionId;
    const first = await owner.request(link, undefined, 206, { range: "bytes=0-23" });
    assert.equal(first.headers.get("content-type")?.split(";")[0], mime);
    assert.deepEqual(Buffer.from(await first.arrayBuffer()), original.subarray(0, 24));
    const responsive = ext === "mkv";
    page = await browser.newPage({
      viewport: responsive ? { width: 390, height: 844 } : { width: 1250, height: 850 },
      reducedMotion: "reduce",
    });
    if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
    const errors = [],
      requests = [];
    page.setDefaultTimeout(32000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (new URL(r.url()).pathname !== "/api/drive/actions" || r.method() !== "POST") return;
      const data = r.postDataJSON();
      if (data?.op === "rendition" && data.prepare) requests.push([data.version, data.format]);
    });
    await page.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
    const stage = page.locator(".files-stage");
    const player = stage.locator("video");
    const quality = stage.getByRole("combobox", { name: "Video quality" });
    const fallback = stage.getByRole("button", { name: "Play as MP4" });
    await quality.waitFor();
    await page.waitForFunction(() => {
      const el = document.querySelector(".files-stage video");
      return el?.error || (el?.videoHeight && el.readyState >= 1);
    });
    const failed = await player.evaluate((el) => !!el.error);
    assert.deepEqual(requests, []);
    assert.equal(await quality.inputValue(), "original");
    if (failed) {
      await fallback.waitFor();
      await shot(ext + "-choice");
      assert(await fallback.evaluate((el) => el.getBoundingClientRect().right <= innerWidth));
      if (engine === "chromium") {
        const issues = await stage.evaluate(async (s) =>
          (
            await window.axe.run(s, {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
              resultTypes: ["violations"],
            })
          ).violations.map((v) => [v.id, v.nodes[0]?.target]),
        );
        assert.deepEqual(issues, []);
      }
      await player.evaluate((el) => {
        el.muted = true;
      });
      await fallback.click();
    } else {
      // A platform with its own decoder can still ask for a smaller copy.
      assert.equal(await fallback.count(), 0);
      await quality.selectOption("mobile");
    }
    if (engine === "chromium" && ext === "avi") assert(failed, "Expected the FFV1/AVI fixture to exercise the compatibility action");
    await page.waitForFunction(
      () => {
        const el = document.querySelector(".files-stage video");
        return el?.currentSrc.includes("rendition=mobile") && !el.error && el.readyState >= 1 && el.videoHeight === 224;
      },
      null,
      { timeout: 60000 },
    );
    assert.deepEqual(requests, [[file.versionId, "mobile"]]);
    assert.equal(await quality.inputValue(), "mobile");
    if (failed) {
      assert(await quality.evaluate((el) => el === document.activeElement));
      await page.waitForFunction(
        () => document.querySelector(".files-stage video")?.currentTime > 0.1 || document.body.innerText.includes("Press play to continue"),
      );
    }
    await player.evaluate(async (el) => {
      el.muted = true;
      el.pause();
      el.currentTime = 2.75;
    });
    await page.waitForFunction(() => {
      const el = document.querySelector(".files-stage video");
      return !el.seeking && el.readyState >= 2 && Math.abs(el.currentTime - 2.75) < 0.2;
    });
    await shot(ext + "-playing");
    assert.equal(await fallback.count(), 0);
    const bytes = await owner.request(link + "&rendition=mobile", undefined, 206, { range: "bytes=0-23" });
    assert.equal(bytes.headers.get("content-type"), "video/mp4");
    assert.equal(Buffer.from(await bytes.arrayBuffer()).toString("ascii", 4, 8), "ftyp");
    await member.request(link + "&rendition=mobile", undefined, 404);
    assert.equal(digest(Buffer.from(await (await owner.request(link + "&download=1")).arrayBuffer())), digest(original));
    assert.deepEqual(errors, []);
    console.log(
      engine,
      ext,
      failed ? "manual compatibility action" : "native playback and manual quality change",
      original.length,
      "bytes. Verified type, private playback, seek, exact download and one authorized conversion.",
    );
    await page.close();
    if (failed && ext === "mkv") await revokeBeforePlaying(file, errors);
  }
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator("body").innerText()).slice(-510));
    await shot("failed");
  }
  throw error;
} finally {
  await browser.close();
  await rm(work, { recursive: true, force: true });
}
