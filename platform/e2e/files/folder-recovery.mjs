import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { mkdir, mkdtemp, rm, writeFile, utimes } from "node:fs/promises";
import { chromium, firefox, webkit } from "playwright-core";
import { origin, as } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner"),
  other = as("member");
const tag = randomUUID().slice(0, 7),
  label = "Studio trips " + tag;
const home = await owner.post("/folders", { name: "Destination " + tag, space: "private" });
const before = await owner.get("/usage");
const temp = await mkdtemp(join(tmpdir(), "admetos-tree-"));
const paths = {
  "Route A/Agenda.txt": "The south entrance",
  "Route B/Agenda.txt": "The north entrance",
  "Route B/Waypoints.csv": "name,lat\nHill,52.1\n",
  "Trip.md": "# April\nA single folder.",
  "Route C/μήνυμα.txt": "Καλώς ήρθες",
  "Route C/Empty.txt": "",
};
for (const [name, body] of Object.entries(paths)) if (body) paths[name] = body + "\n" + tag;
const total = Object.values(paths).reduce((n, s) => n + Buffer.byteLength(s), 0);
const root = join(temp, label);
async function build(dir, wrong = false) {
  for (const [name, body] of Object.entries(paths)) {
    const f = join(dir, name);
    await mkdir(dirname(f), { recursive: true });
    await writeFile(f, wrong && name === "Trip.md" ? body.replace("April", "March") : body);
    await utimes(f, 1700000000, 1700000000);
  }
}
const bad = join(temp, "Other", label);
const receipts = async (user = owner) => (await user.post("/actions", { op: "folderTransfers" })).filter((t) => t.name === label);
const list = async (where) => (await owner.get("?folder=" + where)).items;
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const btn = (p, name) => p.getByRole("button", { name, exact: true });
const errors = [],
  metadata = [],
  uploadStarts = [];
let sends = 0,
  finishes = 0,
  scans = 0;
