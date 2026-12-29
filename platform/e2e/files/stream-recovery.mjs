// Exercise real browser loads and the matching loopback R2 range endpoint.
// Delay/interrupt only the media request. Do not replace any response bytes.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { silence } from "./fixtures.mjs";
import { as, origin, upload } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const tag = randomUUID().slice(0, 6);
const bytes = silence(45);
const owner = as("owner");
const audio = await upload("Field recording " + tag + ".wav", bytes, { space: "private" });
const ref = { id: audio.id, version: audio.versionId };
await owner.post("/actions", {
  op: "updateTrack",
  ...ref,
  revision: 0,
  language: "en",
  track: {
    label: "English",
    cues: [{ start: 12000, end: 18000, text: "Gulls over the bay" }],
  },
});
await owner.post("/actions", { op: "position", ...ref, position: { kind: "time", value: 13420 } });
const grant = await owner.post("/items/" + audio.id + "/shares", { role: "viewer", to: { kind: "person", id: "usr_lena" } });
const open = origin + "/files?item=" + encodeURIComponent(audio.urn);
const path = "/api/drive/files/" + audio.id + "/content";
const target = (url) => url.pathname === path;
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const create = async (member = false) => {
  const p = await browser.newPage({
    viewport: { width: member ? 1280 : 360, height: 836 },
    reducedMotion: "reduce",
    ...(member ? { extraHTTPHeaders: { "x-fixture-person": "member" } } : {}),
  });
  p.setDefaultTimeout(24000);
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
const p = await create();
const retry = (page = p) => page.locator(".files-stream").getByRole("button", { name: "Retry stream" });
const snap = async (n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "stream-" + engine + "-" + n + ".png") });
};
let mode = engine === "chromium" ? "wait" : "fail";
const requests = [];
let resume;
const gate = new Promise((resolve) => {
  resume = resolve;
});
const player = p.locator(".files-stage audio");
try {
  await p.route(target, async (r) => {
    requests.push(new URL(r.request().url()));
    if (mode === "wait") await gate;
    if (mode !== "allow") return r.abort("connectionreset");
    return r.continue();
  });
  await p.goto(open, { waitUntil: "domcontentloaded" });
  if (mode === "wait") {
    await p.getByText(/Waiting for more data/).waitFor();
    await snap("slow");
    mode = "fail";
    resume();
  }
  await p.getByText(/stream couldn’t open|Playback was interrupted/).waitFor();
  await retry().waitFor();
  await p.getByLabel("Playback speed").selectOption("1.5");
  await p.getByLabel("Captions", { exact: true }).selectOption("en");
  const element = await player.elementHandle();
  await player.evaluate((el) => {
    el.muted = true;
    el.volume = 0.6;
  });
  await p.context().setOffline(true);
  await p
    .locator(".files-stream")
    .getByText(/offline/)
    .waitFor();
  assert.ok(await retry().isDisabled());
  await snap("offline");
  await p.context().setOffline(false);
  await p.waitForFunction(() => !!document.querySelector(".files-stream button:enabled"));
  const n = requests.length;
  mode = "allow";
  const [r] = await Promise.all([p.waitForResponse((r) => target(new URL(r.url())) && [200, 206].includes(r.status())), retry().click()]);
  assert(requests.length > n);
  assert(requests.every((u) => u.searchParams.get("v") === audio.versionId));
  assert.equal(r.headers()["accept-ranges"], "bytes");
  await p.waitForFunction(() => Math.abs(document.querySelector(".files-stage audio")?.currentTime - 13.42) < 0.12);
  assert.ok(await player.evaluate((el, original) => el === original, element));
  assert.deepEqual(await player.evaluate((el) => [el.playbackRate, el.muted, Math.round(el.volume * 10), el.paused]), [1.5, true, 6, true]);
  await p.locator(".files-audio-caption").getByText("Gulls over the bay").waitFor();
  await player.evaluate((el) => el.play());
  await p.waitForFunction(() => document.querySelector(".files-stage audio").currentTime > 14);
  await player.evaluate((el) => el.pause());
  assert.equal(await p.locator(".files-stream").count(), 0);
  await snap("resumed");

  // Deny a retry by revoking the reader between the network failure and the new GET.
  const reader = await create(true);
  let blocked = true;
  const statuses = [];
  await reader.route(target, async (r) => {
    if (blocked) return r.abort("connectionreset");
    // A media error can appear as status 0 in WebKit. Observe the actual
    // Worker response and pass it through unmodified.
    const response = await r.fetch({ maxRedirects: 0 });
    statuses.push(response.status());
    return r.fulfill({ response });
  });
  await reader.goto(open, { waitUntil: "domcontentloaded" });
  await retry(reader).waitFor();
  await owner.post("/shares/" + grant.share.id + "/revoke");
  blocked = false;
  await Promise.all([reader.waitForResponse((r) => target(new URL(r.url()))), retry(reader).click()]);
  await retry(reader).waitFor();
  assert.ok(statuses.length && statuses.every((status) => status === 404), JSON.stringify(statuses));
  assert.equal(await reader.locator(".files-stage audio").evaluate((el) => el.readyState), 0);
  await as("member").request("/files/" + audio.id + "/content?v=" + audio.versionId, undefined, 404, { range: "bytes=16-23" });
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Checked interrupted media, offline retry, same element, saved position, captions, speed, mute and fresh denial after revocation",
  );
} catch (e) {
  console.error(
    (await p.locator("body").innerText()).slice(-530),
    requests.map((r) => r.search),
    errors,
  );
  await snap("failed");
  throw e;
} finally {
  resume();
  await browser.close();
}
