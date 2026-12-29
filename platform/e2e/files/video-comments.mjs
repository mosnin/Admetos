// A small fixed-length, seekable video lets the test distinguish a precise
// time jump and the correct revision from simply opening the preview.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

function clip(length) {
  const root = mkdtempSync(join(tmpdir(), "files-mention-"));
  try {
    const path = join(root, "draft.webm");
    execFileSync(process.env.FILES_FFMPEG || "ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x162D3D:s=640x360:r=12:d=" + length,
      "-f",
      "lavfi",
      "-i",
      "color=c=0x5BC8A7:s=76x100:r=12:d=" + length,
      "-filter_complex",
      "[0][1]overlay=40+t*36:130,drawbox=x=40:y=264:w=560:h=2:color=0xCCD8DB:t=fill",
      "-c:v",
      "libvpx",
      "-threads",
      "1",
      "-deadline",
      "realtime",
      "-g",
      "12",
      "-b:v",
      "200k",
      path,
    ]);
    return readFileSync(path);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const engine = process.env.FILES_ENGINE || "chromium";
const name = "Transit study " + randomUUID().slice(0, 8) + ".webm";
const owner = as("owner"),
  member = as("member");
const video = await upload(name, clip(14), { space: "private" });
const share = await owner.post("/items/" + video.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "commenter" });
const errors = [];
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = async (person, width) => {
  const p = await browser.newPage({
    reducedMotion: "reduce",
    viewport: { width, height: 848 },
    extraHTTPHeaders: { "x-fixture-person": person },
  });
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(18000);
  return p;
};
const a = await page("owner", 1332),
  b = await page("member", 382);
const btn = (p, name) => p.getByRole("button", { name, exact: true });
const videoEl = (p) => p.locator(".files-stage video");
const wait = async (p, target) =>
  p.waitForFunction((t) => {
    const el = document.querySelector(".files-stage video");
    return el && el.readyState >= 1 && el.paused && !el.seeking && Math.abs(el.currentTime - t) < 0.15 && el.duration > 13;
  }, target);
const snap = async (p, suffix) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/marker-" + engine + "-" + suffix + ".png", animations: "disabled" });
};
try {
  if (engine === "chromium") await a.context().grantPermissions(["clipboard-write", "clipboard-read"], { origin });
  else await a.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await a.goto(origin + "/files?item=" + encodeURIComponent(video.urn));
  await wait(a, 0);
  await videoEl(a).evaluate((v) => {
    v.currentTime = 7.25;
  });
  await wait(a, 7.25);
  await btn(a, "Copy link to this time").click();
  let timeLink;
  if (engine === "chromium") {
    await a.getByText("Copied · 0:07", { exact: true }).waitFor();
    timeLink = new URL(await a.evaluate(() => navigator.clipboard.readText()));
  } else {
    timeLink = new URL(await a.getByRole("textbox", { name: "Link to this time" }).inputValue());
    await btn(a, "Done").click();
  }
  assert.equal(timeLink.origin, origin);
  assert.equal(timeLink.pathname, "/files");
  assert.deepEqual(Object.fromEntries(timeLink.searchParams), {
    workspace: "org_studio",
    item: video.urn,
    version: video.versionId,
    time: "7250",
  });
  await btn(a, "Comment at 0:07").click();
  const input = a.locator(".disc > .disc-compose textarea");
  await input.fill("@Lena");
  await a.getByRole("listbox", { name: "Mention" }).getByRole("option", { name: /Lena/ }).click();
  const who = await input.inputValue();
  assert.match(who, /^@Lena/);
  await input.fill(who + "Check the position at this frame.");
  await input.press("Enter");
  const thread = a.locator("[data-file-thread]").filter({ hasText: "Check the position" });
  await thread.waitFor();
  const id = await thread.getAttribute("data-file-thread");
  await btn(a, "Hide details").click();
  await btn(a, "Back 10 seconds").click();
  await wait(a, 0);
  const moment = a.locator(".files-moments button").filter({ hasText: "Check the position" });
  await moment.waitFor();
  assert.doesNotMatch(await moment.innerText(), /usr_|@\[|\]\(/);
  await a.getByRole("button", { name: /Open comment at 0:07/ }).click();
  await wait(a, 7.25);
  await snap(a, "comment");
  await btn(a, "Close preview").click();
  const newer = await upload(name, clip(3), { space: "private", replace: video.id, baseVersionId: video.versionId });
  assert.notEqual(video.versionId, newer.versionId);
  const direct = await page("member", 360);
  await direct.goto(timeLink.href);
  await wait(direct, 7.25);
  await direct.getByText("Viewing version 1").waitFor();
  assert.equal(await direct.locator(".files-transcript").count(), 0);
  await snap(direct, "link");
  await b.goto(origin + "/files?view=inbox");
  await b.getByRole("button", { name: /^Comments( |$)/ }).click();
  const card = b.locator(".files-comment-alerts ul>li").filter({ hasText: name }).first();
  await card.locator(".files-activity-head").click();
  await card.getByText("0:07", { exact: true }).waitFor();
  const open = card.getByRole("link", { name: /Open in Files/ });
  const href = new URL(await open.getAttribute("href"), origin);
  assert.equal(href.searchParams.get("version"), video.versionId);
  assert.equal(href.searchParams.get("thread"), id);
  await snap(b, "inbox");
  await open.click();
  await wait(b, 7.25);
  await b.getByText("Viewing version 1").waitFor();
  const selected = b.locator(".files-moments button[aria-pressed=true]").filter({ hasText: "Check the position" });
  await selected.waitFor();
  await snap(b, "reopened");
  await selected.click();
  await b
    .locator(".files-review-jump")
    .filter({ hasText: /older · 0:07/ })
    .waitFor({ state: "attached" });
  await snap(b, "discussion");
  await owner.post("/shares/" + share.share.id + "/revoke");
  await member.request("/files/" + video.id, undefined, 404);
  await b.goto(href.href);
  await b.getByRole("heading", { name: "Item unavailable" }).waitFor();
  assert.equal(await videoEl(b).count(), 0);
  assert.equal(await b.getByText(/Check the position/).count(), 0);
  await direct.goto(timeLink.href);
  await direct.getByRole("heading", { name: "Item unavailable" }).waitFor();
  assert.equal(await videoEl(direct).count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "A timeline marker, a direct link and a phone mention restored the original 14-second video at 7.25s after replacement by a 3-second clip. Revocation blocked both links.",
  );
} catch (e) {
  console.error((await a.locator("body").innerText()).slice(-640), (await b.locator("body").innerText()).slice(-660), errors);
  await snap(a, "failed");
  await snap(b, "failed-phone");
  throw e;
} finally {
  await browser.close();
}
