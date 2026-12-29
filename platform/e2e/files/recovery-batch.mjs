// Recover an interrupted directory and a group of originals without
// sending unrelated names, re-uploading saved parts or widening access.
import { createRequire } from "node:module";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin } from "./local-client.mjs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";

const owner = as("owner"),
  actor = { workspace: "org_studio", person: "usr_robin" };
const engine = process.env.FILES_ENGINE ?? "chromium";
const tag = randomUUID().slice(0, 7);
const initial = (await owner.get("/usage")).reservedBytes;
const make = (name) => owner.post("/folders", { space: "private", name: name + " " + tag });
const folder = await make("Location notes"),
  changed = await make("Unreleased");
const bytes = Buffer.alloc(8 * 1024 * 1024 + 19, 75);
const name = (k) => k + " " + tag + ".txt";
const source = (title, data, where = folder) => ({ name: name(title), data: Buffer.from(data), where });
const large = { ...source("Footage", ""), name: "Footage " + tag + ".bin", data: bytes };
const ready = source("Timing", "Received in full");
const empty = source("Camera", "New unit");
const wrong = source("Version", "wrong!");
const move = source("Travel", "Bus", changed);
const duplicate = source("Title", "One");
const pending = async () => (await owner.get("/transfers")).items.filter((r) => r.name.includes(tag));
async function start({ name, data, where }, save = true) {
  const t = await owner.post("/uploads", { actor, name, bytes: data.length, folder: where.id, space: "private" });
  if (save) await owner.part(t.handle, t.parts, data.subarray((t.parts - 1) * t.partBytes));
}
for (const f of [large, ready, wrong, move, duplicate]) await start(f);
await start(empty, false);
assert.equal((await pending()).length, 6);
const directory = await mkdtemp(join(tmpdir(), "admetos-reselect-"));
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1260, height: 861 }, reducedMotion: "reduce" });
page.setDefaultTimeout(26000);
const errors = [],
  parts = [],
  claims = [],
  unexpected = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  const path = new URL(r.url()).pathname;
  const match = path.match(/\/parts\/(\d+)$/);
  if (match) parts.push(Number(match[1]));
  else if (path.endsWith("/transfers/resume")) {
    const body = r.postDataJSON();
    assert.deepEqual(Object.keys(body).sort(), ["id", "proof", "review", "revision"]);
    claims.push(body.id);
  } else if (path.endsWith("/uploads") || r.postData()?.includes("Unrelated-device-file") || r.postData()?.includes("Local-only"))
    unexpected.push(path);
});
let scans = 0;
if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
const accessibility = async (el) => {
  if (engine !== "chromium") return;
  const report = await el.evaluate(async (root) => {
    await document.fonts.ready;
    const scan = await window.axe.run(root, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return scan.violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]);
  });
  assert.deepEqual(report, []);
  scans++;
};
const dialog = (name) => page.getByRole("dialog", { name, exact: true });
const review = dialog("Review unfinished uploads");
const btn = (el, name) => el.getByRole("button", { name, exact: true });
const row = (el, t) => el.locator("li").filter({ hasText: t.name });
const check = (t) => review.getByRole("checkbox", { name: "Resume " + t.name, exact: true });
const snap = async (key) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/recover-" + engine + "-" + key + ".png", animations: "disabled" });
};
const fits = async (el) =>
  assert(await el.evaluate((n) => n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().bottom <= innerHeight + 1));
