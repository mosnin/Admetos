// Authenticated browser through local D1 and R2. All samples are synthetic.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, firefox, webkit } from "playwright-core";
import { origin, upload, as } from "./local-client.mjs";
import { zip } from "./fixtures.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const records = JSON.parse(await readFile(new URL("../../apps/web/test/packed-samples.json", import.meta.url), "utf8"));
const sample = (name) => Buffer.from(records[name], "base64");
const engine = process.env.FILES_ENGINE ?? "chromium",
  owner = as("owner"),
  member = as("member");
const tag = randomUUID().slice(0, 7),
  label = "Coast " + tag;
const root = await owner.post("/folders", { name: "Survey " + tag, space: "private" });
const write = (name, data) => upload(name, data, { space: "private", folder: root.id });
const guide = await write(label + ".7z", sample("Guide.7z"));
const compressed = await write("Research.rar", sample("Research5.rar"));
const stream = await write("Notes.txt.bz2", sample("Report.txt.bz2"));
const layered = await write("Records.zip", await zip({ "Field.txz": sample("Field.txz"), "Reports.rar": sample("Research.rar") }));
const locked = await write("Private.rar", sample("Protected.rar"));
const damaged = await write("Broken.xz", sample("Report.txt.xz").subarray(0, 43));
const rejected = await write("Bad path.rar", sample("Invalid.rar"));
const report = Buffer.from("Field report\n\nTuesday\nThe sun came up before six.\n");
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, reducedMotion: "reduce" });
page.setDefaultTimeout(20000);
const errors = [],
  external = [],
  scripts = [],
  writes = [];
let scans = 0;
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== origin) external.push(r.url());
  if (new URL(r.url()).pathname.startsWith("/api/drive/uploads") && r.method() === "POST") writes.push(r.method());
});
page.on("response", (r) => {
  if (new URL(r.url()).pathname.startsWith("/api/drive/calculation/packed.worker-")) scripts.push(r.headers()["content-security-policy"]);
});
const open = async (item) => {
  await page.goto(origin + "/files?item=" + encodeURIComponent(item.urn));
  await page.locator(".files-viewer").waitFor();
};
const viewer = page.locator(".files-stage").first(),
  stage = viewer.locator(".files-zip").first();
const button = (name, scope = stage) => scope.getByRole("button", { name, exact: true });
const click = (name, scope) => button(name, scope).click();
const content = stage.locator(".files-zip-content");
const read = async (name) => {
  await click(name);
  await content
    .getByText(/The sun came up/)
    .first()
    .waitFor();
};
async function inspect(label) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(210);
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/packed-" + engine + "-" + label + ".png", animations: "disabled" });
  assert.ok(await stage.evaluate((s) => s.scrollWidth <= s.clientWidth + 1));
  if (engine === "chromium") {
    const issues = await stage.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(issues, []);
    scans++;
  }
}
let step = "protected and malformed";
try {
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  for (const [item, notice] of [
    [locked, /Protected archives/],
    [damaged, /incomplete|couldn’t be read/],
    [rejected, /unsafe or unsupported path/],
  ]) {
    await open(item);
    await viewer.getByText(notice).first().waitFor();
    assert.equal(await stage.count(), 0);
  }
  step = "7Z";
  await open(guide);
  await stage.getByRole("searchbox", { name: "Search in 7Z" }).waitFor();
  await inspect("directory");
  await click("Map");
  await click("日本語.md");
  await content.getByRole("heading", { name: "Notes" }).waitFor();
  await click("‹ Back to 7Z");
  await click("‹ Back");
  await click("Research");
  await read("Report.txt");
  await inspect("text");
  const [download] = await Promise.all([page.waitForEvent("download"), click("Download")]);
  assert.deepEqual(await readFile(await download.path()), report);
  step = "XZ inside ZIP";
  await open(layered);
  await click("Field.txz");
  await stage.getByRole("searchbox", { name: "Search in TAR.XZ" }).waitFor();
  await click("資料.md");
  await content.getByRole("heading", { name: "Travel days" }).waitFor();
  await click("‹ Back to TAR.XZ");
  await click("‹ Back");
  await click("Reports.rar");
  await click("Notes");
  await read("Report.txt");
  step = "BZIP2 on phone";
  await page.setViewportSize({ width: 320, height: 700 });
  await open(stream);
  await read("Notes.txt");
  await inspect("phone");
  step = "RAR5 phone";
  await open(compressed);
  await button("Report.txt").waitFor();
  await inspect("rar5");
  assert.deepEqual(writes, []);
  step = "private extraction";
  await open(guide);
  await stage.getByRole("checkbox", { name: "Select Research", exact: true }).check();
  await click("Extract selected (1)");
  const review = page.getByRole("dialog", { name: "Extract selected items?" });
  await review.getByRole("button", { name: "Extract files" }).click();
  await page.getByText("1 file uploaded", { exact: true }).waitFor();
  const target = (await owner.get("?view=search&q=" + tag)).items.find((i) => i.kind === "folder" && i.name === label);
  assert.equal(target?.space, "private");
  const contents = async (id) => (await owner.get("?folder=" + id)).items;
  const folders = await contents(target.id);
  assert.deepEqual(
    folders.map((row) => row.name),
    ["Research"],
  );
  const [entry] = await contents(folders[0].id);
  assert.equal(entry.name, "Report.txt");
  assert.deepEqual(Buffer.from(await (await owner.request("/files/" + entry.id + "/content")).arrayBuffer()), report);
  await member.request("/files/" + entry.id, undefined, 404);
  await page.setViewportSize({ width: 1280, height: 850 });
  {
    step = "offline";
    await page.goto(origin + "/files?folder=" + root.id);
    await click("Actions for " + guide.name, page);
    await page.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
    await click("Save in this tab", page);
    await page.getByText("Available offline in this tab.", { exact: true }).waitFor();
    await click("Done", page);
    await page.context().setOffline(true);
    await click("Open offline files", page);
    await page.locator(".files-offline-name").filter({ hasText: guide.name }).click();
    await click("Research");
    await read("Report.txt");
    assert.equal(await button("Save to Files").count(), 0);
    await click("‹ Back to 7Z");
    await click("‹ Back");
    await click("Map");
    await click("日本語.md");
    await content.getByRole("heading", { name: "Notes" }).waitFor();
    await click("‹ Back to 7Z");
    await click("‹ Back");
    await click("Sites.csv");
    await content.locator(".files-sheet").getByText("Harbor", { exact: true }).first().waitFor();
    await click("Close offline preview", page);
    await page.context().setOffline(false);
    if (engine === "chromium") assert(scripts.length > 2);
    assert(scripts.every((csp) => csp.includes("connect-src 'none'") && csp.includes("'wasm-unsafe-eval'")));
  }
  step = "revoked after directory";
  const grant = await owner.post("/items/" + compressed.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await page.setExtraHTTPHeaders({ "x-fixture-person": "member" });
  await open(compressed);
  await button("Report.txt").waitFor();
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await click("Report.txt");
  await page
    .getByText(/Access to this RAR has changed|no longer have access|no longer available/)
    .first()
    .waitFor();
  assert.equal(await content.count(), 0);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "7Z, RAR, RAR5, XZ in ZIP, bzip2 on phone, inline Markdown, blocked paths, protected and incomplete inputs, exact download, private extraction and revocation passed",
    scans ? "with offline and " + scans + " accessibility checks" : "including offline",
  );
} catch (error) {
  console.error(step, errors, (await page.locator("body").innerText()).slice(-730));
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/packed-" + engine + "-failure.png" });
  throw error;
} finally {
  await browser.close();
}
