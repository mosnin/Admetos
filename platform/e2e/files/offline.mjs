import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { as, origin, upload } from "./local-client.mjs";
import { documents, media } from "./fixtures.mjs";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1344, height: 880 }, reducedMotion: "reduce" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(11000);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const owner = as("owner"),
  member = as("member");
const tag = randomUUID().slice(0, 7),
  name = "Notes " + tag + ".txt";
const capture = async (key) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + key + ".png" });
};
const menu = async (name) => {
  await click("Actions for " + name);
  await page.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
  await click("Save in this tab");
  await page.getByText("Available offline in this tab.", { exact: true }).waitFor();
  await click("Done");
};
const offline = async () => {
  await ctx.setOffline(true);
  await btn("Open offline files").waitFor();
  await click("Open offline files");
};
const select = (name) => page.locator(".files-offline-name").filter({ hasText: name }).click();
const queue = async (next) => {
  await select(name);
  await click("Edit offline");
  await page.getByLabel("Offline text").fill(next);
  await click("Queue changes");
  await page.getByText("Changes kept in this tab.", { exact: false }).waitFor();
};
const back = async () => {
  await ctx.setOffline(false);
  await btn("Review").waitFor();
};
try {
  const dir = await owner.post("/folders", { name: "Offline " + tag, space: "private" });
  const file = await upload(name, Buffer.from("Start\r\nHere"), { folder: dir.id });
  const samples = { ...(await documents()), ...(await media(page, 1400)) };
  const readers = ["Project.pdf", "Sunset.png", "Motion.webm", "Data.tsv", "Archive.zip"];
  for (const sample of readers) await upload(sample, samples[sample], { folder: dir.id });
  const url = origin + "/files?folder=" + dir.id;
  await page.goto(url);
  await menu(name);
  for (const sample of readers) await menu(sample);
  await offline();
  await capture("offline");
  await select("Project.pdf");
  await page.waitForFunction(() => document.querySelector("canvas[aria-label='Page 1']")?.width > 200);
  await capture("offline-pdf");
  await click("Close offline preview");
  await select("Sunset.png");
  await page.waitForFunction(() => document.querySelector(".files-offline-stage img")?.naturalWidth > 5);
  await click("Close offline preview");
  await select("Motion.webm");
  await page.waitForFunction(() => document.querySelector(".files-offline-stage video")?.readyState >= 1);
  await click("Close offline preview");
  await select("Data.tsv");
  await page.locator(".files-sheet").first().waitFor();
  await click("Close offline preview");
  await select("Archive.zip");
  await page.locator(".files-stage").getByText("Notes.md", { exact: true }).first().waitFor();
  await click("Close offline preview");
  await queue("First edit\nHere");
  await back();
  await select(name);
  await click("Save version");
  await click("Save to Files");
  await page.getByText(/Version saved\. Choose/).waitFor();
  await click("Done");
  const v2 = (await owner.get("/files/" + file.id)).item;
  assert.notEqual(v2.versionId, file.versionId);
  assert.equal(await (await owner.request("/files/" + file.id + "/content")).text(), "First edit\r\nHere");
  await menu(name);
  await offline();
  await queue("Local edit");
  const v3 = await upload(name, Buffer.from("Remote edit"), { replace: file.id, baseVersionId: v2.versionId });
  await back();
  await select(name);
  await page.getByText(/A newer version is online/).waitFor();
  assert.equal(await btn("Save version").count(), 0);
  await capture("offline-conflict");
  await click("Save private copy");
  await click("Save to Files");
  await page.getByText(/Private copy saved/).waitFor();
  assert.equal((await owner.get("/files/" + file.id)).item.versionId, v3.versionId);
  const copy = (await owner.get("?view=search&q=" + tag)).items.find((i) => i.name === "Offline copy - " + name);
  assert.ok(copy);
  assert.equal(await (await owner.request("/files/" + copy.id + "/content")).text(), "Local edit");
  await member.request("/files/" + copy.id, undefined, 404);
  await click("Done");
  await page.reload();
  await click("Offline files");
  await page.getByText("No offline copies").waitFor();
  await click("Done");

  const grant = await owner.post("/items/" + dir.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await ctx.setExtraHTTPHeaders({ "x-fixture-person": "member" });
  await page.goto(url);
  await menu(name);
  await offline();
  await select(name);
  assert.equal(await btn("Edit offline").count(), 0);
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await ctx.setOffline(false);
  await page.getByText("No offline copies").waitFor();
  await page.getByText(/access changed/).waitFor();
  assert.equal(await page.locator(".files-offline-stage .files-text").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Offline PDF, image, video, table, ZIP, encrypted edits, CRLF, conflict copy, reload cleanup, read-only and revoked access passed",
  );
} catch (e) {
  await capture("offline-error");
  console.error((await page.locator("body").innerText()).slice(-800), errors);
  throw e;
} finally {
  await browser.close();
}
