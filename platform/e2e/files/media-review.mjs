import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { media } from "./fixtures.mjs";
import { readFile } from "node:fs/promises";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1366, height: 910 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(10000);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const field = (name) => page.getByLabel(name, { exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const owner = as("owner"),
  tag = randomUUID().slice(0, 8);
const word = "Solstice" + tag,
  name = "Interview " + tag + ".wav";
const text =
  "WEBVTT\n\n00:00.000 --> 00:04.000\nOpening remarks\n\n00:05.000 --> 00:09.000\nThe " +
  word +
  " proposal\n\n00:12.000 --> 00:18.000\nAudience questions\n";
const time = async (n) =>
  page.waitForFunction((n) => {
    const a = document.querySelector(".files-stage audio");
    return !!a && !a.seeking && Math.abs(a.currentTime - n) < 0.1;
  }, n);
const add = async () => {
  await click("Captions");
  await click("Add captions");
  await field("Language code").fill("en");
  await field("Track name").fill("English");
  await field("Import WebVTT").setInputFiles({ name: "en.vtt", mimeType: "text/vtt", buffer: Buffer.from(text) });
  await page.waitForFunction(() => document.querySelector(".files-track-edit textarea")?.value.includes("Opening remarks"));
  await click("Save captions");
  await click("Edit captions");
  const content = page.getByRole("textbox", { name: "WebVTT text", exact: true });
  await content.fill((await content.inputValue()).replace("proposal", "schedule"));
  await click("Save captions");
  await page.getByRole("button", { name: /schedule/ }).waitFor();
};
try {
  const samples = await media(page, 24);
  const audio = await upload(name, samples["Sound check.wav"], { space: "workspace" });
  const url = origin + "/files?item=" + encodeURIComponent(audio.urn);
  const search = origin + "/files?q=" + word;
  await page.goto(url);
  await btn("Captions").waitFor();
  await add();
  await field("Find in transcript").fill(word);
  await page.getByRole("button", { name: /schedule/ }).click();
  await time(5);
  await field("Find in transcript").fill("");
  await field("Playback speed").selectOption("1.5");
  assert.equal(await page.locator(".files-stage audio").evaluate((a) => a.playbackRate), 1.5);
  await page.locator(".files-stage audio").press("l");
  await time(15);
  await page.locator(".files-stage audio").press("j");
  await time(5);
  await snap("audio-transcript");
  const [file] = await Promise.all([page.waitForEvent("download"), click("Export VTT")]);
  assert.match(await readFile(await file.path(), "utf8"), /schedule/);
  await click("Comment at 0:05");
  const input = page.locator(".disc > .disc-compose textarea");
  await input.fill("Use this clip in the edit");
  await input.press("Enter");
  await page.locator("[data-file-thread]").filter({ hasText: "Use this clip" }).waitFor();
  const thread = await page.locator("[data-file-thread]").first().getAttribute("data-file-thread");
  await click("Hide details");
  await click("Forward 10 seconds");
  await time(15);
  await page.locator(".files-moments button").first().click();
  await time(5);
  await snap("audio-comment");
  await click("Close preview");
  assert.equal(
    (await owner.get("?view=search&q=" + word)).items.some((d) => d.id === audio.id),
    true,
  );
  await page.goto(search);
  await click(name);
  await time(5);
  await field("Find in transcript").waitFor();
  assert.equal(await field("Captions").inputValue(), "en");
  await page.setViewportSize({ width: 390, height: 844 });
  await snap("audio-phone");
  await click("Delete track");
  await click("Remove track");
  await page.getByText(/no captions for this version/).waitFor();
  assert.equal(
    (await owner.get("?view=search&q=" + word)).items.some((d) => d.id === audio.id),
    false,
  );
  await click("Forward 10 seconds");
  await time(15);
  await click("Close preview");
  await page.goto(url);
  await time(15);
  await page.setViewportSize({ width: 1366, height: 910 });
  await upload(name, samples["Sound check.wav"], { replace: audio.id, space: "workspace", baseVersionId: audio.versionId });
  await page.goto(url + "&thread=" + thread + "&details=1");
  await time(5);
  await page
    .locator(".files-review-jump")
    .filter({ hasText: /older · 0:05/ })
    .waitFor();
  await click("Close preview");
  const video = await upload("Panel " + tag + ".webm", samples["Motion.webm"], { space: "workspace" });
  await page.goto(origin + "/files?item=" + encodeURIComponent(video.urn));
  await add();
  const v = page.locator(".files-stage video");
  assert.equal(await v.evaluate((a) => a.textTracks[0].cues.length), 3);
  assert.equal(await v.evaluate((a) => a.textTracks[0].mode), "showing");
  await field("Captions").selectOption("");
  await page.waitForFunction(() => document.querySelector(".files-stage video").textTracks[0].mode === "disabled");
  await field("Captions").selectOption("en");
  if (await v.evaluate((el) => Number.isFinite(el.duration) && el.duration > 0.01)) {
    await click("Scenes");
    await page.locator(".files-scenes canvas[data-ready=true]").first().waitFor();
  }
  await snap("video-transcript");
  await click("Close transcript");
  const plays = { op: "playInfo", id: video.id, version: video.versionId };
  const viewer = as("member");
  assert.equal(await viewer.post("/actions", plays), null);
  await click("Play counts");
  await page.getByText("Off for this version.").waitFor();
  await page.getByLabel("Keep play counts").selectOption("7");
  await click("Enable optional counts");
  await page.getByText(/No days have reached/).waitFor();
  await snap("play-settings");
  const phone = await browser.newPage({
    viewport: { width: 390, height: 840 },
    extraHTTPHeaders: { "x-fixture-person": "member" },
    reducedMotion: "reduce",
  });
  phone.on("pageerror", (e) => errors.push(e.message));
  phone.setDefaultTimeout(15000);
  const action = (name) => phone.getByRole("button", { name, exact: true });
  await phone.goto(origin + "/files?item=" + encodeURIComponent(video.urn));
  await action("Count my play?").click();
  assert.ok(await action("Include my play today").isDisabled());
  assert.equal(await phone.getByLabel("Keep play counts").count(), 0);
  await action("Done").click();
  await phone.locator(".files-stage video").evaluate(async (el) => {
    el.muted = true;
    await el.play();
  });
  await action("Count my play?").click();
  assert.equal((await viewer.post("/actions", plays)).included, false);
  await action("Include my play today").click();
  await action("Withdraw today’s play").waitFor();
  assert.equal((await viewer.post("/actions", plays)).included, true);
  assert.deepEqual((await owner.post("/actions", plays)).report, []);
  if (process.env.FILES_CAPTURE_DIR) await phone.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/play-choice.png" });
  await action("Withdraw today’s play").click();
  await action("Include my play today").waitFor();
  assert.equal((await viewer.post("/actions", plays)).included, false);
  await phone.close();
  await page.getByLabel("Keep play counts").selectOption("0");
  await click("Turn off and clear");
  await page.getByText("Off for this version.").waitFor();
  assert.equal(await viewer.post("/actions", plays), null);
  assert.deepEqual(errors, []);
  console.log(
    "Audio and video caption import, correction, VTT export, keyboard seek, private resume, linked comments, transcript search, deletion and opt-in play counts passed",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-1100), errors);
  await snap("media-error");
  throw e;
} finally {
  await browser.close();
}
