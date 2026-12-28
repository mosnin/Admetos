/** Optional network-isolated speech container test. Supply generated speech,
 * never a private recording, in the fixture directory. */
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const sample = await readFile(process.env.FILES_OFFICE_DIR + "/Speech.wav");
const owner = as("owner"),
  member = as("member");
const file = await upload("Recorder " + randomUUID().slice(0, 6) + ".wav", sample, { space: "private" });
const ref = { id: file.id, version: file.versionId };
const tracks = () => owner.post("/actions", { op: "captions", ...ref });
await owner.post("/items/" + file.id + "/shares", { role: "viewer", to: { kind: "person", id: "usr_lena" } });
assert.deepEqual(await member.post("/actions", { op: "speechInfo", ...ref }), { languages: [] });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1330, height: 940 }, reducedMotion: "reduce" });
const errors = [],
  requests = [];
page.setDefaultTimeout(15000);
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (r.url().endsWith("/actions") && r.postDataJSON()?.op === "transcribe") requests.push(r.postDataJSON());
});
const button = (name) => page.getByRole("button", { name, exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/speech-" + name + ".png", animations: "disabled" });
};
try {
  await page.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
  await button("Captions").click();
  await button("Generate captions").click();
  const go = button("Generate draft");
  assert.ok(await go.isDisabled());
  assert.deepEqual(requests, []);
  await page.getByLabel("Spoken language").selectOption("en");
  await page.getByLabel("I have permission to transcribe this recording.").check();
  await snap("consent");
  await go.click();
  const editor = page.getByLabel("WebVTT text");
  await editor.waitFor({ timeout: 115000 });
  const words = await editor.inputValue();
  assert.match(words, /WEBVTT/);
  assert.match(words, /meeting/i);
  assert.deepEqual(requests, [
    { op: "transcribe", ...ref, actor: { person: "usr_robin", workspace: "org_studio" }, language: "en", consent: true },
  ]);
  assert.deepEqual(await tracks(), []);
  await snap("draft");
  await editor.fill(words.replace(/meeting/i, "planning meeting"));
  await button("Save captions").click();
  await page.getByRole("button", { name: /planning meeting/ }).waitFor();
  assert.match((await member.post("/actions", { op: "captions", ...ref }))[0].cues.map((c) => c.text).join(" "), /planning meeting/);
  await page.setViewportSize({ width: 390, height: 844 });
  await snap("mobile");
  await button("Delete track").click();
  await button("Remove track").click();
  await button("Add captions").waitFor();
  assert.deepEqual(await tracks(), []);
  await button("Generate captions").click();
  await page.getByLabel("I have permission to transcribe this recording.").check();
  const returned = page.waitForResponse((r) => r.url().endsWith("/actions") && r.request().postDataJSON()?.op === "transcribe", {
    timeout: 115000,
  });
  await go.click();
  await button("Discard").click();
  await returned;
  await button("Add captions").waitFor();
  assert.equal(await editor.count(), 0);
  assert.deepEqual(await tracks(), []);
  assert.deepEqual(errors, []);
  console.log("Speech approval, review, correction, viewer permissions, deletion and discard passed");
} catch (e) {
  console.error(errors, (await page.locator("body").innerText()).slice(-750));
  await snap("failed");
  throw e;
} finally {
  await browser.close();
}
