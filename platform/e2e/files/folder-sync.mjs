// The browser provides real FileSystemFileHandles, streams and staged writes
// in its temporary origin-private file system. Only the user-facing picker
// is replaced. No test gets access to the host computer's files.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const owner = as("owner"),
  id = randomUUID().slice(0, 7);
const space = "workspace";
const root = (await owner.post("/folders", { name: "Reference " + id, space, parent: null })).id;
const notes = (await owner.post("/folders", { name: "Notes", space, parent: root })).id;
let report = await upload("Report.txt", Buffer.from("Cloud original"), { folder: notes, space });
await upload("Different.txt", Buffer.from("Cloud side"), { folder: root, space });
await upload("Match.txt", Buffer.from("Matching file"), { folder: root, space });
const bytes = Buffer.alloc(8 * 1024 ** 2 + 129, 65);
await upload("Multipart.bin", bytes, { folder: root, space });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1390, height: 990 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(18000);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = async (name) => {
  console.log(name);
  await btn(name).click();
};
const sync = page.locator(".files-sync");
const option = (path) => page.getByLabel("Action for " + path, { exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
await page.addInitScript(() => {
  window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Local documents", { create: true });
  window.fixture = async (path, contents) => {
    let dir = await window.showDirectoryPicker();
    const parts = path.split("/"),
      name = parts.pop();
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
    const file = await dir.getFileHandle(name, { create: true });
    const out = await file.createWritable();
    await out.write(contents);
    await out.close();
  };
  window.localContents = async (path) => {
    let dir = await window.showDirectoryPicker();
    const parts = path.split("/"),
      name = parts.pop();
    for (const p of parts) dir = await dir.getDirectoryHandle(p);
    const file = await (await dir.getFileHandle(name)).getFile();
    return file.size >= 8192 ? file.size : await file.text();
  };
});
const local = (path) => page.evaluate((p) => window.localContents(p), path);
const put = (path, v) => page.evaluate(([p, contents]) => window.fixture(p, contents), [path, v]);
const cloud = async (folder, name) => {
  const d = (await owner.get("?folder=" + folder)).items.find((d) => d.name === name);
  assert.ok(d, name + " in Files");
  return d;
};
const body = async (f) => (await owner.request("/files/" + f.id + "/content?v=" + f.versionId + "&download=1")).text();
async function confirm() {
  await click("Review changes");
  const save = btn("Sync selected");
  await save.waitFor();
  assert.equal(await save.isDisabled(), true);
  await sync.getByLabel("I reviewed the changes", { exact: false }).check();
  await click("Sync selected");
}
const done = () => sync.getByText("Selected changes synced.", { exact: true }).waitFor({ timeout: 50000 });
try {
  await page.goto(origin + "/files?folder=" + root);
  await put("Work/Local.txt", "Uploaded from device");
  await put("Different.txt", "Device side");
  await put("Match.txt", "Matching file");
  await put("Music.wav", "Excluded");
  await put(".env", "Secrets stay out");
  await click("Folder actions");
  await page.getByRole("menuitem",{name:"Sync folder",exact:true}).click();
  await page.getByLabel("Exclude names or file types").fill("*.wav");
  await click("Choose device folder");
  await sync.getByText("Local documents").waitFor();
  await snap("sync-pair");
  await click("Compare folders");
  await option("Different.txt").waitFor();
  assert.equal(await option("Different.txt").inputValue(), "");
  assert.equal(await option("Music.wav").count(), 0);
  assert.equal(await option(".env").count(), 0);
  await click("Select suggested changes");
  assert.equal(await option("Different.txt").inputValue(), "");
  await option("Different.txt").selectOption("both");
  await snap("sync-plan");
  await confirm();
  await done();
  assert.equal(await local("Different.txt"), "Cloud side");
  assert.equal(await local("Notes/Report.txt"), "Cloud original");
  assert.equal(await local("Multipart.bin"), bytes.length);
  const top = (await owner.get("?folder=" + root)).items;
  const alt = top.find((d) => d.name.includes("(device "));
  assert.ok(alt);
  assert.equal(await body(alt), "Device side");
  assert.equal(await local(alt.name), "Device side");
  assert.equal(
    top.some((x) => x.name === "Music.wav" || x.name === ".env"),
    false,
  );
  const sub = await cloud(root, "Work");
  let localCloud = await cloud(sub.id, "Local.txt");
  assert.equal(await body(localCloud), "Uploaded from device");
  await put("Work/Local.txt", "New device revision");
  report = await upload("Report.txt", Buffer.from("New cloud revision"), {
    space,
    folder: notes,
    replace: report.id,
    baseVersionId: report.versionId,
  });
  await click("Compare again");
  await option("Notes/Report.txt").waitFor();
  await click("Select suggested changes");
  assert.equal(await option("Notes/Report.txt").inputValue(), "pull");
  assert.equal(await option("Work/Local.txt").inputValue(), "push");
  await confirm();
  await done();
  assert.equal(await local("Notes/Report.txt"), "New cloud revision");
  const backup = await page.evaluate(async () => {
    const dir = await (await window.showDirectoryPicker()).getDirectoryHandle("Admetos recovery");
    const first = (await dir.keys().next()).value;
    return window.localContents("Admetos recovery/" + first + "/Notes/Report.txt");
  });
  assert.equal(backup, "Cloud original");
  localCloud = await cloud(sub.id, "Local.txt");
  assert.equal(await body(localCloud), "New device revision");
  assert.equal((await owner.get("/files/" + localCloud.id)).versions.length, 2);
  await put("Notes/Report.txt", "Parallel device version");
  report = await upload("Report.txt", Buffer.from("Concurrent remote change"), {
    space,
    folder: notes,
    replace: report.id,
    baseVersionId: report.versionId,
  });
  await click("Compare again");
  await sync.getByText("Both copies changed").waitFor();
  assert.equal(await option("Notes/Report.txt").inputValue(), "");
  await option("Notes/Report.txt").selectOption("push");
  await put("Notes/Report.txt", "Saved locally after review");
  await confirm();
  await sync.getByText(/local file changed after review/).waitFor();
  assert.equal(await body(await cloud(notes, "Report.txt")), "Concurrent remote change");
  await click("Pause sync");
  await sync.getByText(/Sync is paused for this folder pair/).waitFor();
  await click("Resume sync");
  await put("Work/Local.txt", "Save while a second tab pauses");
  await click("Compare folders");
  await option("Work/Local.txt").selectOption("push");
  let interrupted = false;
  await page.route(
    "**/api/drive/uploads/*/complete",
    async (route) => {
      const actor = { workspace: "org_studio", person: "usr_robin" };
      const [pair] = (await owner.post("/actions", { op: "syncPairs", actor, root })).pairs;
      await owner.post("/actions", { op: "syncState", actor, root, pair: pair.id, revision: pair.revision, change: "pause" });
      interrupted = true;
      await route.continue();
    },
    { times: 1 },
  );
  await confirm();
  await sync.getByText(/pair, destination or a file changed/i).waitFor();
  assert.ok(interrupted);
  assert.equal(await body(await cloud(sub.id, "Local.txt")), "New device revision");
  await click("Refresh access");
  await click("Resume sync");
  await put("Unusual.locked", "Synthetic alert marker");
  await click("Compare folders");
  await sync.getByText("Sync paused for unusual activity").waitFor();
  await snap("sync-safety");
  assert.equal(await option("Unusual.locked").count(), 0);
  await click("Resume for manual review");
  await sync.getByText(/Choose each change individually/).waitFor();
  assert.equal(await btn("Select suggested changes").count(), 0);
  await click("Back");
  await click("Disconnect");
  await click("Confirm disconnect");
  await sync.getByText(/Pairing removed/).waitFor();
  assert.equal(await local("Notes/Report.txt"), "Saved locally after review");
  assert.deepEqual(errors, []);
  console.log(
    "Two-way folder sync, nested files, multipart stream, exclusions, keep both, backup recovery, stale edits, pause during upload and unusual activity passed",
  );
} catch (e) {
  await snap("sync-error");
  console.error((await sync.allInnerTexts()).join(" ").slice(-640), errors);
  throw e;
} finally {
  await browser.close();
}
