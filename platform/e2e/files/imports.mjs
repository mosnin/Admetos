import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { randomUUID, createHash } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const requireWeb = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { ZipWriter, Uint8ArrayWriter, TextReader } = await import(requireWeb.resolve("@zip.js/zip.js/index-native.js"));
const tag = randomUUID().slice(0, 8);
const partSize = 8 * 1024 * 1024;
const source = "A ledger to migrate " + tag + "\n" + "p".repeat(partSize);
const hash = createHash("sha256").update(source).digest("hex");
const owner = as("owner"),
  member = as("member");
const match = "Already in Files " + tag;
await upload("Previously uploaded.txt", Buffer.from(match), { space: "private" });
const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
const add = async (path, text) => zip.add("Takeout/Drive/" + path, new TextReader(text), { level: 0 });
await zip.add("Takeout/Calendar/private.ics", new TextReader("outside"));
await zip.add("Takeout/Drive/Empty/", undefined, { directory: true });
await add("Records/Ledger.txt", source);
await add("Records/Ledger.txt.metadata.json", JSON.stringify({ id: "local-ledger", sha256Checksum: hash }));
await add("Records/ledger.TXT", "Another ledger " + tag);
await add("Empty/Link.gshortcut", JSON.stringify({ targetId: "local-ledger" }));
await add("Missing.gshortcut", JSON.stringify({ targetId: "not-local", url: "https://example.invalid" }));
await add("Document.gdoc", JSON.stringify({ url: "https://example.invalid" }));
await add("Personal.csv", match);
await add("Other.txt", "Another person's file");
await add(
  "Other.txt.metadata.json",
  JSON.stringify({ id: "foreign-claim", ownerEmail: "outside@example.test", permissions: [{ type: "anyone" }] }),
);
await add("Checksum.txt", "different");
await add("Checksum.txt.metadata.json", JSON.stringify({ sha256Checksum: hash }));
await add("Notes/川.txt", "京都の夜 " + tag);
const archive = Buffer.from(await zip.close());
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({
  viewport: { width: 1366, height: 940 },
  extraHTTPHeaders: { "x-fixture-person": "owner" },
  reducedMotion: "reduce",
});
page.setDefaultTimeout(15000);
const errors = [],
  remote = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.route("**/*", (route) => {
  const req = new URL(route.request().url());
  if (req.protocol !== "blob:" && req.origin !== origin) {
    remote.push(req.host);
    return route.abort();
  }
  return route.continue();
});
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const modal = (name) => page.getByRole("dialog", { name, exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/import-" + name + ".png", animations: "disabled" });
};
const begin = async () => {
  await page.goto(origin + "/files?space=workspace");
  await click("New");
  await page.getByRole("menuitem", { name: "Import from Drive" }).click();
  await modal("Import from Drive").waitFor();
};
try {
  const before = await owner.get("/usage");
  await begin();
  await snap("source");
  await page.getByLabel("Choose Takeout ZIPs").setInputFiles({ name: "Takeout.zip", mimeType: "application/zip", buffer: archive });
  const review = modal("Review import");
  await review.getByText("Already in Files", { exact: true }).waitFor();
  await review.getByText("Source checksum mismatch").waitFor();
  await review.getByText("Different owner", { exact: true }).waitFor();
  await review.getByText(/Renamed to Records\/ledger/).waitFor();
  await review.getByLabel(/Skip files with matching content/).check();
  await review.getByLabel("New private folder").fill("Archive " + tag);
  const dry = await owner.get("/usage");
  assert.equal(dry.bytes, before.bytes);
  assert.equal(dry.reservedBytes, before.reservedBytes);
  await snap("review");
  const waiting = Promise.withResolvers(),
    resume = Promise.withResolvers();
  await page.route(
    "**/api/drive/uploads",
    async (route) => {
      waiting.resolve();
      await resume.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await click("Start import");
  await Promise.race([
    waiting.promise,
    page.waitForTimeout(12000).then(() => {
      throw new Error("No upload reservation");
    }),
  ]);
  await page.keyboard.press("Escape");
  resume.resolve();
  await modal("Import paused").waitFor();
  await click("Cancel");
  await click("Keep open");
  assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes);
  await click("Resume import");
  const done = modal("Import report");
  await done.getByText(/1 shortcut added/).waitFor();
  await done.getByText("3 / 3", { exact: true }).waitFor();
  await snap("result");
  const [download] = await Promise.all([page.waitForEvent("download"), click("Download report")]);
  const buffer = await readFile(await download.path());
  const report = JSON.parse(buffer.toString());
  assert.equal(report.otherProductsSkipped, 1);
  assert.equal(report.rows.filter((r) => r.state === "verified" && r.kind === "file").length, 3);
  assert.equal(report.rows.filter((r) => r.state === "linked").length, 1);
  assert.ok(!buffer.includes(Buffer.from("outside@example.test")));
  assert.ok(!buffer.includes(Buffer.from("private.ics")));
  const ledger = report.rows.find((r) => r.source === "Records/Ledger.txt").receipt;
  assert.equal(report.rows.find((r) => r.source === "Records/Ledger.txt").sha256, hash);
  assert.equal(
    ledger.sha256,
    createHash("sha256")
      .update(createHash("sha256").update(source.slice(0, partSize)).digest())
      .update(createHash("sha256").update(source.slice(partSize)).digest())
      .digest("hex"),
  );
  const url = "/files/" + ledger.id + "/content?v=" + ledger.version;
  assert.equal(await (await owner.request(url)).text(), source);
  await member.request(url, undefined, 404);
  const link = report.folders.find((r) => r.path === "Empty").receipt;
  const shortcuts = await owner.post("/actions", { op: "shortcuts", location: link.id });
  assert.equal(shortcuts[0].target.id, ledger.id);
  await click("Open folder");
  await page.getByText("Records", { exact: true }).first().waitFor();
  await owner.post("/items/" + ledger.id + "/rename", { name: "Changed.txt" });
  await page.setViewportSize({ width: 390, height: 844 });
  await begin();
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), click("Verify a previous import report")]);
  await picker.setFiles({ name: "report.json", mimeType: "application/json", buffer });
  const check = modal("Verify import report");
  await check.getByText("Changed", { exact: true }).waitFor();
  await check.getByText("6 of 7 saved entries verified", { exact: true }).waitFor();
  assert.ok(await check.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await snap("recheck");
  assert.deepEqual(remote, []);
  assert.deepEqual(errors, []);
  console.log(
    "Takeout dry run, pause and resume, content duplicates, owner hints, local shortcuts, rejection, Unicode paths, verified private bytes and mobile report recheck passed",
  );
} catch (e) {
  await snap("fail");
  console.error(errors, remote);
  throw e;
} finally {
  await browser.close();
}
