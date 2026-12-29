import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { silence } from "./fixtures.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const tag = randomUUID().slice(0, 7);
const audio = await upload("Summer recording " + tag + ".wav", silence(15), { space: "private" });
const old = "The beach opens on Monday.";
const current = "The gate opens on Thursday.";
const base = { id: audio.id, version: audio.versionId };
const operation = (args) => as("owner").post("/actions", { ...base, ...args });
const first = await operation({
  op: "updateTrack",
  language: "en",
  revision: 0,
  track: { label: "English", cues: [{ start: 2100, end: 6000, text: old }] },
});
assert.match(first.stamp, /^[0-9a-f]{32}$/);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const context = await browser.newContext({ viewport: { width: 1166, height: 890 }, reducedMotion: "reduce" });
context.setDefaultTimeout(16500);
context.on("weberror", (e) => errors.push(e.error().message));
const btn = (page, name) => page.getByRole("button", { name, exact: true });
const action = (page, name) => btn(page, name).click();
const read = await context.newPage();
const edit = await context.newPage();
const other = await context.newPage();
const stampUrl = async () => {
  await read.goto(origin + "/files?q=" + tag);
  await action(read, "Actions for " + audio.name);
  await read.getByRole("menuitem", { name: "Ask about this file" }).click();
  await read.getByLabel("Question for Files").fill("Monday");
  await action(read.getByRole("dialog"), "Ask Files");
  const quote = read.locator(".files-evidence blockquote").filter({ hasText: old });
  await quote.waitFor();
  return new URL(await quote.locator("a").getAttribute("href"), origin);
};
const open = async (p) => {
  await p.goto(origin + "/files?item=" + encodeURIComponent(audio.urn));
  await action(p, "Transcript");
  await p.locator(".files-transcript").getByText(old).waitFor();
};
const snap = async (page, name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/track-" + engine + "-" + name + ".png" });
};
const vtt = (text) => "WEBVTT\n\n00:02.100 --> 00:06.000\n" + text;
try {
  const link = await stampUrl();
  assert.equal(link.searchParams.get("trackStamp"), first.stamp);
  assert.equal(link.searchParams.get("track"), "1");
  assert.equal(link.searchParams.get("version"), audio.versionId);
  const downloads = [];
  read.on("download", (d) => downloads.push(d));
  await open(read);
  await open(edit);
  await action(edit, "Edit captions");
  const field = edit.getByLabel("WebVTT text");
  await field.fill(vtt("Draft generated in my other tab."));
  await open(other);
  await action(other, "Delete track");
  await action(other, "Remove track");
  await other.getByText(/There are no captions/).waitFor();
  await action(other, "Add captions");
  await other.getByLabel("Language code").fill("en");
  await other.getByLabel("Track name").fill("English");
  await other.getByLabel("WebVTT text").fill(vtt(current));
  await action(other, "Save captions");
  await btn(other, "Edit captions").waitFor();
  await other.locator(".files-transcript").getByText(current).waitFor();
  const [replacement] = await operation({ op: "captions" });
  assert.equal(replacement.revision, 1);
  assert.notEqual(replacement.stamp, first.stamp);
  await action(read, "Export VTT");
  await read.getByText("These captions have changed.", { exact: false }).waitFor();
  assert.equal(downloads.length, 0);
  await action(read.getByRole("dialog", { name: "Export unavailable" }), "Done");
  const [fresh] = await Promise.all([other.waitForEvent("download"), action(other, "Export VTT")]);
  assert((await readFile(await fresh.path(), "utf8")).includes(current));
  await action(edit, "Save captions");
  await edit.getByText(/The file or track changed/).waitFor();
  assert.equal(await field.inputValue(), vtt("Draft generated in my other tab."));
  assert.deepEqual(await operation({ op: "captions" }), [replacement]);
  await snap(edit, "older");
  await read.goto(link.href);
  await read.getByText(/The cited captions were changed or removed/).waitFor();
  await read.waitForFunction(() => Math.abs(document.querySelector(".files-stage audio")?.currentTime - 2.1) < 0.2);
  assert.equal(await read.getByText(old).count(), 0);
  await snap(read, "citation");
  await as("owner").post("/items/" + audio.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  const member = await context.newPage();
  await member.setExtraHTTPHeaders({ "x-fixture-person": "member" });
  member.on("download", (d) => downloads.push(d));
  const openMember = async () => {
    await member.goto(origin + "/files?item=" + encodeURIComponent(audio.urn));
    await action(member, "Transcript");
    await member.locator(".files-transcript").getByText(current).waitFor();
  };
  await openMember();
  await btn(member, "Export VTT").waitFor();
  await as("owner").post("/actions", { op: "delivery", id: audio.id, set: { actions: ["copy"], scope: "readers", revision: 0 } });
  await action(member, "Export VTT");
  await member.getByRole("dialog", { name: "Export unavailable" }).waitFor();
  assert.equal(downloads.length, 0);
  await openMember();
  assert.equal(await btn(member, "Export VTT").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Two editors, recreated caption track, preserved draft, refreshed export, stale and restricted exports blocked, revision-one citation warning and original playback position passed.",
  );
} catch (e) {
  for (const [name, page] of Object.entries({ read, edit, other }))
    console.error(name, (await page.locator("body").innerText()).slice(-285));
  throw e;
} finally {
  await browser.close();
}
