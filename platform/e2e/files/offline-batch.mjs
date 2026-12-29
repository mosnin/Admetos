// Prepare a mixed selection and a nested, shared folder. Grant changes
// must apply to downloads and to copies that were already encrypted.
import { chromium, firefox, webkit } from "playwright-core";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { as, origin, upload } from "./local-client.mjs";
const engine = process.env.FILES_ENGINE ?? "chromium";
const runner = { chromium, firefox, webkit }[engine];
const owner = as("owner"),
  tag = randomUUID().slice(0, 7);
const root = await owner.post("/folders", { space: "private", name: "Studio trip " + tag });
const folder = await owner.post("/folders", { parent: root.id, name: "Day sheets" });
const add = (name, folder, content) => upload(name, Buffer.from(content), { folder, mediaType: "text/plain" });
const notes = await add("Packing list.txt", root.id, "Bring the light meter.");
const trip = await add("Schedule.txt", folder.id, "Meet at seven.");
const crew = await add("Roster.txt", folder.id, "Confirm by Wednesday.");
const privateFile = await add("Restricted.txt", folder.id, "Keep this in the browser.");
const temp = await add("Forecast.txt", root.id, "Clear evening.");
const grant = await owner.post("/items/" + root.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
const deny = (id) => owner.post("/actions", { op: "delivery", id, set: { scope: "readers", actions: ["offline"], revision: 0 } });
await deny(privateFile.id);
const browser = await runner.launch(engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {});
const page = await browser.newPage({
  viewport: { width: 1272, height: 843 },
  extraHTTPHeaders: { "x-fixture-person": "member" },
  reducedMotion: "reduce",
});
const ctx = page.context(),
  errors = [],
  reads = [];
page.on("pageerror", (e) => errors.push(e.message.replace(/\?\S+/g, "?<query>")));
page.on("request", (r) => {
  const u = new URL(r.url());
  if (u.pathname.endsWith("/content") && u.searchParams.get("offline") === "1") reads.push(u.pathname.split("/").at(-2));
});
page.setDefaultTimeout(24000);
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/batch-" + engine + "-" + name + ".png", animations: "disabled" });
};
const dialog = (name) => page.getByRole("dialog", { name, exact: true });
const btn = (name, where = page) => where.getByRole("button", { name, exact: true });
const click = (name, where) => btn(name, where).click();
const menu = async (name) => {
  await click(name);
  await page.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
};
const review = dialog("Prepare offline files"),
  results = dialog("Offline results");
const choose = (item) => review.getByRole("checkbox", { name: "Prepare " + item.name, exact: true });
const fits = async (panel) =>
  assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= innerHeight + 1));
