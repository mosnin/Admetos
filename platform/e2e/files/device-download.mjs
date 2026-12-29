// Two real Chromium processes using one disposable test profile. Replace
// the native dialogs with test handles. No app storage survives via JS.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const name = "Field recording " + randomUUID().slice(0, 7) + ".bin";
const part = 8 * 1024 ** 2;
const contents = Buffer.alloc(2 * part + 637);
contents.write(name);
contents.write("Field recording · second block", part);
contents.write("Field recording · final block", part * 2);
const sha = createHash("sha256").update(contents).digest("hex");
const file = await upload(name, contents, { space: "private" });
const url = origin + "/files?item=" + encodeURIComponent(file.urn) + "&details=1";
const match = (url) => url.pathname.endsWith("/files/" + file.id + "/content") && url.searchParams.get("download") === "1";
const final = "bytes=" + 2 * part + "-" + (contents.length - 1);
const profile = await mkdtemp(join(tmpdir(), "files-device-download-"));
const requests = [],
  errors = [],
  ranges = [];
let context,
  page,
  modal,
  stage = "open",
  maps = 0,
  folder;
const launch = async (member = false) => {
  await context?.close();
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    viewport: { width: 1250, height: 920 },
    reducedMotion: "reduce",
    extraHTTPHeaders: member ? { "x-fixture-person": "member" } : {},
  });
  page = context.pages()[0];
  page.setDefaultTimeout(35000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (match(u)) {
      ranges.push(r.headers().range);
      assert.equal(u.searchParams.get("v"), file.versionId);
      assert.equal(u.searchParams.get("offline"), "1");
    }
    requests.push(r.url() + " " + (r.postData() ?? ""));
    if (u.pathname === "/api/drive/actions" && r.postDataJSON()?.includeParts) maps++;
  });
  await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await page.addInitScript(() => {
    window.showDirectoryPicker = async ({ mode }) => {
      if (window.denied) throw new DOMException("Managed directory", "NotAllowedError");
      if (mode !== "readwrite") throw Error();
      const root = await navigator.storage.getDirectory();
      const chosen = await root.getDirectoryHandle("private-device-folder", { create: true });
      return window.selected ? chosen.getDirectoryHandle(window.selected) : chosen;
    };
    window.showSaveFilePicker = async () => {
      if (window.denied) throw new DOMException("Managed file", "SecurityError");
      const root = await navigator.storage.getDirectory();
      return (window.handle = await root.getFileHandle("device-only-" + crypto.randomUUID() + ".bin", { create: true }));
    };
  });
  await page.goto(url);
  await button("Verify file").click();
  modal = page.getByRole("dialog", { name: "Verify file" });
  await button("Download and verify").waitFor();
};
const button = (label) => page.getByRole("button", { name: label, exact: true });
const choose = async (selected) => {
  const details = modal.locator("details.files-progress-choice");
  await details.locator("summary").click();
  await page.evaluate((value) => {
    window.selected = value;
  }, selected);
  await button("Choose progress folder").click();
};
const attach = async (selected) => {
  await choose(selected);
  await button("Use this tab only").waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Download and verify");
  const id = await modal.locator(".files-progress-choice strong").innerText();
  assert.match(id, /^Admetos download [a-f0-9]{16}$/);
  return id;
};
const save = () => button("Download and verify").click();
const output = async () =>
  page.evaluate(async () => {
    const f = await window.handle.getFile();
    if (!f.size) return "";
    const digest = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
    return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, "0")).join("");
  });
const inspect = async (state) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "parts-" + state + ".png"), animations: "disabled" });
  const results = await modal.evaluate(async (root) => {
    const found = await axe.run(root, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return {
      overflow: root.scrollWidth > root.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      errors: found.violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    };
  });
  assert.deepEqual(results, { overflow: false, errors: [] }, state);
};
const scan = async () =>
  page.evaluate(async (folder) => {
    const root = await navigator.storage.getDirectory();
    const parent = await root.getDirectoryHandle("private-device-folder");
    const dir = await parent.getDirectoryHandle(folder);
    const result = [];
    for await (const current of dir.values()) {
      const file = await current.getFile();
      const prefix = await file.slice(0, 64).text();
      result.push([current.name, file.size, prefix.includes("Field recording")]);
    }
    return result.sort();
  }, folder);