const open = async () => {
  const p = await browser.newPage({ viewport: { width: 1300, height: 912 }, reducedMotion: "reduce" });
  p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => errors.push(e.message));
  if (engine === "chromium") await p.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  p.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/actions")) {
      const input = r.postDataJSON();
      if (input.op.endsWith("FolderTransfer")) metadata.push(input);
    }
    if (r.method() === "POST" && r.url().endsWith("/uploads")) uploadStarts.push(r.postDataJSON());
  });
  p.on("response", (r) => {
    if (r.ok() && /\/parts\/1$/.test(r.url())) sends++;
    if (r.ok() && r.url().endsWith("/complete")) finishes++;
  });
  return p;
};
const capture = async (page, key) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/tree-" + engine + "-" + key + ".png", animations: "disabled" });
};
const check = async (el, key) => {
  await el.waitFor();
  await el.evaluate(() => document.fonts.ready.then(() => true));
  assert.ok(
    await el.evaluate((root) => root.scrollWidth <= root.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1),
    key + " width",
  );
  if (engine === "chromium") {
    const issues = await el.evaluate(async (root) =>
      (
        await window.axe.run(root, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(issues, []);
    scans++;
  }
  await capture(el.page(), key);
};
let page;
try {
  await build(root);
  await build(bad, true);
  page = await open();
  // Keep completion requests in the page until it closes. WebKit can
  // forward outstanding Playwright routes on tab teardown.
  await page.addInitScript(() => {
    const send = window.fetch;
    window.completedAttempts = 0;
    window.fetch = function (url, ...args) {
      if (/\/api\/drive\/uploads\/[^/]+\/complete$/.test(String(url)) && ++window.completedAttempts > 1) return new Promise(() => {});
      return send.call(this, url, ...args);
    };
  });
  // A late sort setting must not unmount the directory input while the
  // browser is enumerating files. Use a nondefault order on a cold load.
  let showSort;
  const hold = new Promise((resolve) => {
    showSort = resolve;
  });
  await page.route(
    "**/api/drive/display",
    async (route) => {
      const response = await route.fetch();
      await hold;
      await route.fulfill({ response, json: { layout: "list", sort: "name", ascending: false } });
    },
    { times: 1 },
  );
  const picker = page.getByLabel("Upload folder", { exact: true });
  const prefs = page.waitForRequest("**/api/drive/display");
  await page.goto(origin + "/files?space=private&folder=" + home.id);
  await prefs;
  try {
    await page.getByText("Opening Files…", { exact: true }).first().waitFor();
    assert.equal(await picker.count(), 0);
  } finally {
    showSort();
  }
  const review = page.getByRole("dialog", { name: "Review upload", exact: true });
  await picker.setInputFiles(root);
  const option = review.getByRole("checkbox", { name: "Allow folder recovery" });
  await option.waitFor();
  assert(await option.isChecked());
  await option.uncheck();
  await btn(review, "Cancel").click();
  await review.waitFor({ state: "detached" });
  assert.deepEqual(await receipts(), []);
  await picker.setInputFiles(root);
  await option.waitFor();
  await check(review, "start");
  await btn(review, "Upload here").click();
  const failed = page.getByRole("alert");
  await Promise.race([
    page.waitForFunction(() => window.completedAttempts === 3),
    failed
      .first()
      .waitFor({ timeout: 20000 })
      .then(async () => {
        throw Error((await failed.first().textContent()) || "Alert");
      }),
  ]);
  await page.close({ runBeforeUnload: false });

  const [record] = await receipts();
  assert.equal(record.files, 6);
  assert.equal(record.started, 3);
  assert.equal(record.saved, 1);
  assert.equal(await receipts(other).then((a) => a.length), 0);
  assert.equal((await list(home.id)).length, 1);
  const first = (await list(home.id))[0];
  console.log(engine, "Closed the page after one completion, two partial reservations and three waiting files.");
  page = await open();
  await page.goto(origin + "/files?view=storage");
  const section = page.getByRole("region", { name: "Unfinished folders" });
  const row = section.getByRole("listitem").filter({ hasText: label });
  await row.getByText(/1 of 6 files saved/).waitFor();
  await check(section, "list");
  await btn(row, "Forget folder").click();
  const forget = page.getByRole("dialog", { name: "Forget this folder upload?" });
  await check(forget, "forget");
  await btn(forget, "Cancel").click();
  await btn(row, "Review folder").click();
  const dialog = page.getByRole("dialog", { name: "Continue a folder upload", exact: true });
  const select = dialog.getByLabel("Choose original folder", { exact: true });
  await select.waitFor();
  await check(dialog, "select");
  await select.setInputFiles(bad);
  await dialog.getByRole("alert").waitFor();
  assert.equal((await receipts())[0].revision, record.revision);
  assert.equal(uploadStarts.length, 3);
  await select.setInputFiles(root);
  const go = btn(dialog, "Resume 5 items");
  await go.waitFor();
  await check(dialog, "ready");
  assert.equal(await dialog.getByRole("checkbox").count(), 5);
  await btn(dialog, "Clear selection").click();
  assert(await btn(dialog, "Choose items").isDisabled());
  await btn(dialog, "Select all").click();
  const checkOne = dialog.getByRole("checkbox").first();
  await checkOne.uncheck();
  await btn(dialog, "Resume 4 items").waitFor();
  await checkOne.check();
  await page.setViewportSize({ width: 340, height: 730 });
  await check(dialog, "phone");
  await go.click();
  await dialog.waitFor({ state: "hidden" });
  const tray = page.getByRole("complementary", { name: "Uploads" });
  await tray.getByText("5 files uploaded", { exact: true }).waitFor({ timeout: 24000 });
  assert.equal(finishes, 6);
  assert.equal(sends, 6);
  assert.equal(uploadStarts.length, 6);
  assert.equal(new Set(uploadStarts.map((a) => a.drop.tree.slot)).size, 6);
  assert(
    !JSON.stringify(metadata).includes("Route A") &&
      !JSON.stringify(metadata).includes("Trip.md") &&
      !JSON.stringify(metadata).includes(temp),
  );
  assert.deepEqual(await receipts(), []);
  const roots = await list(home.id);
  assert.equal(roots.length, 1);
  assert.equal(roots[0].id, first.id);
  const found = {};
  const walk = async (id, prefix) => {
    for (const item of await list(id)) {
      if (item.kind === "folder") await walk(item.id, prefix + item.name + "/");
      else {
        const name = prefix + item.name;
        assert(!(name in found));
        found[name] = await (await owner.request("/files/" + item.id + "/content")).text();
        await other.request("/files/" + item.id + "/content", undefined, 404);
      }
    }
  };
  await walk(first.id, "");
  assert.deepEqual(found, paths);
  const after = await owner.get("/usage");
  assert.equal(after.bytes, before.bytes + total);
  assert.equal(after.reservedBytes, before.reservedBytes);
  if (engine === "chromium") {
    // Repeat with a name collision and pause the queue before it reserves
    // a byte. The service remains reachable for the cancellation receipt.
    const pending = async () => (await owner.post("/actions", { op: "folderTransfers" })).filter((t) => t.name === label + " (2)");
    await page.close();
    page = await open();
    await page.goto(origin + "/files?space=private&folder=" + home.id);
    await btn(page, label).first().waitFor();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
      window.dispatchEvent(new Event("offline"));
    });
    await page.getByLabel("Upload folder", { exact: true }).setInputFiles(root);
    await btn(page.getByRole("dialog", { name: "Review upload" }), "Upload here").click();
    await btn(page.getByRole("dialog", { name: "Review matching names" }), "Continue with 6").click();
    const paused = page.getByRole("complementary", { name: "Uploads" });
    await paused.getByText("Resumes when online").first().waitFor();
    assert.equal((await pending())[0].started, 0);
    const response = page.waitForResponse((r) => r.url().endsWith("/actions") && r.request().postDataJSON().op === "cancelFolderEntries");
    await btn(paused.getByRole("listitem").filter({ hasText: "Trip.md" }), "Cancel").click();
    assert((await response).ok());
    assert.equal((await pending())[0].discarded, 1);
    await page.close({ runBeforeUnload: false });
    page = await open();
    await page.goto(origin + "/files?view=storage");
    const renamed = page
      .getByRole("region", { name: "Unfinished folders" })
      .getByRole("listitem")
      .filter({ hasText: label + " (2)" });
    await btn(renamed, "Review folder").click();
    const next = page.getByRole("dialog", { name: "Continue a folder upload", exact: true });
    await next.getByLabel("Choose original folder", { exact: true }).setInputFiles(root);
    await btn(next, "Resume 5 items").waitFor();
    assert.equal(await next.getByText(/Trip\.md/).count(), 0);
    await btn(next, "Cancel").click();
    await btn(renamed, "Forget folder").click();
    await btn(page.getByRole("dialog", { name: "Forget this folder upload?" }), "Forget recovery").click();
    await renamed.waitFor({ state: "detached" });
    await page.getByText("Folder recovery information removed.", { exact: false }).waitFor();
    assert.deepEqual(await pending(), []);
    assert.equal(uploadStarts.length, 6);
    assert.equal((await list(home.id)).length, 1);
    assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes);
    console.log("Recovered a renamed top-level folder without sending a canceled file or charging for waiting items.");
  }
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Changed same-size source rejected, directory positions, same-name nested files, permissions, bytes, quota and recovery passed.",
    scans,
    "accessibility checks.",
  );
} catch (err) {
  if (page && !page.isClosed()) {
    await capture(page, "error");
    console.error((await page.locator("body").innerText()).slice(-850), errors);
  }
  throw err;
} finally {
  await browser.close();
  await rm(temp, { recursive: true, force: true });
}
