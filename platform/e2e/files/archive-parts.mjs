import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createRequire } from "node:module";
import { as, upload, origin } from "./local-client.mjs";
const requireWeb = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { ZipReader, Uint8ArrayReader, TextWriter } = await import(requireWeb.resolve("@zip.js/zip.js/index-native.js"));
const owner = as("owner"),
  tag = randomUUID().slice(0, 6),
  name = "Station archive " + tag;
const folder = await owner.post("/folders", { space: "private", name });
for (let first = 0; first < 80; first += 5) {
  await Promise.all(
    Array.from({ length: 5 }, (_, n) => owner.post("/folders", { space: "private", parent: folder.id, name: "Empty " + (first + n + 1) })),
  );
}
const files = await Promise.all(
  ["Note", "Photograph"].map((n) => upload(n + ".txt", Buffer.from(n + " " + tag), { space: "private", folder: folder.id })),
);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1330, height: 890 }, reducedMotion: "reduce" });
page.setDefaultTimeout(18000);
const btn = (name) => page.getByRole("button", { name, exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const get = async (target) => {
  const [download] = await Promise.all([page.waitForEvent("download"), target.click()]);
  return { name: download.suggestedFilename(), data: await readFile(await download.path()) };
};
try {
  await page.goto(origin + "/files?space=private&q=" + encodeURIComponent(tag));
  await btn("Actions for " + name).click();
  await page.getByRole("menuitem", { name: "Download as ZIP" }).click();
  const panel = page.getByRole("dialog", { name: "Prepare download" });
  await panel.getByText(/2 ZIP parts/).waitFor();
  await snap("archive-parts");
  const manifest = JSON.parse((await get(btn("Save manifest"))).data.toString());
  assert.equal(manifest.entries.length, 83);
  assert.ok(!JSON.stringify(manifest).includes("fil_"));
  const read = async (n) => {
    const result = await get(panel.getByRole("link", { name: "Download part " + n }));
    assert.equal(result.name, "Files-00" + n + ".zip");
    const zip = new ZipReader(new Uint8ArrayReader(result.data), { useWebWorkers: false });
    const content = new Map();
    try {
      for (const e of await zip.getEntries())
        content.set(e.filename, e.directory ? "" : await e.getData(new TextWriter(), { checkSignature: true }));
    } finally {
      await zip.close();
    }
    return content;
  };
  const a = await read(1);
  assert.equal(JSON.parse(a.get("Files manifest 1.json")).entries.length, 80);
  await upload(files[0].name, Buffer.from("Replaced"), { space: "private", replace: files[0].id, baseVersionId: files[0].versionId });
  const b = await read(2);
  assert.equal(JSON.parse(b.get("Files manifest 2.json")).omitted, 1);
  const all = new Map([...a, ...b]);
  for (let i = 1; i <= 80; i++) assert.ok(all.has(name + "/Empty " + i + "/"));
  assert(!all.has(name + "/Note.txt"));
  assert.equal(all.get(name + "/Photograph.txt"), "Photograph " + tag);
  await panel.getByText(/2 of 2 ZIP downloads started/).waitFor();
  console.log(
    "Archive plan, two authenticated ZIPs read with independent CRC checks, 80 empty folders, pinned bytes and changed-entry omission passed",
  );
} catch (error) {
  await snap("error-parts");
  console.error((await page.locator("body").innerText()).slice(-800));
  throw error;
} finally {
  await browser.close();
}
