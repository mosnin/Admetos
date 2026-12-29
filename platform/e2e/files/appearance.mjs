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
const root = await owner.post("/folders", { name: "Studio notes " + tag, space: "private" });
const place = { folder: root.id, space: "private" };
const records = ["Autumn " + tag + ".csv", "Drawings " + tag, "Notes " + tag + ".txt", "Receipts " + tag, "Schedule " + tag + ".md"];
for (const [i, name] of records.entries()) {
  if ([1, 3].includes(i)) await owner.post("/folders", { name, parent: root.id, space: "private" });
  else
    await upload(name, Buffer.from(i === 0 ? "Item,Quantity\nPaper,54\nInk,18\n" : "Materials for the exhibition " + tag + " · " + name), {
      ...place,
      mediaType: ["text/csv", "", "text/plain", "", "text/markdown"][i],
    });
}
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1510, height: 990 }, reducedMotion: "reduce" });
const url = origin + "/files?space=private&folder=" + root.id;
const button = (name, p = page) => p.getByRole("button", { name, exact: true });
const entries = page.locator(".files-entry");
const panel = page.getByRole("region", { name: "File browser" });
const dialog = page.getByRole("dialog", { name: "View options", exact: true });
const select = (i) => dialog.getByLabel(i + " column after Name");
const mode = () => button("View options", panel).click();
const layout = async (name) => {
  const changed = page.waitForResponse((r) => r.url().endsWith("/display") && r.request().method() === "POST");
  await button(name, panel).click();
  assert((await changed).ok());
};
const apply = async () => {
  const saved = page.waitForResponse((r) => r.url().endsWith("/actions") && r.request().postDataJSON().op === "profile");
  await button("Apply", dialog).click();
  assert((await saved).ok());
  await dialog.waitFor({ state: "detached" });
  await entries.first().waitFor();
};
const values = () => panel.locator(".files-name-cell").allTextContents();
const heads = () => panel.locator(".files-columns [data-field]").evaluateAll((els) => els.map((el) => el.dataset.field));
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(16000);
let checks = 0;
const screen = async (name, target = panel) => {
  await target.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/view-" + engine + "-" + name + ".png", animations: "disabled" });
  const geometry = await target.evaluate((root) => {
    const visible = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
    const cells = [...root.querySelectorAll(".files-entry")].filter(visible);
    const collisions = [];
    const out = [];
    for (const row of cells) {
      const a = row.getBoundingClientRect();
      for (const el of row.querySelectorAll(":scope > [data-field],.files-entry-actions,.files-name-cell")) {
        if (!visible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.x < a.x - 2 || rect.right > a.right + 2 || rect.width < (el.classList.contains("files-name-cell") ? 44 : 22))
          out.push([el.className || el.dataset.field, Math.round(rect.width)]);
      }
      const fields = [...row.querySelectorAll(":scope > [data-field],.files-name-cell")]
        .filter(visible)
        .map((e) => e.getBoundingClientRect());
      for (const [i, x] of fields.entries())
        if (fields.slice(i + 1).some((y) => x.left < y.right - 1 && x.right > y.left + 1 && x.top < y.bottom - 1 && x.bottom > y.top + 1))
          collisions.push(i);
    }
    const apply = root.querySelector(".files-appearance") && [...root.querySelectorAll("button")].find((b) => b.textContent === "Apply");
    if (apply) {
      const box = apply.getBoundingClientRect();
      if (box.bottom > Math.min(innerHeight, root.getBoundingClientRect().bottom) + 1 || box.top < 0) out.push("Apply");
    }
    return { overflow: root.scrollWidth > root.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1, collisions, out };
  });
  assert.deepEqual(geometry, { overflow: false, collisions: [], out: [] }, name + " " + JSON.stringify(geometry));
  if (engine === "chromium") {
    const issues = await target.evaluate(async (root) =>
      (
        await window.axe.run(root, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(issues, []);
    checks++;
  }
};
try {
  await owner.post("/display", { layout: "list", ascending: true, sort: "name" });
  const { appearance, ...remaining } = before;
  await owner.post("/actions", { op: "profile", settings: { ...remaining, rail: true, density: "comfortable" } });
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  // A single visible name doubles as the space switcher at a library root.
  await page.goto(origin + "/files?space=workspace");
  const library = page.locator(".files-title[data-space-heading=true]");
  const changeSpace = library.getByRole("combobox", { name: "Space", exact: true });
  await library.getByRole("heading", { name: "Studio workspace", exact: true }).waitFor();
  assert.equal(await library.locator(".files-select").count(), 0);
  const coversHeading = () =>
    library.locator("h2").evaluate((node) => {
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit === node.parentElement.querySelector("select");
    });
  await changeSpace.focus();
  assert(await coversHeading());
  await screen("workspace", library);
  await page.setViewportSize({ width: 320, height: 688 });
  await changeSpace.selectOption("private");
  await library.getByRole("heading", { name: "Only me", exact: true }).waitFor();
  assert.equal(await changeSpace.inputValue(), "private");
  assert(await coversHeading());
  await screen("private-phone", library);
  await changeSpace.selectOption("workspace");
  await library.getByRole("heading", { name: "Studio workspace", exact: true }).waitFor();
  await page.setViewportSize({ width: 1510, height: 990 });
  await page.goto(url);
  await entries.nth(4).waitFor();
  assert.deepEqual(await heads(), ["context", "date", "size"]);
  assert.equal(await panel.locator(".files-row-format").count(), 3);
  assert(await panel.locator(".files-row-format svg").evaluateAll((nodes) => nodes.every((el) => el.getBoundingClientRect().width >= 18)));
  assert.deepEqual(await values(), [records[1], records[3], records[0], records[2], records[4]]);
  await screen("list");
  // At laptop widths metadata still has to be readable with the pointer
  // over the file. A floating toolbar used to cover dates and file sizes.
  for (const width of [1510, 1260, 1050, 964]) {
    await page.setViewportSize({ width, height: 900 });
    const item = entries.nth(2);
    await item.hover();
    const geometry = await item.evaluate((row) => {
      const actions = row.querySelector(".files-entry-actions").getBoundingClientRect();
      const fields = Array.from(row.querySelectorAll(":scope > [data-field]"), (e) => e.getBoundingClientRect()).filter((r) => r.width);
      const tools = Array.from(row.querySelectorAll(".files-entry-actions button"), (e) => e.getBoundingClientRect()).filter((r) => r.width);
      return {
        visible: tools.length,
        hover: matchMedia("(hover: hover)").matches,
        noOverlap: fields.every((r) => tools.every((t) => t.left >= r.right - 1)) && tools.every((t) => t.left >= actions.left - 1),
        context: row.querySelector(".files-person bdi")?.textContent,
      };
    });
    assert(geometry.noOverlap, JSON.stringify({ width, geometry }));
    if (geometry.hover) assert(geometry.visible >= 4, JSON.stringify({ width, geometry }));
    assert.equal(geometry.context, "You");
    if (width === 1050) await screen("list-laptop");
  }
  await page.setViewportSize({ width: 1510, height: 990 });
  await mode();
  await dialog.getByLabel("Compact", { exact: true }).check();
  await select("First").selectOption("size");
  assert.equal(await select("Third").inputValue(), "context");
  await select("Second").selectOption("type");
  await select("Third").selectOption("rights");
  await dialog.getByLabel(/Show folders first/).uncheck();
  await dialog.getByLabel(/Show content previews/).uncheck();
  await screen("options", dialog);
  await apply();
  await entries.nth(4).waitFor();
  assert.deepEqual(await values(), records);
  assert.deepEqual(await heads(), ["size", "type", "rights"]);
  assert.equal(await entries.first().locator('[data-field="rights"]').textContent(), "Editor");
  assert((await entries.first().boundingBox()).height < 52);
  await screen("custom");
  assert.deepEqual((await profile(member)).settings, elsewhere);
  await page.reload();
  await entries.nth(4).waitFor();
  assert.deepEqual(await heads(), ["size", "type", "rights"]);
  assert.deepEqual(await values(), records);
  await layout("Grid");
  assert.deepEqual(await values(), records);
  assert.equal(await panel.locator(".files-emblem .files-sample,.files-emblem img,.files-emblem video").count(), 0);
  const picture = await upload(
    "Swatch " + tag + ".png",
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
    { ...place, mediaType: "image/png" },
  );
  const mediaRequests = [];
  page.on("request", (r) => {
    if (r.url().includes("/files/" + picture.id + "/")) mediaRequests.push(new URL(r.url()).pathname);
  });
  await page.reload();
  await button(picture.name, panel).waitFor();
  await screen("mixed-grid");
  await page.setViewportSize({ width: 340, height: 740 });
  await screen("small-grid");
  await mode();
  await screen("small-options", dialog);
  await button("Reset to defaults", dialog).click();
  await button("Cancel", dialog).click();
  assert.deepEqual(await values(), [...records, picture.name]);
  assert.equal(await panel.locator(".files-emblem .files-sample,.files-emblem img,.files-emblem video").count(), 0);
  assert.deepEqual(mediaRequests, []);
  await mode();
  await dialog.getByLabel("Spacious", { exact: true }).check();
  for (const col of ["First", "Second", "Third"]) await select(col).selectOption("");
  await apply();
  await layout("List");
  await screen("small-list");
  await page.setViewportSize({ width: 1290, height: 900 });
  await screen("names");
  assert.deepEqual(await heads(), []);
  await button("Actions for " + records[2]).click();
  await page
    .getByRole("menuitem", { name: /^Rename/ })
    .first()
    .click();
  await page.locator(".files-renaming input").waitFor();
  await screen("rename");
  await page.keyboard.press("Escape");
  await page.goto(origin + "/files?view=search&q=" + tag);
  await button("Show location of " + records[2] + " in Only me / " + root.name).waitFor();
  await screen("search");
  const follow = async () => {
    await button("Show location of " + records[2] + " in Only me / " + root.name).click();
    await page.waitForURL((u) => u.searchParams.get("folder") === root.id);
    await button(records[0], panel).waitFor();
  };
  const itemId = await button(records[2], panel).getAttribute("data-item");
  await follow();
  await owner.post("/items/" + itemId + "/trash");
  await page.goto(origin + "/files?view=trash&space=private");
  await button(records[2], panel).waitFor();
  await page.setViewportSize({ width: 375, height: 720 });
  await screen("trash");
  await follow();
  await owner.post("/items/" + itemId + "/restore");
  await page.setViewportSize({ width: 1430, height: 870 });
  await mode();
  await select("First").selectOption("opened");
  await select("Second").selectOption("space");
  await select("Third").selectOption("context");
  await apply();
  await page.goto(url);
  await entries.nth(5).waitFor();
  assert.deepEqual(await heads(), ["opened", "space", "context"]);
  assert.equal(await entries.first().locator('[data-field="space"]').textContent(), "Only me");
  await screen("library");
  await mode();
  await button("Reset to defaults", dialog).click();
  await apply();
  await page.goto(url);
  await entries.nth(4).waitFor();
  assert.deepEqual(await heads(), ["context", "date", "size"]);
  await layout("Grid");
  await panel.locator(".files-emblem .files-mini-table").first().waitFor();
  await panel.locator(".files-emblem img").first().scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector(".files-entry img.files-thumb")?.naturalWidth === 1);
  assert(mediaRequests.length > 0);
  await screen("grid");
  await mode();
  await dialog.getByLabel("Compact", { exact: true }).check();
  await dialog.getByLabel(/Show content previews/).uncheck();
  await apply();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await page.waitForURL(origin + "/");
  const displayPath = "**/api/drive/display";
  await page.route(displayPath, (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }));
  const actionsPath = "**/api/drive/actions";
  await page.route(actionsPath, (r) =>
    r.request().postDataJSON()?.op === "profile" ? r.fulfill({ status: 503, json: { error: "unavailable" } }) : r.continue(),
  );
  const failedSettings = page.waitForResponse((r) => r.url().endsWith("/actions") && r.request().postDataJSON()?.op === "profile");
  const interrupted = page.waitForResponse(displayPath);
  await page.getByRole("link", { name: "Files", exact: true }).click();
  assert.equal((await interrupted).status(), 503);
  assert.equal((await failedSettings).status(), 503);
  await page.locator('.files-panel[data-density="compact"] .files-browser[data-layout="grid"]').waitFor();
  await mode();
  assert.equal(await dialog.getByLabel(/Show content previews/).isChecked(), false);
  await button("Cancel", dialog).click();
  await page.unroute(actionsPath);
  await page.unroute(displayPath);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "View preferences, custom columns, layout, canceled reset, sorting, identity, reload, renaming and location passed.",
    checks,
    "accessibility checks.",
  );
} catch (err) {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/view-" + engine + "-error.png" });
  console.log((await page.locator("body").innerText()).slice(-880), errors);
  throw err;
} finally {
  await browser.close();
  await owner.post("/actions", { op: "profile", settings: before });
  await owner.post("/display", old);
}