const entry = (i, bytes) => ["part-000" + i + ".admetos-part", bytes + 28, false];
try {
  await launch();
  assert.equal(maps, 0);
  stage = "managed policy";
  await page.evaluate(() => {
    window.denied = true;
  });
  await choose();
  await modal.getByText(/This browser blocked folder access/).waitFor();
  await save();
  await modal.getByText(/This browser blocked the save picker/).waitFor();
  await inspect("restricted");
  const fallback = new URL(await modal.getByRole("link", { name: "Download v1" }).getAttribute("href"), origin);
  assert(match(fallback));
  assert.equal(fallback.searchParams.get("v"), file.versionId);
  assert.equal(maps, 0);
  assert.deepEqual(ranges, []);
  await button("Done").click();
  await page.evaluate(() => {
    window.denied = false;
  });
  await button("Verify file").click();
  stage = "selection";
  folder = await attach();
  assert.equal(maps, 0);
  await inspect("selected");
  stage = "interruption";
  await page.route(match, async (route) => {
    if (route.request().headers().range === final) return route.fulfill({ status: 503, body: "Unavailable" });
    await route.continue();
  });
  await save();
  await modal.getByText(/Connection interrupted/).waitFor();
  assert.equal(maps, 1);
  assert.equal(await output(), "");
  assert.deepEqual(await scan(), [entry(1, part), entry(2, part)]);
  await page.setViewportSize({ width: 320, height: 680 });
  await inspect("interrupted");
  stage = "restart";
  ranges.length = 0;
  await launch();
  assert.equal(await attach(folder), folder);
  await save();
  await modal.getByText(/Saved and verified a copy of v1/).waitFor();
  assert.match(await modal.innerText(), /Reused 16 MiB from this device/);
  assert.equal(await output(), sha);
  assert.equal(maps, 2);
  assert.deepEqual(ranges, [final]);
  assert.deepEqual(await scan(), [entry(1, part), entry(2, part), entry(3, 637)]);
  await inspect("resumed");
  stage = "complete";
  ranges.length = 0;
  await save();
  await modal.getByText(/Saved and verified a copy of v1/).waitFor();
  assert.deepEqual(ranges, []);
  assert.equal(await output(), sha);
  assert.equal(maps, 3);

  stage = "damaged";
  await page.evaluate(async (folder) => {
    const root = await navigator.storage.getDirectory();
    const dir = await (await root.getDirectoryHandle("private-device-folder")).getDirectoryHandle(folder);
    const part = await dir.getFileHandle("part-0002.admetos-part");
    const bad = new Uint8Array(await (await part.getFile()).arrayBuffer());
    bad[bad.length - 1] ^= 1;
    const writer = await part.createWritable();
    await writer.write(bad);
    await writer.close();
    window.damaged = await (await part.getFile()).arrayBuffer();
  }, folder);
  ranges.length = 0;
  await save();
  await modal.getByText(/Saved and verified a copy of v1/).waitFor();
  assert.equal(await output(), sha);
  assert.deepEqual(ranges, ["bytes=" + part + "-" + (part * 2 - 1)]);
  await modal.getByText(/Files downloaded damaged or unavailable parts again/).waitFor();
  assert(
    await page.evaluate(async (folder) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle("private-device-folder")).getDirectoryHandle(folder);
      const bytes = new Uint8Array(await (await (await dir.getFileHandle("part-0002.admetos-part")).getFile()).arrayBuffer());
      const old = new Uint8Array(window.damaged);
      return old.length === bytes.length && bytes.every((b, i) => old[i] === b);
    }, folder),
  );
  stage = "member";
  const owner = as("owner");
  const grant = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await launch(true);
  await choose(folder);
  await modal.getByText(/This folder belongs to a different download/).waitFor();
  await page.evaluate(() => {
    window.selected = undefined;
  });
  await button("Choose progress folder").click();
  await button("Use this tab only").waitFor();
  assert.notEqual(await modal.locator(".files-progress-choice strong").innerText(), folder);
  assert(!requests.some((value) => /device-only-|private-device-folder|admetos-part|progressKey|Admetos download /.test(value)));
  await owner.post("/shares/" + grant.share.id + "/revoke");
  ranges.length = 0;
  await save();
  await modal.getByText(/version or your access changed/).waitFor();
  assert.equal(await output(), "");
  assert.deepEqual(ranges, []);
  assert.deepEqual(errors, []);
  console.log(
    "Three Chromium launches, restricted picker fallback, encrypted device progress, 16 MiB reused, only 637 B requested after restart, no reads for complete set, damaged part refetched and left untouched on disk, reader isolation, revocation and four accessibility states passed.",
  );
} catch (e) {
  console.error(stage, ranges, errors, (await modal?.innerText().catch(() => ""))?.slice(-690));
  if (process.env.FILES_CAPTURE_DIR && page)
    await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "parts-problem.png") }).catch(() => {});
  throw e;
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
