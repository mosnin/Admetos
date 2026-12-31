// Exercise the same signed-in routes and server with each browser engine.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE ?? "chromium";
const selected = { chromium, firefox, webkit }[engine];
assert.ok(selected);
const owner = as("owner"),
  tag = randomUUID().slice(0, 6);
const root = await owner.post("/folders", { name: "Navigation " + tag, space: "private" });
for (let i = 0; i < 19; i++)
  await owner.post("/folders", { name: "Folder " + String(i + 1).padStart(2, "0"), parent: root.id, space: "private" });
const names = ["Atlas brief.txt", "Cedar budget.csv", "Harbor notes.md", "Winter report.txt"];
const first = await upload(names[0], Buffer.from("A short brief for a navigation test"), {
  space: "private",
  folder: root.id,
  mediaType: "text/plain",
});
for (const name of names.slice(1))
  await upload(name, Buffer.from("Month,Total\nMarch,48\n"), { space: "private", folder: root.id, mediaType: "text/plain" });
const url = origin + "/files?space=private&folder=" + root.id;
const browser = await selected.launch(engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {});
const page = await browser.newPage({ viewport: { width: 1350, height: 900 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(13000);
const snap = async (name, p = page) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/nav-" + engine + "-" + name + ".png" });
};
const button = (name, p = page) => p.getByRole("button", { name, exact: true });
const command = (name, p = page) => p.getByRole("menuitem", { name, exact: true });
const focus = (name) => page.waitForFunction((n) => document.activeElement?.getAttribute("aria-label") === n, name);
const hit = (s, p = page) => p.keyboard.press(s);
const row = (name, p = page) => p.locator(".files-entry").filter({ has: button(name, p) });
async function oneStop() {
  const count = await page
    .locator(".files-entry")
    .evaluateAll(
      (els) =>
        els.flatMap((el) =>
          Array.from(el.querySelectorAll("button,input,select,[tabindex],a[href]")).filter((b) => b.tabIndex >= 0 && !b.disabled),
        ).length,
    );
  assert.equal(count, 1);
}
let mobile;
const display = await owner.get("/display");
const { settings } = await owner.post("/actions", { op: "profile" });
const { appearance, ...defaults } = settings;
try {
  // The expected focus destinations below use folders first and A–Z.
  // Preserve this fixture user's saved choices across repeat runs.
  await owner.post("/display", { layout: "list", sort: "name", ascending: true });
  if (appearance) await owner.post("/actions", { op: "profile", settings: defaults });
  console.log(engine, browser.version());
  await page.goto(url);
  await button(names[0]).waitFor();
  await button("List").click();
  await page.locator('.files-browser[data-layout="list"]').waitFor();
  await oneStop();
  await button("Folder actions").click();
  await command("Sync folder").waitFor();
  await command("View details").click();
  await button("Close details").waitFor();
  await hit("Escape");
  await focus("Folder actions");
  await hit("Alt+j");
  await focus("Folder 01");
  await hit("End");
  await focus(names[3]);
  await hit("a");
  await focus(names[0]);
  await hit("Shift+F10");
  await command("Preview").waitFor();
  assert.equal(await command("Copy").count(), 1);
  await hit("r");
  await focus("Rename");
  await hit("Escape");
  await focus(names[0]);
  await hit("Alt+Enter");
  await button("Close details").waitFor();
  const recent = await owner.get("?view=recent");
  assert.ok(!recent.items.some((r) => r.id === first.id));
  await hit("Escape");
  await focus(names[0]);
  await hit("Enter");
  await button("Close preview").waitFor();
  await page.goBack();
  await focus(names[0]);
  await hit("Enter");
  await button("Close preview").waitFor();
  await hit("Escape");
  await focus(names[0]);
  await hit("Shift+ArrowDown");
  await page.getByText("2 selected", { exact: true }).waitFor();
  await hit("Shift+End");
  await page.getByText("4 selected", { exact: true }).waitFor();
  await hit("Shift+ArrowUp");
  await hit("Shift+ArrowUp");
  await page.getByText("2 selected", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Select " + names[3], { exact: true }).isChecked(), false);
  await hit("Escape");
  await focus(names[1]);
  await hit("Shift+F10");
  const [other] = await Promise.all([page.context().waitForEvent("page"), command("Open in new tab").click()]);
  await button("Close preview", other).waitFor();
  assert.equal(await other.evaluate(() => window.opener === null), true);
  assert.equal(new URL(other.url()).searchParams.get("workspace"), "org_studio");
  assert.ok(new URL(other.url()).searchParams.get("version"));
  await other.close();
  await focus(names[1]);
  await hit("Delete");
  await button("Undo").waitFor();
  await focus(names[2]);
  await button("Undo").click();
  await button(names[1]).waitFor();
  await button(names[1]).click({ button: "right" });
  await command("Rename").waitFor();
  await snap("context");
  await hit("/");
  await page.waitForFunction(() => document.activeElement?.matches(".files-search input"));
  assert.equal(await command("Rename").count(), 0);
  await button("Grid").click();
  await page.locator('.files-browser[data-layout="grid"]').waitFor();
  await oneStop();
  // A vertical move at the top of a grid never falls back to the
  // previous cell in the same row. Repeated letters cycle matching names.
  await button("Folder 02").focus();
  await hit("ArrowUp");
  await focus("Folder 02");
  await hit("f");
  await focus("Folder 03");
  await hit("f");
  await focus("Folder 04");
  await button(names[0]).focus();
  await hit("ArrowRight");
  await focus(names[1]);
  await hit("Shift+F10");
  await command("Preview").waitFor();
  await command("Move to").click();
  await command("Another folder…").waitFor();
  await hit("ArrowLeft");
  await focus("Move to");
  await hit("Escape");
  await focus(names[1]);
  await hit("Home");
  await focus("Folder 01");
  await hit("?");
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
  await hit("Escape");
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  await button("New").click();
  await command("Upload files").waitFor();
  await snap("create");
  await hit("Escape");
  await page.goto(origin + "/files?view=overview");
  const resume = page.locator('[data-resume="' + first.id + '"]');
  await resume.click();
  await button("Close preview").waitFor();
  await hit("Escape");
  await page.waitForFunction((id) => document.activeElement?.dataset.resume === id, first.id);
  await page.goto(url);
  console.log("List, grid, roving focus, inspect, context menu, Back, removal and submenus passed");
  mobile = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  mobile.setDefaultTimeout(13000);
  mobile.on("pageerror", (e) => errors.push(e.message));
  await mobile.goto(url);
  await button(names[0], mobile).waitFor();
  await button("List", mobile).tap();
  const entry = button(names[1], mobile);
  await entry.scrollIntoViewIfNeeded();
  const touch = { pointerType: "touch", pointerId: 3, isPrimary: true, clientX: 62, clientY: 445, button: 0, bubbles: true };
  await entry.dispatchEvent("pointerdown", touch);
  await entry.dispatchEvent("pointermove", { ...touch, clientY: 344 });
  await entry.dispatchEvent("pointerup", touch);
  await mobile.waitForTimeout(530);
  assert.equal(await mobile.locator(".files-bulk").count(), 0);
  await entry.dispatchEvent("pointerdown", touch);
  await mobile.getByText("1 selected", { exact: true }).waitFor();
  await entry.dispatchEvent("pointerup", touch);
  await button(names[0], mobile).tap();
  await mobile.getByText("2 selected", { exact: true }).waitFor();
  for (const width of [320, 390]) {
    await mobile.setViewportSize({ width, height: 844 });
    await mobile.locator(".files-panel").evaluate((el) => (el.scrollTop = el.scrollHeight));
    const bounds = await mobile.locator(".files-bulk").boundingBox();
    assert.ok(
      bounds.x >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y > 540 && bounds.y + bounds.height <= 845,
      JSON.stringify(bounds),
    );
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await snap("selected", mobile);
  await button("Organize", mobile).tap();
  await command("Copy to clipboard", mobile).waitFor();
  await button("Close menu", mobile).tap();
  await button("Clear selection", mobile).tap();
  await row(names[1], mobile).locator(".files-more").tap();
  await command("Preview", mobile).waitFor();
  const sheet = mobile.locator(".files-command-sheet");
  assert.equal(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await snap("actions", mobile);
  await command("View details", mobile).tap();
  await button("Close details", mobile).tap();
  await button(names[1], mobile).tap();
  await button("Close preview", mobile).waitFor();
  await mobile.goBack();
  await mobile.locator(".files-viewer").waitFor({ state: "detached" });
  await button("List").click();
  assert.deepEqual(errors, []);
  console.log(engine, "touch hold, gesture cancellation, multiple selection, bottom actions, inspection and Back passed");
} catch (e) {
  console.error(
    "Focus",
    await page.evaluate(() => [document.activeElement?.tagName, document.activeElement?.getAttribute("aria-label")]),
    errors.slice(0, 3),
  );
  await snap("error", mobile ?? page);
  throw e;
} finally {
  await browser.close();
  if (appearance) await owner.post("/actions", { op: "profile", settings });
  await owner.post("/display", display);
}
