// Chromium network emulation exercises native upload progress. The
// independent interrupted-transfer suite also covers Firefox and WebKit.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { as, origin } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const tag = randomUUID().slice(0, 7),
  owner = as("owner");
const folder = await owner.post("/folders", { name: "Field notes " + tag, space: "private" });
const bytes = 2 * 1024 * 1024;
const files = Array.from({ length: 4 }, (_, i) => ({
  name: ["Lake", "Forest", "Mountain", "Coast"][i] + " study " + tag + ".bin",
  mimeType: "application/octet-stream",
  buffer: Buffer.alloc(bytes, i + 20),
}));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1380, height: 875 }, reducedMotion: "reduce" });
page.setDefaultTimeout(24000);
const network = await page.context().newCDPSession(page);
const speed = async (uploadThroughput) =>
  network.send("Network.emulateNetworkConditions", { offline: false, downloadThroughput: -1, latency: 20, uploadThroughput });
const errors = [],
  parts = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (r.url().includes("/parts/")) parts.push(r.method());
});
await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
const tray = page.getByRole("complementary", { name: "Uploads" });
const btn = (name, el = tray) => el.getByRole("button", { name, exact: true });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/transfers-" + name + ".png" });
};
const check = async (name) => {
  await snap(name);
  assert(await tray.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= innerHeight));
  const violations = await tray.evaluate(async (el) => (await axe.run(el)).violations.map((v) => [v.id, v.nodes[0]?.failureSummary]));
  assert.deepEqual(violations, []);
};
let step = "start";
try {
  await page.goto(origin + "/files?space=private&folder=" + folder.id);
  await page.getByRole("heading", { name: folder.name, exact: true }).waitFor();
  await network.send("Network.enable");
  await speed(425 * 1024);
  await page.getByLabel("Upload files", { exact: true }).setInputFiles(files);
  step = "native progress";
  await tray
    .getByText(/\/s · .*left/)
    .first()
    .waitFor();
  const state = await tray
    .locator(".files-transfer-line")
    .first()
    .evaluate((el) => ({
      width: parseFloat(el.querySelector("span").style.width),
      confirmed: el.querySelector("progress").value,
    }));
  assert(state.width > 0 && state.width < 100);
  assert.equal(state.confirmed, 0);
  await check("sending");
  await page.setViewportSize({ width: 350, height: 760 });
  await btn("Pause all").click();
  step = "drain";
  await speed(-1);
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll(".files-transfers button")).filter((b) => b.textContent === "Resume").length === 4,
  );
  assert.equal(await tray.getByText("Ready to finish saving").count(), 2);
  await check("paused");
  assert.equal(parts.length, 2);
  step = "cancel review";
  await btn("Cancel all").click();
  await btn("Keep uploads").waitFor();
  assert(await btn("Keep uploads").evaluate((button) => document.activeElement === button));
  await check("confirm");
  await page.keyboard.press("Escape");
  await btn("Keep uploads").waitFor({ state: "hidden" });
  assert(await btn("Cancel all").evaluate((button) => document.activeElement === button));
  step = "resume";
  await btn("Resume all").click();
  await tray.getByText("4 files uploaded", { exact: true }).waitFor();
  await check("complete");
  assert.equal(parts.length, 4);
  const listing = (await owner.get("?folder=" + folder.id)).items;
  assert.equal(listing.length, 4);
  for (const f of files) {
    const file = listing.find((item) => item.name === f.name);
    assert.ok(file);
    const data = await (await owner.request("/files/" + file.id + "/content")).arrayBuffer();
    assert(Buffer.from(data).equals(f.buffer));
  }
  await btn("Clear").click();
  await tray.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log(
    "Network speed, native in-flight bytes separate from acknowledged storage, batch pause, cancel review, resume, four byte comparisons and four accessibility scans passed.",
  );
} catch (e) {
  console.error(step, parts, errors, (await tray.allTextContents()).join(" ").slice(0, 520));
  await snap("error");
  throw e;
} finally {
  await browser.close();
}