try {
  const local = join(directory, "Local-only");
  await mkdir(local);
  const paths = [];
  const write = async (parent, f) => {
    const path = join(parent, f.name);
    await writeFile(path, f.data);
    paths.push(path);
  };
  for (const f of [large, ready, empty, { ...wrong, data: Buffer.from("right!") }, move, duplicate]) await write(local, f);
  await write(directory, duplicate);
  await write(directory, source("Unrelated-device-file", "No need to send this"));
  await page.goto(origin + "/files?view=storage");
  const picker = page.getByLabel("Review originals", { exact: true });
  await picker.waitFor({ state: "attached" });
  await accessibility(page.getByRole("region", { name: "Unfinished uploads", exact: true }));
  await picker.setInputFiles([paths[1]]);
  await check(ready).waitFor();
  assert(await check(ready).isChecked());
  assert(await check(large).isDisabled());
  await btn(review, "Cancel").click();
  assert.deepEqual(claims, []);
  // Stop a claim while the server has not yet seen it. A retry must
  // start with the original reservation and send no extra part.
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/transfers/resume",
    async (route) => {
      await hold;
      await route.abort().catch(() => {});
    },
    { times: 1 },
  );
  try {
    await picker.setInputFiles([paths[1]]);
    const request = page.waitForRequest("**/transfers/resume");
    await btn(review, "Resume 1 upload").click();
    await request;
    await btn(dialog("Checking originals"), "Stop checking").click();
    await dialog("Recovery results")
      .getByText(/Stopped · 0 of 1/)
      .waitFor();
  } finally {
    release();
  }
  await btn(dialog("Recovery results"), "Done").click();
  assert.deepEqual(parts, []);
  assert.equal((await pending()).length, 6);
  assert.equal(claims.length, 1);
  claims.length = 0;
  if (engine === "chromium") await page.getByLabel("Find in folder", { exact: true }).setInputFiles(directory);
  else await picker.setInputFiles(paths);
  await check(large).waitFor();
  await review.getByText(/5 matches by name and size/).waitFor();
  await review.getByText(/1 other local file ignored/).waitFor();
  assert(await check(duplicate).isDisabled());
  assert(await check(large).isChecked());
  assert(await check(ready).isChecked());
  assert.equal(await check(empty).isChecked(), false);
  await check(empty).check();
  await row(review, empty)
    .getByText(/No saved bytes to check/)
    .waitFor();
  await btn(review, "Resume 5 uploads").waitFor();
  await fits(review);
  await snap("review");
  await accessibility(review);
  await page.setViewportSize({ width: 333, height: 700 });
  await fits(review);
  await snap("phone");
  await accessibility(review);
  await owner.post("/items/" + changed.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await btn(review, "Resume 5 uploads").click();
  const results = dialog("Recovery results");
  await results.getByText(/3 of 5 sent to the upload queue · 2 failed/).waitFor();
  await row(results, wrong)
    .getByText(/does not match/)
    .waitFor();
  await row(results, move)
    .getByText(/access to its destination/)
    .waitFor();
  assert.equal(new Set(claims).size, 5);
  await fits(results);
  await snap("results");
  await accessibility(results);
  if (engine === "chromium") assert.equal(scans, 4);
  await btn(results, "Done").click();
  const tray = page.getByRole("complementary", { name: "Uploads" });
  await tray.getByText("3 files uploaded", { exact: true }).waitFor();
  assert.deepEqual(parts, [1, 1]);
  assert.deepEqual(unexpected, []);
  const files = (await owner.get("?folder=" + folder.id)).items;
  assert.equal(files.length, 3);
  for (const source of [large, ready, empty]) {
    const file = files.find((item) => item.name === source.name);
    assert(file);
    assert(Buffer.from(await (await owner.request("/files/" + file.id + "/content")).arrayBuffer()).equals(source.data));
  }
  assert.equal((await owner.get("?folder=" + changed.id)).items.length, 0);
  const rest = await pending();
  assert.deepEqual(rest.map((t) => t.name).sort(), [wrong.name, move.name, duplicate.name].sort());
  assert.equal((await owner.get("/usage")).reservedBytes, initial + wrong.data.length + move.data.length + duplicate.data.length);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "File and folder reselect, cancellation, no paths sent, manual empty-part confirmation, duplicate skip, wrong bytes, access change, phone, exact R2 bytes and reservations passed",
  );
} catch (e) {
  console.log((await page.locator("body").innerText()).slice(-740), errors);
  await snap("failed");
  throw e;
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
  for (const { id, revision } of await pending()) await owner.post("/transfers/discard", { id, revision });
}
assert.equal((await owner.get("/usage")).reservedBytes, initial);
