import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { origin, as, upload } from "./local-client.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const tag = randomUUID().slice(0, 6);
const owner = as("owner"),
  member = as("member");
const profile = (who = owner) => who.post("/actions", { op: "profile" });
const before = (await profile()).settings,
  elsewhere = (await profile(member)).settings;
const old = await owner.get("/display");
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1440, height: 968 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(17000);
const overview = origin + "/files?view=overview";
const suggestions = page.locator(".files-suggestions");
const button = (name, root = suggestions) => root.getByRole("button", { name, exact: true });
const cards = suggestions.locator(".files-resume-card");
const open = (id) => suggestions.locator('[data-resume="' + id + '"]');
const apply = (iconsOnly) =>
  owner.post("/actions", {
    op: "profile",
    settings: { ...before, suggestions: true, rail: true, appearance: { columns: ["context", "date", "size"], mixed: false, iconsOnly } },
  });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/home-" + engine + "-" + name + ".png", animations: "disabled" });
};
async function check(name) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await snap(name);
  const trouble = await suggestions.evaluate((root) => {
    const elements = [
      root,
      ...root.querySelectorAll(
        ".files-resume-card,.files-suggestion-tools,.files-resume-card-head,.files-resume-actions,.files-suggest-title",
      ),
    ];
    return elements.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => [e.className, e.clientWidth, e.scrollWidth]);
  });
  assert.deepEqual(trouble, [], name);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  if (engine === "chromium") {
    const problems = await suggestions.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(problems, [], name);
  }
}
async function switchLayout(layout) {
  const saved = page.waitForResponse((r) => r.url().endsWith("/display") && r.request().method() === "POST");
  await button("Show Files as a " + layout).click();
  assert((await saved).ok());
  assert.equal((await owner.get("/display")).layout, layout);
  await page.locator('.files-browser[data-layout="' + layout + '"]').waitFor();
}
const preference = (file, action) => owner.post("/items/" + file.id + "/preference", { action });
try {
  const root = await owner.post("/folders", { name: "Notebook " + tag, space: "private" });
  const folders = [];
  for (const [name, color] of [
    ["Field research", "blue"],
    ["Expedition plans", "teal"],
    ["Photo selects", "amber"],
  ]) {
    const f = await owner.post("/folders", { name, parent: root.id, space: "private" });
    folders.push(f);
    await preference(f, { color });
  }
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 520;
    canvas.height = 298;
    const ctx = canvas.getContext("2d");
    const sky = ctx.createLinearGradient(0, 0, 0, 235);
    sky.addColorStop(0, "#69558b");
    sky.addColorStop(0.62, "#f89f8a");
    sky.addColorStop(1, "#ffe3a5");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 520, 298);
    ctx.fillStyle = "#ffdfad";
    ctx.beginPath();
    ctx.arc(322, 134, 44, 0, Math.PI * 2);
    ctx.fill();
    for (const [y, c, k] of [
      [148, "#996183", 0],
      [181, "#674570", 5],
      [215, "#48385e", 2],
      [253, "#282747", 4],
    ]) {
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.moveTo(0, 298);
      for (let x = 0; x <= 520; x++) ctx.lineTo(x, y + 22 * Math.sin(k + x / 71) + 7 * Math.cos(x / 21 + k) + 2 * Math.sin(x / 8));
      ctx.lineTo(520, 298);
      ctx.closePath();
      ctx.fill();
    }
    return canvas.toDataURL().split(",")[1];
  });
  const put = (i, name, data, mediaType) => upload(name, Buffer.from(data), { folder: folders[i].id, space: "private", mediaType });
  const source = await put(
    0,
    "elevation.ts",
    "// Summit distance\nexport function rise(a: number, b: number) {\n  return Math.abs(a - b)\n}\n",
    "text/plain",
  );
  const cost = await put(
    1,
    "Trip budget.csv",
    "Category,Planned,Actual\nLodging,1250,1030\nMeals,600,480\nTravel,950,950\nPermits,80,75\nGear,320,258",
    "text/csv",
  );
  const brief = await put(
    0,
    "Trail notes.md",
    "# Trail notes\n\n## Morning survey\n- Ridge lookout at dawn\n- Check the light meter\n- Map the west trail\n\n## Afternoon\nReview the site sketches with the field team.",
    "text/markdown",
  );
  const sunset = await put(2, "Evening ridge.png", Buffer.from(image, "base64"), "image/png");
  for (const f of folders) await preference(f, "open");
  await apply(false);
  await owner.post("/display", { ...old, layout: "grid" });
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await page.goto(overview);
  await open(source.id).waitFor();
  await cards.nth(3).waitFor();
  await cards.locator(".files-thumb").evaluate((img) => img.decode());
  assert.equal(await cards.locator(".files-mini-table").count(), 1);
  assert.equal(await cards.locator(".files-mini-code").count(), 1);
  assert.equal(await cards.locator(".files-mini-article").count(), 1);
  await button("Show location of Trail notes.md in Only me / Field research").waitFor();
  await check("grid");
  await switchLayout("list");
  assert.equal(await cards.count(), 0);
  await check("list");
  await page.setViewportSize({ width: 320, height: 720 });
  await button("Show location of Trail notes.md in Only me / Field research").waitFor();
  await button("Copy link for suggestion " + brief.name).waitFor();
  await check("phone-list");
  await page.setViewportSize({ width: 1440, height: 968 });
  await switchLayout("grid");
  await page.reload();
  await cards.nth(3).waitFor();
  await open(brief.id).click();
  await button("Close preview", page).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction((id) => document.activeElement?.dataset.resume === id, brief.id);
  await page.setViewportSize({ width: 320, height: 720 });
  await check("phone");
  await open(source.id).focus();
  await page.waitForFunction(() => document.querySelector(".files-resume-grid").scrollLeft > 0);
  await page.setViewportSize({ width: 1050, height: 844 });
  await check("medium");
  await button("Hide suggestion " + cost.name).click();
  await open(cost.id).waitFor({ state: "detached" });
  await preference(cost, "open");
  await page.waitForLoadState("networkidle");
  await page.reload();
  await open(cost.id).waitFor();
  await button("Show location of Trail notes.md in Only me / Field research").click();
  await page.waitForFunction((id) => new URL(location.href).searchParams.get("folder") === id, folders[0].id);
  await button("Trail notes.md", page).waitFor();
  await apply(true);
  await page.waitForLoadState("networkidle");
  const content = [];
  page.on("request", (r) => {
    if (
      [sunset.id, brief.id, cost.id, source.id].some(
        (id) => r.url().includes("/" + id + "/content") || r.url().includes("/" + id + "/thumbnail"),
      )
    )
      content.push(r.method());
  });
  await page.goto(overview);
  await cards.nth(3).waitFor();
  await check("icons");
  assert.equal(await cards.locator("img,video,.files-sample").count(), 0);
  assert.deepEqual(content, []);
  assert.deepEqual((await profile(member)).settings, elsewhere);
  for (const f of [sunset, cost, brief, source]) await member.request("/files/" + f.id + "/content", undefined, 404);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Home previews, list and grid settings, mobile card focus, revision-specific opening, locations, dismissal, reappearance, private files and no-content browsing passed",
  );
} catch (e) {
  await snap("error").catch(() => {});
  if (errors.length) console.error(errors);
  throw e;
} finally {
  await browser.close();
  await owner.post("/display", old);
  await owner.post("/actions", { op: "profile", settings: before });
}
