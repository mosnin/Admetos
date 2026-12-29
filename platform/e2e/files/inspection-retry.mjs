// Run with processor-config.mjs --scanner and no scanner-bridge.mjs.
// Only these generated fixtures can receive a synthetic verdict from this relay.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE || "chromium";
const owner = as("owner"),
  other = as("member");
const key = randomUUID().slice(0, 8);
const before = await owner.get("/usage");
assert.equal(before.maxFileBytes, 512 * 1024 ** 2);
const folder = await owner.post("/folders", { name: "Safety " + key, space: "private" });
const sources = [
  {
    name: "Survey " + key + ".bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.concat([Buffer.from(key), Buffer.alloc(8 * 1024 ** 2 + 51, 32)]),
  },
  { name: "Field report " + key + ".txt", mimeType: "text/plain", buffer: Buffer.from("Survey data " + key) },
  { name: "Extra " + key + ".txt", mimeType: "text/plain", buffer: Buffer.from("Discard " + key) },
];
const counts = [0, 0, 0];
const relay = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/scan") return res.writeHead(404).end();
  const parts = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.byteLength;
    if (length > 10 * 1024 ** 2) return res.writeHead(413).end();
    parts.push(chunk);
  }
  const body = Buffer.concat(parts);
  const i = sources.findIndex((s) => s.buffer.equals(body));
  if (i < 0 || Number(req.headers["x-files-length"]) !== body.length) return res.writeHead(422).end();
  counts[i]++;
  if (counts[i] !== 2 || i === 2) return res.writeHead(503).end();
  res
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ verdict: i === 1 ? "clean" : "blocked", bytes: body.length }));
});
relay.listen(8797, "127.0.0.1");
await once(relay, "listening");
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
let sends = 0;
const open = async (width = 1250) => {
  const page = await browser.newPage({ viewport: { width, height: 870 }, reducedMotion: "reduce" });
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  page.setDefaultTimeout(32000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (req) => {
    if (/\/uploads\/[^/]+\/parts\/[1-9]/.test(req.url())) sends++;
  });
  return page;
};
let page = await open();
const button = (name, p = page) => p.getByRole("button", { name, exact: true });
const snap = async (label) => {
  if (engine === "chromium" && label !== "error") {
    const area = page.locator(label === "tray" ? ".files-transfers" : label === "phone" ? ".files-recovery" : "dialog[open]").first();
    const violations = await area.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(violations, [], label);
  }
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "checks-" + engine + "-" + label + ".png") });
};
const transferred = async () => (await owner.get("/transfers")).items.filter((t) => t.name.includes(key));
const all = async () => (await owner.get("?folder=" + folder.id)).items;
try {
  await page.goto(origin + "/files?space=private&folder=" + folder.id);
  await page
    .getByText(/Up to 512 MiB per file/)
    .first()
    .waitFor();
  await page.getByLabel("Upload files", { exact: true }).setInputFiles(sources);
  await button("Continue with 3", page.getByRole("dialog", { name: "Before you upload" })).click();
  const tray = page.locator(".files-transfers");
  await tray
    .getByText(/3 safety checks needed/)
    .first()
    .waitFor();
  await snap("tray");
  assert.deepEqual(counts, [1, 1, 1]);
  assert.equal(sends, 4);
  const held = await transferred();
  assert.equal(held.length, 3);
  assert(held.every((t) => t.inspection.attempts === 1 && t.receivedBytes === t.bytes));
  assert.deepEqual(await all(), []);
  assert.deepEqual(
    (await other.get("/transfers")).items.filter((t) => t.name.includes(key)),
    [],
  );
  assert.deepEqual(
    (await owner.post("/actions", { op: "quarantine" })).items.filter((t) => t.name.includes(key)),
    [],
  );
  assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes + sources.reduce((n, f) => n + f.buffer.length, 0));
  await tray.getByRole("link", { name: "Review safety check" }).first().click();
  await page.getByRole("region", { name: "Unfinished uploads" }).waitFor();
  await tray.waitFor({ state: "hidden" });
  await page.close();
  page = await open(355);
  await page.goto(origin + "/files?view=storage");
  const region = page.getByRole("region", { name: "Unfinished uploads" });
  const reservation = region.getByRole("listitem").filter({ hasText: key });
  await reservation.last().waitFor();
  const remove = reservation.filter({ hasText: sources[2].name });
  await button("Discard", remove).click();
  await button("Discard upload", page.getByRole("dialog", { name: "Discard upload?" })).click();
  await remove.waitFor({ state: "hidden" });
  await snap("phone");
  assert.equal(await reservation.count(), 2);
  assert.equal(await reservation.locator("input[type=file]").count(), 0);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await button("Review 2 safety checks", region).click();
  let dialog = page.getByRole("dialog", { name: "Retry safety check?" });
  await dialog
    .getByText(/Only you can open/)
    .first()
    .waitFor();
  assert(await dialog.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  await snap("review");
  await button("Cancel", dialog).click();
  assert.deepEqual(counts, [1, 1, 1]);
  await page.setViewportSize({ width: 1240, height: 880 });
  await button("Review 2 safety checks", region).click();
  await button("Check and save 2 files", dialog).click();
  dialog = page.getByRole("dialog", { name: "Safety check results" });
  await dialog.getByText("Saved", { exact: true }).waitFor();
  await dialog.getByText(/Blocked by the scanner/).waitFor();
  await snap("results");
  assert.equal(sends, 4);
  assert.deepEqual(counts, [2, 2, 1]);
  assert.equal((await transferred()).length, 0);
  const [saved, ...others] = await all();
  assert.equal(others.length, 0);
  assert.equal(saved.name, sources[1].name);
  const after = await owner.get("/usage");
  assert.equal(after.reservedBytes, before.reservedBytes);
  assert.equal(after.bytes, before.bytes + sources[1].buffer.length);
  await other.request("/files/" + saved.id + "/content", undefined, 404);
  await dialog.getByRole("link", { name: "Open file" }).click();
  await page
    .locator(".files-stage")
    .getByText("Survey data " + key, { exact: true })
    .first()
    .waitFor();
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Sealed multipart upload, tray link, new session, 355 px review, discard, blocked item, approved item, safety receipt, storage and no part retransmission passed.",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-980));
  await snap("error");
  throw e;
} finally {
  await browser.close();
  relay.close();
  relay.closeAllConnections();
}
