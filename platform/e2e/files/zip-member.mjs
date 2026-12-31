// Read only one reviewed large entry into private storage. No external
// archives, network providers, native file pickers or permanent grants.
import assert from "node:assert/strict";
import { createHash, randomFillSync, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { media } from "./fixtures.mjs";
import { as, upload, origin } from "./local-client.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");

const requireWeb = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } = await import(requireWeb.resolve("@zip.js/zip.js/index-native.js"));
const engine = process.env.FILES_ENGINE ?? "chromium";
const chrome = { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" };
const MiB = 1024 ** 2,
  size = 25 * MiB + 317;
const tag = randomUUID().slice(0, 7);
const film = "Shore " + tag + ".webm",
  path = "Survey/" + film,
  copy = "Private copy " + tag + ".webm";
const owner = as("owner"),
  member = as("member");
async function sample() {
  const generator = await chromium.launch(chrome);
  try {
    const clip = (await media(await generator.newPage()))["Motion.webm"];
    const bytes = Buffer.alloc(size);
    clip.copy(bytes);
    bytes[clip.length] = 0xec;
    bytes.writeUIntBE(2 ** 35 + size - clip.length - 6, clip.length + 1, 5);
    for (let i = clip.length + 6; i < size; i += 65536) randomFillSync(bytes, i, Math.min(32768, size - i));
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, zip64: true });
    await writer.add(path, new Uint8ArrayReader(bytes), { level: engine === "webkit" ? 0 : 6 });
    await writer.add("Other.bin", new Uint8ArrayReader(new Uint8Array(10 * MiB)), { level: 0 });
    const archive = Buffer.from(await writer.close());
    const expected = createHash("sha256").update(bytes).digest("hex");
    return { archive, expected };
  } finally {
    await generator.close();
  }
}
const { archive, expected } = await sample();
const file = await upload("Crew " + tag + ".zip", archive, { space: "private", mediaType: "application/zip" });
await upload(film, Buffer.from("Existing file remains unchanged."), { space: "private" });
const browser = await { chromium, firefox, webkit }[engine].launch(engine === "chromium" ? chrome : {});
const errors = [];
const make = async (who) => {
  const p = await browser.newPage({
    viewport: { width: who === "member" || engine === "webkit" ? 360 : 1240, height: 842 },
    extraHTTPHeaders: { "x-fixture-person": who },
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(48000);
  p.on("pageerror", (e) => errors.push(e.message));
  if (engine === "chromium") await p.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  return p;
};
let page,
  step = "open",
  scans = 0;
const stage = () => page.locator(".files-stage .files-zip");
const dialog = () => page.getByRole("dialog", { name: "Save a file from this ZIP" });
const button = (loc, name) => loc.getByRole("button", { name, exact: true });
const submit = () => button(dialog(), "Save copy");
async function inspect(name) {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({
      path: join(process.env.FILES_CAPTURE_DIR, "zip-save-" + engine + "-" + name + ".png"),
      animations: "disabled",
    });
  const current = page.locator(".files-member-copy");
  if (await current.count()) {
    assert(await current.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth));
    if (engine === "chromium") {
      assert.deepEqual(
        await current.evaluate(async (el) =>
          (
            await window.axe.run(el.closest('dialog,[role="dialog"]') ?? el, {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] },
              resultTypes: ["violations"],
            })
          ).violations.map((v) => [v.id, v.nodes[0].target]),
        ),
        [],
      );
      scans++;
    }
  }
}
async function open(current, expectedName = film) {
  const reads = [],
    parts = [],
    finished = [],
    starts = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname.endsWith("/" + current.id + "/content")) {
      assert.equal(url.searchParams.get("v"), current.versionId);
      reads.push(req.headers().range);
    }
    if (url.pathname === "/api/drive/uploads" && req.method() === "POST") starts.push(req.postDataJSON());
    const part = /^\/api\/drive\/uploads\/[^/]+\/parts\/(\d+)$/.exec(url.pathname);
    if (part) parts.push(Number(part[1]));
    if (/^\/api\/drive\/uploads\/[^/]+\/complete$/.test(url.pathname)) finished.push(req.method());
  });
  await page.goto(origin + "/files?item=" + encodeURIComponent(current.urn));
  await button(stage(), "Survey").click();
  const save = button(stage(), "Save to Files");
  const described = await save.evaluate((el) => document.getElementById(el.getAttribute("aria-describedby"))?.textContent);
  assert.equal(described, expectedName);
  await save.click();
  await dialog().waitFor();
  return { reads, parts, finished, starts };
}
function holdPart(num) {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const ready = page.route(
    "**/parts/" + num,
    async (route) => {
      entered.resolve();
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  return {
    ready,
    release: () => release.resolve(),
    held: () =>
      Promise.race([
        entered.promise,
        new Promise((_, reject) => setTimeout(() => reject(Error("Missing held part " + num)), 48000).unref()),
      ]),
  };
}
try {
  page = await make("owner");
  const { reads, parts, finished, starts } = await open(file);
  await dialog()
    .getByText(/name is taken/)
    .waitFor();
  assert(await submit().isDisabled());
  const before = await owner.get("/usage");
  const change = () => dialog().getByRole("textbox", { name: "File name" }).fill(copy);
  await change();
  await dialog()
    .getByText(/including pending uploads/)
    .waitFor();
  assert.equal(starts.length, 0);
  await inspect("review");
  step = "cancel";
  const hold = holdPart(2);
  await hold.ready;
  const previous = reads.length;
  await submit().click();
  try {
    await hold.held();
    assert.deepEqual(parts, [1, 2]);
    await inspect("stop");
    assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes + size);
    if (engine === "chromium") await page.keyboard.press("Escape");
    else await button(dialog(), "Stop saving").click();
    await button(dialog(), "Stopping…").waitFor();
  } finally {
    hold.release();
  }
  await dialog().waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Save to Files");
  assert(await button(stage(), "Save to Files").evaluate((el) => el === document.activeElement));
  assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes);
  assert.equal((await owner.get("/usage")).bytes, before.bytes);
  assert.equal(finished.length, 0);
  assert(reads.length > previous);
  step = "save";
  await button(stage(), "Save to Files").click();
  await change();
  const count = reads.length;
  parts.length = 0;
  await submit().click();
  const success = page.getByRole("dialog", { name: "Saved to Files" });
  await success.waitFor({ timeout: 90000 });
  await inspect("saved");
  assert(await button(success, "Open file").evaluate((el) => el === document.activeElement));
  assert.deepEqual(parts, [1, 2, 3, 4]);
  assert.equal(finished.length, 1);
  assert.equal(starts.length, 2);
  assert(starts.every((v) => v.space === "private" && v.name === copy && !v.replace && v.folder === null));
  const uploaded = await owner.get("/usage");
  assert.equal(uploaded.bytes, before.bytes + size);
  assert.equal(uploaded.reservedBytes, before.reservedBytes);
  const ranges = reads.slice(count).map((h) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(h);
    assert(m);
    const n = Number(m[2]) - Number(m[1]) + 1;
    assert(n <= 8 * MiB);
    return n;
  });
  const received = ranges.reduce((n, b) => n + b, 0);
  assert(received > 8 * MiB && received < archive.length - 9 * MiB);
  step = "play";
  await button(success, "Open file").click();
  await page.waitForFunction(() => document.querySelector(".files-stage video")?.videoWidth === 640);
  const stored = (await owner.get("?view=search&q=" + tag)).items.filter((row) => row.name === copy);
  assert.equal(stored.length, 1);
  const original = "/files/" + stored[0].id + "/content?v=" + stored[0].versionId;
  const digest = createHash("sha256");
  for await (const part of (await owner.request(original)).body) digest.update(part);
  assert.equal(digest.digest("hex"), expected);
  await member.request(original, undefined, 404);
  await page.close();
  step = "revoked";
  const { share } = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  page = await make("member");
  const revoked = await open(file);
  const stop = holdPart(2);
  await stop.ready;
  await submit().click();
  try {
    await stop.held();
    await owner.post("/shares/" + share.id + "/revoke");
  } finally {
    stop.release();
  }
  await page
    .getByText(/Access to this ZIP has changed|Item unavailable/)
    .first()
    .waitFor();
  assert.equal(revoked.finished.length, 0);
  assert(!revoked.parts.includes(4));
  assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes);
  assert.equal((await owner.get("/usage")).bytes, uploaded.bytes);
  await page.close();
  if (engine === "chromium") {
    step = "corrupt";
    archive[16176] ^= 1;
    const broken = await upload("Broken " + tag + ".zip", archive, { space: "private" });
    page = await make("owner");
    const damaged = await open(broken);
    await dialog()
      .getByRole("textbox", { name: "File name" })
      .fill("Rejected " + tag + ".webm");
    const bytes = (await owner.get("/usage")).bytes;
    await submit().click();
    await dialog()
      .getByText(/Couldn’t verify/)
      .waitFor();
    await inspect("corrupt");
    assert(!damaged.parts.includes(4));
    assert.equal(damaged.finished.length, 0);
    assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes);
    assert.equal((await owner.get("/usage")).bytes, bytes);
    await page.close();

    // The same person also has a personal account. The ZIP fits in the
    // in-memory reader, but the expanded file is four full upload parts.
    step = "personal";
    const privateClient = as("personal");
    const sample = Buffer.alloc(32 * MiB);
    for (let i = 0; i < sample.length; i += 65536) randomFillSync(sample, i, 2048);
    const label = "Individual " + tag + ".bin";
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add("Survey/" + label, new Uint8ArrayReader(sample), { level: 6 });
    const compressed = Buffer.from(await writer.close());
    assert(compressed.length < 8 * MiB);
    const small = await upload("Personal " + tag + ".zip", compressed, { space: "workspace" }, privateClient);
    const earlier = await privateClient.get("/usage");
    page = await make("personal");
    const personal = await open(small, label);
    await dialog()
      .getByText(/My files/)
      .waitFor();
    await submit().click();
    await page.getByRole("dialog", { name: "Saved to Files" }).waitFor();
    assert.deepEqual(personal.parts, [1, 2, 3, 4]);
    assert.equal(personal.starts[0].space, "workspace");
    assert.equal(personal.starts[0].actor.workspace, "org_personal");
    assert.equal((await privateClient.get("/usage")).bytes, earlier.bytes + sample.length);
    assert.equal((await owner.get("/usage")).bytes, bytes);
    const result = (await privateClient.get("?view=search&q=" + tag)).items.find((r) => r.name === label);
    assert(result?.versionId);
    const link = "/files/" + result.id + "/content?v=" + result.versionId;
    await owner.request(link, undefined, 404);
    assert.equal(Buffer.compare(Buffer.from(await (await privateClient.request(link)).arrayBuffer()), sample), 0);
    console.log("Personal account saved a 32 MiB member in four full parts from a", compressed.length, "byte ZIP. Team access denied.");
  }
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Saved",
    size,
    "bytes in 4 parts from",
    received,
    "ZIP bytes. Name conflict, accessible labels, focus, stop, reserved space, checked original, video playback, private storage, revoked access",
    ...(engine === "chromium" ? ["and CRC rejection"] : []),
    "passed.",
    ...(scans ? [scans, "accessibility checks"] : []),
  );
} catch (error) {
  console.error(step, errors.slice(0, 2));
  if (page && !page.isClosed()) {
    console.error((await page.locator("body").innerText()).slice(-520));
    if (process.env.FILES_CAPTURE_DIR)
      await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "zip-save-" + engine + "-error.png") });
  }
  throw error;
} finally {
  await browser.close();
}
