import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { documents, zip } from "./fixtures.mjs";
const requireWeb = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } = await import(requireWeb.resolve("@zip.js/zip.js/index-native.js"));
const owner = as("owner"),
  member = as("member");
const tag = randomUUID().slice(0, 7);
const original = (await documents())["Project.pdf"];
const file = await upload("Fieldwork agreement " + tag + ".pdf", original, { space: "private", mediaType: "application/pdf" });
const share = (await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" })).share.id;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
const session = async (person) => {
  const page = await browser.newPage({
    viewport: { width: 1420, height: 982 },
    extraHTTPHeaders: { "x-fixture-person": person },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(13500);
  page.on("pageerror", (e) => errors.push(e.message));
  return page;
};
const a = await session("owner"),
  b = await session("member");
const button = (p, name) => p.getByRole("button", { name, exact: true });
const click = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR) console.log(name);
  await button(p, name).click();
};
const shot = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ animations: "disabled", path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const url = origin + "/files?details=1&item=" + encodeURIComponent(file.urn);
const queue = origin + "/files?view=inbox&activity=records";
const send = async (mode, body) => {
  await click(a, mode);
  const dialog = a.locator(".files-record-form");
  await dialog.getByRole("checkbox", { name: /Lena/ }).check();
  await dialog.getByLabel(/Message/).fill(body);
  await shot(a, "request-" + (mode === "Request reading" ? "ack" : "sign"));
  await click(a, "Send request");
  await dialog.waitFor({ state: "detached" });
  await a.locator(".files-record-row").getByText(body).waitFor();
};
const report = () => owner.post("/actions", { op: "documentRecords", id: file.id });
const item = (p) => p.locator(".files-record-list li").filter({ hasText: tag });
try {
  await a.goto(url);
  await a.locator(".files-record-toggle").click();
  await send("Request reading", "Read before attending.");
  await b.goto(queue);
  await item(b).waitFor();
  await item(b).getByRole("link").click();
  await click(b, "Confirm reading");
  const form = b.locator(".files-record-form");
  await form.getByRole("checkbox").waitFor();
  assert.equal(await button(b, "I’ve read it").isEnabled(), false);
  await form.getByRole("checkbox").check();
  await shot(b, "response-read");
  await click(b, "I’ve read it");
  await b.getByText("Reading confirmed.").waitFor();
  assert.equal((await report()).items[0].state, "completed");
  await send("Request signatures", "Please review both pages.");
  await b.setViewportSize({ width: 386, height: 834 });
  await b.goto(queue);
  await item(b).waitFor();
  await shot(b, "signature-inbox");
  await item(b).getByRole("link").click();
  await click(b, "Review and sign");
  await form.getByText("Original PDF verified").waitFor();
  assert.equal(await button(b, "Sign PDF").isEnabled(), false);
  await form.getByLabel("Type your full name").fill("Lena Field");
  await form.getByRole("checkbox").check();
  await shot(b, "signature-mobile");
  await click(b, "Sign PDF");
  await b.getByText("Signature recorded for this PDF.").waitFor();
  const current = (await report()).items[0];
  assert.equal(current.state, "completed");
  assert.equal(current.sha256, createHash("sha256").update(original).digest("hex"));
  await a.reload();
  await a.locator(".files-record-toggle").click();
  await a.getByText("Signed record", { exact: true }).click();
  const [download] = await Promise.all([a.waitForEvent("download"), click(a, "Download signed ZIP")]);
  const archive = await readFile(await download.path());
  const reader = new ZipReader(new Uint8ArrayReader(archive), { checkCrc32: true, useWebWorkers: false });
  const parts = new Map();
  for (const entry of await reader.getEntries()) parts.set(entry.filename, await entry.getData(new Uint8ArrayWriter()));
  await reader.close();
  assert.equal(parts.size, 2);
  assert.deepEqual(Buffer.from(parts.get("Original.pdf")), Buffer.from(original));
  const certificate = JSON.parse(new TextDecoder().decode(parts.get("Consent.json")));
  assert.equal(certificate.signatures[0].typedName, "Lena Field");
  assert.equal(certificate.signatures[0].verifiedEmail, "lena@example.test");
  const verify = (data) =>
    a.locator('[aria-label="Choose signed ZIP"]').setInputFiles({ name: "Signed.zip", mimeType: "application/zip", buffer: Buffer.from(data) });
  await verify(archive);
  await a.getByText(/Verified\. The PDF/).waitFor();
  await shot(a, "signature-record");
  await verify(await zip({ "Original.pdf": original, "Consent.json": "changed" }));
  await a.getByText(/doesn’t match this signed record/).waitFor();
  await owner.post("/shares/" + share + "/revoke");
  await member.request("/actions", { op: "exportRecord", id: file.id, version: file.versionId, record: current.id }, 404);
  assert.deepEqual(errors, []);
  console.log(
    "Required reading, explicit PDF consent on mobile, unchanged original, signed ZIP verification, changed evidence rejection and revoke passed",
  );
} catch (e) {
  for (const [p, n] of [
    [a, "owner"],
    [b, "member"],
  ]) {
    console.error(n, (await p.locator("body").innerText()).slice(-940));
    await shot(p, "records-failed-" + n);
  }
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
