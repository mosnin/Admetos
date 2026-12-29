import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner");
const root = await owner.post("/folders", { name: "Collections " + randomUUID().slice(0, 6), space: "private" });
const add = (i) => owner.post("/folders", { parent: root.id, space: "private", name: "Roll " + String(i + 1).padStart(2, "0") });
for (let n = 0; n < 32; n += 4) await Promise.all(Array.from({ length: 4 }, (_, i) => add(n + i)));
await upload("Outline.txt", Buffer.from("An outline."), { mediaType: "text/plain", space: "private", folder: root.id });
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1420, height: 920 }, reducedMotion: "reduce" });
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const display = await owner.get("/display");
const { settings } = await owner.post("/actions", { op: "profile" });
const { appearance, ...standard } = settings;
const button = (name) => page.getByRole("button", { name, exact: true });
const panel = page.locator(".files-panel");
const entries = page.locator(".files-entry");
const checkGutters = async () => {
  const sizes = await page.locator(".files-browser").evaluate((el) => {
    const item = el.querySelector(".files-entry").getBoundingClientRect();
    const parent = el.getBoundingClientRect();
    return { overflow: el.scrollWidth - el.clientWidth, left: item.left - parent.left, right: parent.right - item.right };
  });
  assert(sizes.overflow <= 1 && sizes.left >= 7 && sizes.right >= 7, JSON.stringify(sizes));
};
const rect = async (i) => {
  const r = await entries.nth(i).boundingBox();
  assert(r);
  return r;
};
const box = page.locator(".files-selection-box");
const begin = async (x, y, key) => {
  await page.mouse.move(x, y);
  if (key) await page.keyboard.down(key);
  await page.mouse.down();
};
const finish = async (key) => {
  await page.mouse.up();
  if (key) await page.keyboard.up(key);
  await box.waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-box]").count(), 0);
};
const picks = async (ids) => {
  if (ids.length) await page.getByText(ids.length + " selected", { exact: true }).waitFor();
  else await page.locator(".files-selected-count").waitFor({ state: "detached" });
  const actual = await entries.evaluateAll((rows) => rows.flatMap((r, i) => (r.dataset.selected === "true" ? [i] : [])));
  assert.deepEqual(actual, ids);
};
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/select-" + engine + "-" + name + ".png" });
};
let step = "start";
try {
  await owner.post("/display", { layout: "list", sort: "name", ascending: true });
  if (appearance) await owner.post("/actions", { op: "profile", settings: standard });
  await page.goto(origin + "/files?space=private&folder=" + root.id);
  await button("Roll 01").waitFor();
  await button("List").click();
  await page.locator('.files-browser[data-layout="list"]').waitFor();
  await entries.nth(32).waitFor();
  const sweep = async (a, b, key) => {
    const from = await rect(a),
      end = await rect(b);
    await begin(from.x - 7, from.y + from.height / 2, key);
    await page.mouse.move(end.x + 290, end.y + end.height / 2, { steps: 7 });
    await box.waitFor();
  };
  step = "list";
  await sweep(0, 2);
  await box.getByText("3").waitFor();
  assert.equal(await page.locator('[data-box="true"]').count(), 3);
  await snap("list");
  await finish();
  await picks([0, 1, 2]);
  assert.equal(await button("Roll 03").evaluate((el) => el === document.activeElement), true);
  step = "toggle";
  await sweep(1, 3, "Control");
  await box.getByText("2").waitFor();
  await finish("Control");
  await picks([0, 3]);
  step = "reverse union";
  await sweep(5, 3, "Shift");
  await finish("Shift");
  await picks([0, 3, 4, 5]);
  step = "cancel";
  await sweep(1, 2);
  await page.keyboard.press("Escape");
  await finish();
  await picks([0, 3, 4, 5]);
  const margin = await rect(2);
  await checkGutters();
  await page.mouse.click(margin.x - 7, margin.y + 11);
  await picks([]);
  step = "auto-scroll";
  const first = await rect(1);
  const region = await panel.boundingBox();
  await begin(first.x - 7, first.y + 6);
  await page.mouse.move(first.x + 400, region.y + region.height - 3, { steps: 4 });
  await page.waitForFunction(() => document.querySelector(".files-panel").scrollTop > 320);
  await finish();
  const amount = await page.locator('.files-entry[data-selected="true"]').count();
  assert(amount >= 11 && amount <= 32, amount);
  await picks(Array.from({ length: amount }, (_, i) => i + 1));
  await page.keyboard.press("Escape");
  await picks([]);
  await panel.evaluate((el) => (el.scrollTop = 0));
  step = "grid";
  await button("Grid").click();
  await page.locator('.files-browser[data-layout="grid"] .files-folders').waitFor();
  await checkGutters();
  const a = await rect(0),
    b = await rect(1);
  const columns = await entries.evaluateAll((rows) =>
    rows.findIndex((row) => row.getBoundingClientRect().y > rows[0].getBoundingClientRect().y + 3),
  );
  assert(columns >= 3, columns);
  const c = await rect(columns + 2);
  await begin((a.x + a.width + b.x) / 2, a.y + 8);
  await page.mouse.move(c.x + c.width - 20, c.y + c.height - 12, { steps: 8 });
  await box.getByText("4").waitFor();
  await snap("grid");
  await finish();
  await picks([1, 2, columns + 1, columns + 2]);
  await page.keyboard.press("Shift+ArrowRight");
  await picks([1, 2, columns + 1, columns + 2, columns + 3]);
  await button("Clear selection").click();
  await picks([]);
  await button("Roll 01").click();
  await page.getByRole("heading", { name: "Roll 01", exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log(engine, "drag selection, list, grid, toggle, reverse, Shift, focus, cancellation, scroll and navigation passed");
} catch (error) {
  console.error(step, errors, await box.allTextContents(), await page.locator(".files-selected-count").allTextContents());
  await snap("error");
  throw error;
} finally {
  await browser.close();
  if (appearance) await owner.post("/actions", { op: "profile", settings });
  await owner.post("/display", display);
}