const open = async (item) => page.locator(".files-offline-name").filter({ hasText: item.name }).click();
const check = async (item) => page.getByLabel("Select " + item.name, { exact: true }).check();
const address = origin + "/files?folder=" + root.id;
try {
  await page.goto(address);
  await btn(notes.name).waitFor();
  await check(notes);
  await check(folder);
  await menu("Organize");
  await choose(trip).waitFor();
  assert.equal(await choose(notes).isChecked(), true);
  assert.equal(await choose(crew).isChecked(), true);
  assert.equal(await choose(privateFile).isDisabled(), true);
  await review.getByText(/Offline access restricted/).waitFor();
  assert.deepEqual(reads, []);
  await fits(review);
  await snap("review");
  await click("Cancel", review);
  assert.deepEqual(reads, []);
  await click("Clear selection");
  await menu("Folder actions");
  await choose(temp).waitFor();
  await choose(temp).uncheck();
  await owner.post("/actions", { op: "delivery", id: crew.id, set: { scope: "readers", actions: ["copy"], revision: 0 } });
  await click("Save in this tab", review);
  await results.getByText(/2 of 3 ready/).waitFor();
  await results.getByText(/Check access to this file/).waitFor();
  assert.deepEqual(reads.sort(), [trip.id, notes.id].sort());
  const outcome = results.getByRole("list", { name: "Offline results" });
  await outcome.focus();
  assert(await outcome.evaluate((el) => el === document.activeElement && el.tabIndex === 0));
  await snap("partial");
  await click("Review again", results);
  await choose(temp).waitFor();
  assert(await choose(crew).isDisabled());
  assert(await choose(trip).isDisabled());
  assert(await choose(temp).isChecked());
  assert.equal(await review.getByText(/Already saved/).count(), 2);
  await page.setViewportSize({ width: 342, height: 704 });
  await fits(review);
  await snap("phone");
  let release, received;
  const held = new Promise((r) => (release = r)),
    arrived = new Promise((r) => (received = r));
  const target = "**/api/drive/files/" + temp.id + "/content**";
  await page.route(
    target,
    async (r) => {
      received();
      await held;
      await r.continue().catch(() => {});
    },
    { times: 1 },
  );
  try {
    await click("Save in this tab", review);
    await btn("Stop").waitFor();
    await Promise.race([arrived, new Promise((_, reject) => setTimeout(() => reject(new Error("File did not start")), 16000).unref())]);
    await click("Stop");
  } finally {
    release();
  }
  await results.getByText(/Stopped · 0 of 1 ready/).waitFor();
  await fits(results);
  await click("Review again", results);
  await choose(temp).waitFor();
  await click("Save in this tab", review);
  await results.getByText(/1 of 1 ready/).waitFor();
  await click("Open offline files", results);
  const list = dialog("Offline files");
  await list.waitFor();
  assert.equal(await list.locator(".files-offline-name").count(), 3);
  await page.setViewportSize({ width: 1272, height: 843 });
  await click("Done", list);
  await ctx.setOffline(true);
  await click("Open offline files");
  await open(trip);
  await page.getByText("Meet at seven.", { exact: true }).waitFor();
  assert.equal(await btn("Edit offline").count(), 0);
  await click("Close offline preview");
  await snap("ready");
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await ctx.setOffline(false);
  await list.getByText(/access changed/).waitFor();
  await list.getByText("No offline copies").waitFor();
  assert.equal(await list.locator(".files-offline-name").count(), 0);
  await click("Done", list);
  // A folder larger than this tab's offline allowance needs an explicit
  // selection. Filtered actions should not silently clear earlier choices.
  const library = await owner.post("/folders", { space: "private", name: "Production " + tag });
  for (let i = 1; i < 44; i++) {
    await add("Cue " + String(i).padStart(2, "0") + ".txt", library.id, "Line " + i);
  }
  const access = await owner.post("/items/" + library.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await page.goto(origin + "/files?folder=" + library.id);
  await btn("Cue 01.txt").waitFor();
  await menu("Folder actions");
  const showMore = btn("Show more (3)", review);
  await showMore.waitFor();
  await review.getByText(/0 selected/).waitFor();
  assert(await btn("Save in this tab", review).isDisabled());
  await showMore.click();
  const last = choose({ name: "Cue 43.txt" });
  await last.check();
  const search = review.getByLabel("Find files for offline use");
  await search.fill("cue 0");
  await review.getByRole("button", { name: /^Select .*fits?/ }).click();
  await review.getByText(/10 selected.*1 outside search/).waitFor();
  await page.setViewportSize({ width: 320, height: 660 });
  await fits(review);
  await snap("filter");
  await click("Clear matches", review);
  await review.getByText(/1 selected.*1 outside search/).waitFor();
  await search.fill("");
  await click("Select what fits", review);
  await review.getByText(/24 selected/).waitFor();
  await showMore.click();
  await last.check();
  await review.getByText(/This selection won’t fit/).waitFor();
  assert(await btn("Save in this tab", review).isDisabled());
  await fits(review);
  await snap("excess");
  await click("Clear", review);
  await review.getByText(/0 selected/).waitFor();
  await click("Cancel", review);
  assert.equal(reads.some((id) => ![temp.id, notes.id, trip.id].includes(id)), false);
  await owner.post("/shares/" + access.share.id + "/revoke");
  await owner.post("/items/" + library.id + "/trash");
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Offline selection and nested folder review, restriction changes, partial readiness, cancellation, retry, mobile, disconnected read, revoke and 43-file filtering passed",
  );
} catch (e) {
  console.log(
    (
      await page
        .locator(".files-offline-host")
        .last()
        .textContent({ timeout: 1000 })
        .catch(() => "No offline modal")
    )?.slice(-680),
    errors.slice(-3),
  );
  await snap("failed");
  throw e;
} finally {
  await browser.close();
}
