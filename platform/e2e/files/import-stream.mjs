// Generated Takeout-style archive with one real silent WebM, extended
// with an EBML Void so a single compressed member crosses 96 MiB.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash, randomFillSync, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { media } from "./fixtures.mjs";
import { as, origin } from "./local-client.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const requireWeb = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { ZipWriter, Uint8ArrayReader, Uint8ArrayWriter, TextReader } = await import(requireWeb.resolve("@zip.js/zip.js/index-native.js"));
const path = "Takeout/Drive/Films/Trail.webm";
const engine = process.env.FILES_ENGINE ?? "chromium";
const chrome = { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" };
const part = 8 * 1024 ** 2;
const size = 12 * part + 19271;
const hash = () => createHash("sha256");

async function make() {
  const tool = await chromium.launch(chrome);
  try {
    const video = (await media(await tool.newPage()))["Motion.webm"];
    const bytes = Buffer.alloc(size);
    video.copy(bytes);
    bytes[video.length] = 0xec;
    bytes.writeUIntBE(2 ** 35 + size - video.length - 6, video.length + 1, 5);
    for (let i = video.length + 6; i < size; i += 32768) randomFillSync(bytes, i, Math.min(2048, size - i));
    const source = hash().update(bytes).digest("hex");
    const ordered = hash();
    for (let i = 0; i < size; i += part)
      ordered.update(
        hash()
          .update(bytes.subarray(i, i + part))
          .digest(),
      );
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add(path, new Uint8ArrayReader(bytes), { level: 6 });
    await writer.add(path + ".metadata.json", new TextReader(JSON.stringify({ sha256Checksum: source })));
    const archive = Buffer.from(await writer.close());
    assert(archive.byteLength < size / 3);
    return { archive, source, storage: ordered.digest("hex") };
  } finally {
    await tool.close();
  }
}
const { archive, source, storage } = await make();
const owner = as("owner");
const browser = await { chromium, firefox, webkit }[engine].launch(engine === "chromium" ? chrome : {});
const page = await browser.newPage({ viewport: { width: 1210, height: 880 }, reducedMotion: "reduce" });
page.setDefaultTimeout(65000);
const errors = [],
  sent = [];
let starts = 0,
  ends = 0,
  stage = "review";
const hold = Promise.withResolvers();
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  const u = new URL(r.url());
  if (u.pathname === "/api/drive/uploads" && r.method() === "POST") starts++;
  if (/^\/api\/drive\/uploads\/[^/]+\/complete$/.test(u.pathname)) ends++;
  const m = /^\/api\/drive\/uploads\/[^/]+\/parts\/(\d+)$/.exec(u.pathname);
  if (m) sent.push(Number(m[1]));
});
const modal = (name) => page.getByRole("dialog", { name, exact: true });
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "takeout-" + engine + "-" + name + ".png") });
};
try {
  const before = await owner.get("/usage");
  await page.goto(origin + "/files?space=private");
  await click("New");
  await page.getByRole("menuitem", { name: "Import from Drive", exact: true }).click();
  await page.getByLabel("Choose Takeout ZIPs").setInputFiles({ name: "Takeout.zip", mimeType: "application/zip", buffer: archive });
  const review = modal("Review import");
  await review.getByLabel("New private folder").fill("Imported video " + randomUUID().slice(0, 7));
  await snap("review");
  const dry = await owner.get("/usage");
  assert.equal(dry.bytes, before.bytes);
  assert.equal(dry.reservedBytes, before.reservedBytes);
  assert.equal(starts + ends + sent.length, 0);
  stage = "pause";
  const received = page.waitForResponse((r) => r.url().endsWith("/parts/3"));
  const pending = page.waitForRequest((r) => r.url().endsWith("/parts/3"));
  await page.route(
    "**/parts/3",
    async (route) => {
      // WebKit keeps large Blob request bodies inside the browser.
      // Continue the original upload instead of replaying it in Node.
      await hold.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await click("Start import");
  await pending;
  await click("Pause import");
  hold.resolve();
  assert.equal((await received).ok(), true);
  await modal("Import paused").waitFor();
  await snap("paused");
  assert.deepEqual(sent, [1, 2, 3]);
  assert.equal(ends, 0);
  const paused = await owner.get("/usage");
  assert.equal(paused.bytes, before.bytes);
  assert.equal(paused.reservedBytes, before.reservedBytes + size);
  stage = "resume";
  await click("Resume import");
  await modal("Import report").getByText("1 / 1", { exact: true }).waitFor();
  await snap("done");
  assert.equal(starts, 1);
  assert.equal(ends, 1);
  assert.deepEqual(
    sent,
    Array.from({ length: 13 }, (_, i) => i + 1),
  );
  const [download] = await Promise.all([page.waitForEvent("download"), click("Download report")]);
  const report = JSON.parse(await readFile(await download.path(), "utf8"));
  const row = report.rows.find((r) => r.source === "Films/Trail.webm");
  assert.equal(row.state, "verified");
  assert.equal(row.sha256, source);
  assert.equal(row.receipt.sha256, storage);
  assert.equal(row.receipt.bytes, size);
  assert(!JSON.stringify(report).includes("partDigests"));
  const after = await owner.get("/usage");
  assert.equal(after.bytes, before.bytes + size);
  assert.equal(after.reservedBytes, before.reservedBytes);
  stage = "play";
  const file = "/files/" + row.receipt.id + "/content?v=" + row.receipt.version;
  await as("member").request(file, undefined, 404);
  const actual = hash();
  for await (const b of (await owner.request(file)).body) actual.update(b);
  assert.equal(actual.digest("hex"), source);
  await click("Open folder");
  await page.getByRole("button", { name: "Films", exact: true }).click();
  await page.getByRole("button", { name: "Trail.webm", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".files-stage video")?.videoWidth === 640);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Compressed",
    archive.length,
    "bytes, expanded",
    size,
    "bytes. Review and quota, third-part pause, 13 sends without repeats, SHA-256, stored receipt, private access and video decode passed.",
  );
} catch (e) {
  hold.resolve();
  console.error(stage, starts, ends, sent, errors, (await page.locator("body").innerText()).slice(-480));
  await snap("failed");
  throw e;
} finally {
  hold.resolve();
  await browser.close();
}
