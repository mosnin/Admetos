// Compare the displayed quota with real, deduplicated objects in the local store.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { origin, as, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const tag = randomUUID().slice(0, 6),
  MiB = 1024 * 1024;
const owner = as("owner"),
  member = as("member");
const before = await owner.get("/usage"),
  prior = await owner.get("/storage");
await member.request("/storage", undefined, 403);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [],
  ids = new Map();
const name = "Design archive " + tag + ".bin";
async function save(title, size, previous) {
  const data = Buffer.alloc(size, 9);
  data.write(tag);
  const result = await upload(title, data, {
    space: "private",
    ...(previous && { replace: previous.id, baseVersionId: previous.versionId }),
  });
  ids.set(result.id, false);
  return result;
}
let ticket, limit;
try {
  const old = await save(name, 3 * MiB);
  const active = await save(name, 5 * MiB, old);
  const copy = await owner.post("/items/" + active.id + "/copy", { space: "private", folder: null, versionId: active.versionId });
  ids.set(copy.id, false);
  const deleted = await save("First pass " + tag + ".bin", 2 * MiB);
  await owner.post("/items/" + deleted.id + "/trash");
  ids.set(deleted.id, true);
  ticket = await owner.post("/uploads", { name: "Next review " + tag + ".bin", bytes: 4 * MiB, space: "private" });
  const usage = await owner.get("/usage"),
    breakdown = await owner.get("/storage");
  assert.equal(usage.bytes, before.bytes + 10 * MiB);
  assert.equal(usage.reservedBytes, before.reservedBytes + 4 * MiB);
  for (const [key, added] of Object.entries({ current: 5, history: 3, trash: 2 }))
    assert.equal(breakdown[key], prior[key] + added * MiB, key);
  const available = MiB / 2,
    quota = usage.bytes + usage.reservedBytes + available;
  await owner.post("/quota", { bytes: quota, expected: before.quota });
  limit = quota;
  for (const person of ["owner", "member"]) {
    const manager = person === "owner";
    const page = await browser.newPage({
      reducedMotion: "reduce",
      extraHTTPHeaders: { "x-fixture-person": person },
      viewport: { width: 1400, height: 980 },
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(16000);
    if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
    const summary = page.locator("section.files-storage-summary");
    const meter = summary.getByRole("meter", { name: "Storage used and reserved" });
    const precise = summary.locator("details.files-meter-precise");
    let loads = 0,
      stale = manager;
    await page.route("**/api/drive/storage", async (route) => {
      loads++;
      if (!stale) return route.continue();
      await route.fulfill({ json: { ...breakdown, current: breakdown.current - 1 } });
    });
    await page.goto(origin + "/files?view=storage");
    if (manager) {
      const refresh = summary.getByRole("button", { name: "Refresh breakdown" });
      await refresh.waitFor();
      assert.equal(await meter.locator('[data-storage-part="saved"]').count(), 1);
      assert.equal(await meter.locator('[data-storage-part="current"]').count(), 0);
      stale = false;
      await refresh.click();
      await meter.locator('[data-storage-part="current"]').waitFor();
    }
    await summary.getByText("Running low", { exact: true }).waitFor();
    assert.match(await meter.getAttribute("aria-valuetext"), /used of .+ reserved, .+ available/);
    assert.ok(Math.abs(Number(await meter.getAttribute("aria-valuenow")) - 100 * (1 - available / quota)) < 0.001);
    const expectedParts = manager
      ? { current: breakdown.current, history: breakdown.history, trash: breakdown.trash }
      : { saved: usage.bytes };
    expectedParts.reserved = usage.reservedBytes;
    const segments = await meter
      .locator("[data-storage-part]")
      .evaluateAll((nodes) => Object.fromEntries(nodes.map((e) => [e.dataset.storagePart, parseFloat(e.style.width)])));
    assert.deepEqual(Object.keys(segments), Object.keys(expectedParts));
    for (const [key, bytes] of Object.entries(expectedParts)) assert.ok(Math.abs(segments[key] - (100 * bytes) / quota) < 0.001, key);
    await precise.locator("summary").click();
    const exact = await precise
      .locator("dl div")
      .evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.map((e) => [e.querySelector("dt").textContent, Number(e.querySelector("dd").textContent.replace(/\D/g, ""))]),
        ),
      );
    assert.deepEqual(exact, {
      "Storage limit": quota,
      Used: usage.bytes,
      ...(manager && { "Current files": breakdown.current, "Older versions": breakdown.history, Trash: breakdown.trash }),
      Reserved: usage.reservedBytes,
      Available: available,
    });
    for (const width of [1400, 770, 320]) {
      await page.setViewportSize({ width, height: 980 });
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await precise.scrollIntoViewIfNeeded();
      if (process.env.FILES_CAPTURE_DIR)
        await page.screenshot({
          path: process.env.FILES_CAPTURE_DIR + "/meter-" + engine + "-" + person + "-" + width + ".png",
          animations: "disabled",
        });
      assert.deepEqual(
        await summary.evaluate((root) =>
          [root, ...root.querySelectorAll(".files-meter-precise,.files-storage-categories,.files-meter-caption")]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
        ),
        [],
        person + " " + width,
      );
      if (engine === "chromium") {
        const violations = await summary.evaluate(async (el) =>
          (
            await axe.run(el, {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              resultTypes: ["violations"],
            })
          ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
        );
        assert.deepEqual(violations, [], person + " " + width);
      }
    }
    if (manager) assert.ok(loads >= 2);
    else {
      assert.equal(loads, 0);
      assert.equal(await page.getByText(name, { exact: true }).count(), 0);
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  if (limit) await owner.post("/quota", { bytes: before.quota, expected: limit });
  if (ticket) await owner.post("/uploads/" + ticket.handle + "/abort");
  for (const [id, trashed] of ids) {
    if (!trashed) await owner.post("/items/" + id + "/trash");
    await owner.post("/items/" + id + "/purge");
  }
}
const after = await owner.get("/usage");
for (const key of ["bytes", "reservedBytes", "quota"]) assert.equal(after[key], before[key], key);
console.log(engine, "quota segments, exact bytes, stale totals, shared copy, history, trash, member privacy and cleanup passed");
