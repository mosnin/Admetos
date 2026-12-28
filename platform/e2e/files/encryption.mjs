// Synthetic identities are created for this run only, discarded on exit.
// Set FILES_AGE_DIR to the directory containing official age and age-keygen
// binaries for the independent interoperability check.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const bin = process.env.FILES_AGE_DIR;
const dir = await mkdtemp(join(tmpdir(), "age-files-"));
const n = randomUUID().slice(0, 8);
const hidden = "synthetic plaintext " + randomUUID(),
  original = "Private original " + n + ".txt";
const secret = [hidden, original, "AGE-SECRET-KEY-"];
const local = { name: original, mimeType: "text/plain", buffer: Buffer.from(hidden) };
const owner = as("personal"),
  name = "Private " + n + ".age";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({
  viewport: { width: 1320, height: 930 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-fixture-person": "personal" },
});
page.setDefaultTimeout(20000);
const modal = page.locator("dialog.t-modal:has(.files-age)");
const button = (label) => modal.getByRole("button", { name: label, exact: true });
const click = (label) => button(label).click();
const field = (label) => modal.getByLabel(label, { exact: true });
const attach = (label, data) => field(label).setInputFiles(data);
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, name + ".png") });
};
const hash = (data) => createHash("sha256").update(data).digest("hex");
let leaks = 0,
  uploads = 0,
  isolated = 0;
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  const body = r.postDataBuffer() ?? Buffer.alloc(0);
  if (secret.some((v) => body.includes(v) || r.url().includes(encodeURIComponent(v)))) leaks++;
  if (r.method() === "POST" && new URL(r.url()).pathname === "/api/drive/uploads") uploads++;
});
page.on("response", (r) => {
  if (r.url().includes("/api/drive/calculation/age.worker-") && r.headers()["content-security-policy"]?.includes("connect-src 'none'"))
    isolated++;
});
async function fresh() {
  await page.goto(origin + "/files");
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Encrypted file", exact: true }).click();
  await field("File to encrypt").waitFor();
}
async function download(label, target) {
  const wait = page.waitForEvent("download");
  await click(label);
  const file = await wait;
  await file.saveAs(join(dir, target));
  return join(dir, target);
}
async function key(name) {
  await click("Create a key");
  const path = await download("Download private key", name);
  const text = await readFile(path, "utf8");
  const value = text.split(/\r?\n/).find((v) => v.startsWith("AGE-SECRET-KEY-"));
  assert.ok(!!value);
  secret.push(value);
  return path;
}
async function review(fileName) {
  await field("Visible filename").fill(fileName);
  await click("Review copy");
  const save = button("Upload encrypted copy");
  await save.waitFor();
  assert.ok(await save.isDisabled());
  await modal.getByRole("checkbox", { name: /checked the keys/ }).check();
}
async function publish() {
  await click("Upload encrypted copy");
  const href = await modal.getByRole("link", { name: "Open in Files", exact: true }).getAttribute("href");
  const id = new URL(href, origin).searchParams.get("item").split(":").at(-1);
  const { item } = await owner.get("/files/" + id);
  const bytes = Buffer.from(await (await owner.request("/files/" + id + "/content?v=" + item.versionId + "&download=1")).arrayBuffer());
  assert.equal(item.mediaType, "application/x-age");
  assert.ok(bytes.subarray(0, 22).equals(Buffer.from("age-encryption.org/v1\n")));
  assert.ok(!secret.some((v) => bytes.includes(v)));
  await click("Done");
  return { href, id, bytes, item };
}
const open = async (target) => {
  await page.goto(new URL(target.href, origin).href);
  await page.getByRole("button", { name: "Open with key", exact: true }).click();
  await field("Private key for this file").waitFor();
};
try {
  await fresh();
  await attach("File to encrypt", local);
  const first = await key("one.key");
  await attach("Verify saved key", first);
  await modal.getByText("Key verified on this device").waitFor();
  const publicOne = await readFile(await download("Save public recipient", "public.txt"), "utf8");
  let backup;
  if (bin) {
    const cli = join(bin, "age-keygen");
    assert.equal(hash(execFileSync(cli, ["-y", first])), hash(publicOne));
    backup = join(dir, "recovery.key");
    execFileSync(cli, ["-o", backup], { stdio: "pipe" });
    const second = execFileSync(cli, ["-y", backup], { encoding: "utf8" });
    await modal.getByRole("checkbox", { name: /second key/ }).check();
    await field("Recovery public key").fill(second);
  }
  await review(name);
  assert.equal(uploads, 0);
  assert.equal(leaks, 0);
  await snap("encrypted-review");
  const saved = await publish();
  assert.equal(saved.item.name, name);
  assert.equal(uploads, 1);
  if (bin) {
    const cli = join(bin, "age");
    for (const key of [backup, first]) {
      const data = execFileSync(cli, ["-d", "-i", key], { input: saved.bytes });
      assert.ok(data.equals(local.buffer));
    }
  }
  console.log("Verified local key and saved encrypted original");
  await page.setViewportSize({ width: 390, height: 844 });
  await open(saved);
  await attach("Private key for this file", first);
  await click("Preview locally");
  await modal.getByText(hidden, { exact: true }).waitFor();
  assert.equal(await modal.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  const clear = await readFile(await download("Download decrypted file", "clear.txt"));
  assert.ok(clear.equals(local.buffer));
  await click("Close preview");
  await page.getByRole("button", { name: "Open with key", exact: true }).click();
  await click("Change recipients");
  await attach("Private key for this file", first);
  const next = await key("two.key");
  await attach("Verify saved key", first);
  await modal.getByRole("alert").filter({ hasText: "different identity" }).waitFor();
  await attach("Verify saved key", next);
  await modal.getByText("Key verified on this device").waitFor();
  await review("Changed " + n + ".age");
  assert.equal(await modal.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  await snap("encrypted-phone");
  const rotated = await publish();
  assert.notEqual(rotated.id, saved.id);
  assert.equal((await owner.get("/files/" + saved.id)).item.versionId, saved.item.versionId);
  await open(rotated);
  await attach("Private key for this file", first);
  await click("Preview locally");
  await modal.getByRole("alert").filter({ hasText: "Couldn’t verify" }).waitFor();
  await attach("Private key for this file", next);
  await click("Preview locally");
  await modal.getByText(hidden, { exact: true }).waitFor();
  await click("Close preview");
  console.log("Verified new recipient and retained prior version");
  await page.setViewportSize({ width: 1330, height: 910 });
  if (bin) {
    const encrypted = execFileSync(join(bin, "age"), ["--armor", "-R", join(dir, "public.txt")], { input: local.buffer });
    await fresh();
    await click("Open from device");
    await attach("Encrypted file on device", { name: "device.age", mimeType: "application/octet-stream", buffer: encrypted });
    await attach("Private key for this file", first);
    await click("Preview locally");
    await modal.getByText(hidden, { exact: true }).waitFor();
    await click("Close preview");
    console.log("Verified official age recipients, CLI recovery and armored local file");
  }
  await fresh();
  const large = Buffer.alloc(9 * 1024 ** 2 + 99, 123);
  local.buffer.copy(large, 56);
  await attach("File to encrypt", { ...local, buffer: large });
  await click("Use my key");
  await attach("Select your private key", first);
  await review("Large " + n + ".age");
  const big = await publish();
  assert.equal(uploads, 3);
  if (bin) {
    const clear = execFileSync(join(bin, "age"), ["-d", "-i", first], { input: big.bytes, maxBuffer: 12 * 1024 ** 2 });
    assert.equal(hash(clear), hash(large));
  }
  // Replace only the chooser. Use Chromium's actual transactional file writer.
  await page.addInitScript(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle("opened.bin", { create: true });
  });
  await open(big);
  await attach("Private key for this file", first);
  await click("Save decrypted file");
  await modal.getByText(/Saved on this device/).waitFor();
  const digest = await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory(),
      file = await (await dir.getFileHandle("opened.bin")).getFile();
    const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    await dir.removeEntry("opened.bin");
    return [...new Uint8Array(hash)].map((x) => x.toString(16).padStart(2, "0")).join("");
  });
  assert.equal(digest, hash(large));
  await click("Done");
  // A damaged final block must leave the existing disk file untouched.
  await page.evaluate(async () => {
    const f = await (await navigator.storage.getDirectory()).getFileHandle("opened.bin", { create: true });
    const w = await f.createWritable();
    await w.write("keep this");
    await w.close();
  });
  await fresh();
  await click("Open from device");
  await attach("Encrypted file on device", { name: "truncated.age", mimeType: "application/octet-stream", buffer: big.bytes.subarray(0, -1) });
  await attach("Private key for this file", first);
  await click("Save decrypted file");
  await modal.getByRole("alert").filter({ hasText: "Couldn’t verify" }).waitFor();
  assert.equal(
    await page.evaluate(async () => {
      const d = await navigator.storage.getDirectory(),
        f = await (await d.getFileHandle("opened.bin")).getFile();
      const marker = await f.text();
      await d.removeEntry("opened.bin");
      return marker === "keep this";
    }),
    true,
  );
  await click("Cancel");
  const cloud = await upload(
    "Work " + n + ".txt",
    Buffer.from("An existing original in Files"),
    { mediaType: "text/plain", space: "workspace" },
    owner,
  );
  await page.goto(origin + "/files?workspace=org_personal&item=" + encodeURIComponent(cloud.urn));
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Make encrypted copy", exact: true }).click();
  await click("Public recipient");
  await field("Recipient public key").fill(publicOne);
  await review("Cloud " + n + ".age");
  const copy = await publish();
  assert.notEqual(copy.id, cloud.id);
  assert.equal((await owner.get("/files/" + cloud.id)).item.versionId, cloud.versionId);
  assert.equal(uploads, 4);
  await page.goto(origin + "/files");
  await page.locator('input[aria-label="Upload files"]').first().setInputFiles(first);
  await page.getByText(/looks like a private age key/).waitFor();
  assert.equal(uploads, 4);
  assert.equal(leaks, 0);
  assert.ok(isolated > 0);
  assert.deepEqual(errors, []);
  assert.equal(await page.evaluate((list) => list.some((v) => JSON.stringify([sessionStorage, localStorage]).includes(v)), secret), false);
  console.log(
    "Files age key verification, anonymous filename, local preview, independent recipients, rotation, isolation, no key or cleartext requests, multipart and device download passed",
  );
} catch (e) {
  await snap("encrypted-error");
  console.error(
    (await modal.locator("[role=alert]").allTextContents()).join(" "),
    errors.map((s) => s.slice(0, 125)),
  );
  throw e;
} finally {
  await browser.close();
  await rm(dir, { recursive: true, force: true });
}
