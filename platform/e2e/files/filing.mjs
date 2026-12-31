// Everyday filing in the integrated shell. Use self-contained fixtures so
// this check doesn't rely on the current user's files or the current sort.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1370, height: 916 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => {
  console.error("Page error", page.url(), e.message, e.stack?.slice(0, 520));
  errors.push(e.message);
});
page.setDefaultTimeout(14000);
const tag = randomUUID().slice(0, 7),
  owner = as("owner"),
  member = as("member");
const btn = (name, scope = page) => scope.getByRole("button", { name, exact: true });
const click = (name, scope) => btn(name, scope).click();
const menu = (name) => page.getByRole("menuitem", { name, exact: true }).click();
const entry = (name) => page.locator(".files-entry").filter({ has: btn(name) });
const label = (name, scope = page) => scope.getByLabel(name, { exact: true });
const dialog = page.locator("dialog[open]").last();
const check = async (fn, text) => {
  for (let i = 0; i < 50; i++) {
    if (await fn()) return;
    await pause(150);
  }
  assert.fail(text);
};
const source = async (name, who = owner) => who.post("/folders", { parent: null, name: name + " " + tag, space: "private" });
const open = async (path = "") => {
  if (page.url() !== "about:blank") await page.waitForLoadState("networkidle");
  await page.goto(origin + "/files" + path, { waitUntil: "domcontentloaded" });
};
const inside = (folder) => open("?space=private&folder=" + folder.id);
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/filing-" + engine + "-" + name + ".png", animations: "disabled" });
};
const profile = () => owner.post("/actions", { op: "profile" });
const previous = await profile();

async function organize() {
  const folder = await source("Site visits");
  const name = "Observation guide " + tag + ".md",
    phrase = "Springfield " + tag,
    group = "Field trip " + tag;
  const file = await upload(name, Buffer.from("Forecast and directions"), { space: "private", folder: folder.id }, owner);
  await inside(folder);
  await btn(name).waitFor();
  await click("List");
  const recent = async () => (await owner.get("?view=recent")).items.map((i) => i.id);
  assert.equal((await recent()).includes(file.id), false);
  await entry(name).hover();
  await click("Inspect " + name);
  const sidebar = page.locator(".files-inspector");
  await sidebar.locator("textarea").fill(phrase);
  await click("Save description");
  await check(
    async () => (await owner.get("?view=search&q=" + encodeURIComponent(phrase))).items.some((i) => i.id === file.id),
    "Description wasn't searchable",
  );
  // Other tabs can open unrelated files during this check.
  assert.equal((await recent()).includes(file.id), false);
  await snap("inspect");
  await click("Add to collection", sidebar);
  await dialog.locator("select").first().selectOption("");
  await label("Collection name", dialog).fill(group);
  await click("Add", dialog);
  await dialog.waitFor({ state: "hidden" });
  await click("Close details");
  await click(group);
  await page.getByText(/Personal collection · Removing/).waitFor();
  await entry(name).waitFor();
  assert.equal(await page.locator(".files-entry").count(), 1);
  await snap("collection");
  await label("Search in Files").fill(phrase);
  await page.locator(".files-match").filter({ hasText: phrase }).first().waitFor();
  await snap("description");
  await click("Clear search");
  await click(group);
  await click("Files settings");
  await menu("Workspace labels");
  await label("Label name", dialog).fill(group);
  await dialog.getByLabel(/Allowed values/).fill("Draft\nReady");
  await click("Create label", dialog);
  await dialog.getByText(group, { exact: true }).waitFor();
  await click("Done", dialog);
  await click("Actions for " + name);
  await menu("Apply label");
  await dialog.locator("select").first().selectOption({ label: group });
  await dialog.locator("select").last().selectOption("Ready");
  await click("Apply", dialog);
  await entry(name).getByText(/Ready/).waitFor();
  await snap("label");
  await click("Actions for " + name);
  await menu("Remove from collection");
  await page.getByText("Collect items here").waitFor();
  assert.equal((await owner.get("/files/" + file.id)).item.name, name);
  const start = async (value) => {
    await click("Files settings");
    await menu("Preferences");
    await label("When I open Files").selectOption(value);
    await click("Done", dialog);
    await check(async () => (await profile()).settings.start === value, "Opening preference did not persist");
  };
  await start("private");
  await open();
  await page.getByRole("heading", { name: "Only me", exact: true }).waitFor();
  await open("?view=starred");
  await page.getByRole("heading", { name: "Starred", exact: true }).waitFor();
  await start("overview");
  await open();
  await btn("Files home").waitFor();
  await click("Files settings");
  await menu("Workspace labels");
  await click("Delete", dialog.locator(".files-label-line").filter({ hasText: group }));
  await click("Remove", dialog);
  await click("Done", dialog);
  await click("Edit collection " + group);
  await click("Delete collection", dialog);
  await click("Delete", dialog);
  await btn(group).waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 355, height: 800 });
  await click("Locations");
  await snap("drawer");
  await click("Studio workspace", dialog);
  await page.getByRole("heading", { name: "Studio workspace", exact: true }).waitFor();
  await page.setViewportSize({ width: 1370, height: 916 });
  console.log(
    engine,
    "Inspected without opening, searched metadata, grouped and labeled, restored Home, respected deep links and browsed by phone",
  );
}

async function clipboard() {
  const root = await source("Research"),
    name = "Archive " + tag;
  const folder = await owner.post("/folders", { space: "private", parent: root.id, name });
  const alternate = await source("Field research");
  const files = ["Capture " + tag + ".md", "Terrain " + tag + ".txt"];
  for (const n of files) await upload(n, Buffer.from("Reference " + n), { space: "private", folder: root.id }, owner);
  const select = (n) => page.getByRole("checkbox", { name: "Select " + n, exact: true }).check();
  await inside(root);
  for (const n of files) await select(n);
  await btn(files[0]).focus();
  await page.keyboard.press("Control+c");
  await btn("Paste here").waitFor();
  await click(name);
  await page.getByRole("heading", { name, exact: true }).waitFor();
  await btn("Paste as shortcut").waitFor();
  const reviewed = async (action) => {
    await click(action, dialog);
    await btn("Done", dialog).waitFor();
    assert.equal(await dialog.locator(".files-outcomes li").count(), Number(action.slice(-1)));
    await click("Done", dialog);
    await dialog.waitFor({ state: "hidden" });
  };
  await page.keyboard.press("Control+Shift+v");
  await reviewed("Add shortcuts 2");
  await btn("Remove shortcut " + files[0]).waitFor();
  await snap("shortcuts");
  const children = async () => (await owner.get("?folder=" + folder.id)).items;
  assert.equal((await children()).length, 0);
  await click("Paste here");
  await snap("paste");
  await reviewed("Copy 2");
  await entry(files[1]).waitFor();
  const copies = await children();
  assert.equal(copies.length, 2);
  await click("Clear clipboard");
  for (const n of files) {
    await click("Remove shortcut " + n);
    await btn("Remove shortcut " + n).waitFor({ state: "hidden" });
  }
  for (const n of files) await select(n);
  await click("Share", page.locator(".files-bulk"));
  const people = label("Share with", dialog);
  const lena = people.locator("option").filter({ hasText: /Lena/ }).first();
  await lena.waitFor({ state: "attached" });
  await people.selectOption(await lena.getAttribute("value"));
  await btn("Share 2", dialog).waitFor();
  await snap("share");
  await reviewed("Share 2");
  for (const c of copies) assert.equal((await member.get("/files/" + c.id)).item.name, c.name);
  await click("Actions for " + files[0]);
  await menu("Cut");
  await click("Only me", page.locator("nav.files-nav"));
  await page.getByRole("heading", { name: "Only me", exact: true }).waitFor();
  await click("Paste here");
  await reviewed("Move 1");
  assert.equal((await children()).length, 1);
  await inside(root);
  await click("Actions for " + name);
  await menu("Make a copy…");
  await label("Find a destination").fill(alternate.name);
  await page.locator(".files-destinations button").filter({ hasText: alternate.name }).first().click();
  await snap("destination");
  await click("Cancel", dialog);
  console.log(
    engine,
    "Keyboard clipboard, paste as shortcut, remove, multi-copy, reviewed group sharing, move and destination search passed",
  );
}

async function boundary() {
  const folder = "Payroll " + tag;
  const parent = await owner.post("/folders", { space: "workspace", parent: null, name: "Staff " + tag });
  const listing = "?folder=" + parent.id + "&browse=" + encodeURIComponent(JSON.stringify({ sort: "name", ascending: true }));
  await open("?folder=" + parent.id);
  await click("New");
  await menu("Limited folder");
  await label("Limited folder name").fill(folder);
  await snap("limited-new");
  await click("Create and choose people");
  await page.getByLabel("Find a person").fill("Lena");
  await label("People").getByRole("option", { name: /Lena/ }).first().click();
  assert.equal(await btn("Link", dialog).count(), 0);
  await page.getByLabel("Notify in Files inbox").check();
  await label("Share message").fill("Review " + tag);
  await snap("limited-choose");
  assert.equal((await member.get(listing)).items.length, 0);
  await click("Share", dialog);
  await btn("Remove", dialog).waitFor();
  await click("Done", dialog);
  const grant = (await member.get(listing)).items.find((d) => d.name === folder);
  assert.equal(grant.limited, "root");
  await snap("limited-parent");
  const file = "Payouts " + tag + ".md";
  const detail = await upload(file, Buffer.from("# Review"), { folder: grant.id }, owner);
  const other = await browser.newPage({
    viewport: { width: 1370, height: 916 },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": "member" },
  });
  other.setDefaultTimeout(15000);
  other.on("pageerror", (e) => errors.push(e.message));
  try {
    await other.goto(origin + "/files?view=inbox");
    const notice = other.locator(".files-inbox-list li").filter({ hasText: "Review " + tag });
    await click("Open", notice);
    await btn(file, other).waitFor();
    if (process.env.FILES_CAPTURE_DIR)
      await other.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/filing-" + engine + "-limited-member.png", animations: "disabled" });
    assert.equal((await member.get("?folder=" + grant.id)).items[0].id, detail.id);
    await other.waitForLoadState("networkidle");
  } finally {
    await other.close();
  }
  await click("Actions for " + folder);
  await menu("Share");
  await click("Remove", dialog);
  await btn("Remove", dialog).waitFor({ state: "hidden" });
  await click("Done", dialog);
  await member.request("/files/" + detail.id, undefined, 404);
  assert.equal((await member.get(listing)).items.length, 0);
  console.log(engine, "Limited subfolder, share notice, recipient open, revocation and masked directory passed");
}

async function completeFolder() {
  const root = await source("Travel costs");
  const pdf = "126 Approvals " + tag + ".pdf",
    first = "001 Costs.csv";
  for (let i = 1; i <= 126; i++) {
    const name = i === 126 ? pdf : String(i).padStart(3, "0") + " Costs.csv";
    await upload(
      name,
      Buffer.from(i === 126 ? "%PDF-1.4\n%approval\n%%EOF" : "Item,Total\nCost," + i),
      { space: "private", folder: root.id },
      owner,
    );
  }
  await owner.post("/display", { layout: "list", sort: "name", ascending: true });
  await inside(root);
  await btn(first).waitFor();
  await btn("Load more").waitFor();
  assert.equal(await btn(pdf).count(), 0);
  await label("Type").selectOption("pdf");
  await btn(pdf).waitFor();
  assert.equal(await page.locator(".files-entry").count(), 1);
  await snap("filtered");
  await click("Clear");
  await btn(first).waitFor();
  await page.locator(".files-name-heading").click();
  await btn(pdf).waitFor();
  const top = page.locator(".files-name-cell").first();
  assert.equal(await top.getAttribute("aria-label"), pdf);
  await click("Load more");
  await btn(first).waitFor();
  assert.equal(await top.getAttribute("aria-label"), pdf);
  assert.equal(await page.locator(".files-entry").count(), 126);
  console.log(engine, "Filtered all 126 files before paging and kept the same first result after descending sort and load more");
}
try {
  const only = process.env.FILES_FILING;
  for (const test of [organize, completeFolder, boundary, clipboard, sharedShortcut, folderPointer])
    if (!only || only === test.name) await test();
  assert.deepEqual(errors, []);
} catch (e) {
  await snap("error");
  console.error(page.url(), (await page.locator("body").innerText()).slice(-650), errors);
  throw e;
} finally {
  await owner.post("/actions", { op: "profile", settings: previous.settings });
  await browser.close();
}

async function folderPointer() {
  const display = await owner.get("/display");
  const root = await source("Expeditions");
  const folder = await owner.post("/folders", { parent: root.id, name: "North Shore survey", space: "private" });
  const { appearance } = previous.settings;
  try {
    // New accounts already group folders. Only override a saved mixed view,
    // keeping the required columns and icon preference intact.
    if (appearance?.mixed) {
      await owner.post("/actions", { op: "profile", settings: { ...previous.settings, appearance: { ...appearance, mixed: false } } });
    }
    await owner.post("/display", { layout: "grid", sort: "name", ascending: true });
    await page.setViewportSize({ width: 1600, height: 900 });
    for (const grouped of [false, true]) {
      if (grouped) await upload("Map.txt", Buffer.from("North"), { space: "private", folder: root.id }, owner);
      await inside(root);
      const tile = page.locator(".files-folders").getByRole("button", { name: folder.name, exact: true });
      await tile.waitFor();
      await tile.scrollIntoViewIfNeeded();
      // A moving pointer reveals shortcuts before the click. A locator click
      // may retry elsewhere, hiding a shortcut that intercepted the label.
      const box = await tile.boundingBox();
      assert(box && box.width > 50 && box.height > 0);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y, { steps: 8 });
      await snap(grouped ? "grouped-folder" : "only-folder");
      const target = await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.getAttribute("aria-label"),
        [x, y],
      );
      assert.equal(target, folder.name, "Hover must leave the folder name clickable");
      await page.mouse.click(x, y);
      await page.getByRole("heading", { name: folder.name, exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("folder"), folder.id);
    }
    await inside(root);
    await click("Actions for " + folder.name);
    for (const name of ["Share", "Copy link", "View details"]) {
      await page.getByRole("menuitem", { name, exact: true }).waitFor();
    }
    await page.keyboard.press("Escape");
    console.log(engine, "Folder title clicks open both compact layouts with sharing, links and details in the menu");
  } finally {
    await owner.post("/display", display);
  }
}

async function sharedShortcut() {
  const root = await source("Shortcuts"),
    name = "Trip itinerary " + tag + ".txt",
    alias = "Workshop " + tag;
  const folder = await owner.post("/folders", { space: "private", parent: root.id, name: "For colleagues " + tag });
  const marker = "Library reading room " + tag;
  const item = await upload(name, Buffer.from(marker), { space: "private", folder: root.id }, owner);
  const grant = async (id) =>
    (await owner.post("/items/" + id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" })).share.id;
  await grant(folder.id);
  const other = await browser.newPage({
    viewport: { width: 354, height: 799 },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": "member" },
  });
  other.setDefaultTimeout(15000);
  other.on("pageerror", (e) => errors.push(e.message));
  const box = other.getByRole("region", { name: "Folder shortcuts" });
  const destination = origin + "/files?folder=" + folder.id;
  const list = () => member.post("/actions", { op: "shortcuts", location: folder.id });
  try {
    await inside(root);
    await label("Select " + name).check();
    await btn(name).focus();
    await page.keyboard.press("Control+c");
    await btn("Paste here").waitFor();
    await click(folder.name);
    await page.getByRole("heading", { name: folder.name, exact: true }).waitFor();
    await click("Paste as shortcut");
    const option = page.getByRole("checkbox", { name: "Show shortcuts to others in this location", exact: true });
    assert.equal(await option.isChecked(), false);
    await option.check();
    await dialog.getByText("Folder shortcut", { exact: true }).waitFor();
    await snap("folder-shortcut-review");
    await click("Add shortcuts 1", dialog);
    await click("Done", dialog);
    await click("Clear clipboard");
    const shortcuts = page.getByRole("region", { name: "Folder shortcuts" });
    await click("Rename shortcut " + name, shortcuts);
    await label("Shortcut name").fill(alias);
    await click("Save name", dialog);
    await shortcuts.getByText(alias).waitFor();
    await other.goto(destination);
    await other.getByRole("heading", { name: folder.name, exact: true }).waitFor();
    assert.deepEqual(await list(), []);
    assert.equal(await box.count(), 0);
    await member.request("/files/" + item.id, undefined, 404);
    const access = await grant(item.id);
    await other.reload();
    await box.getByText(alias).waitFor();
    await other.getByRole("heading", { name: "No files stored here", exact: true }).waitFor();
    assert.equal(await other.getByText(/Drag files or a folder/).count(), 0);
    assert.equal(await other.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await box.getByRole("button").count(), 1);
    if (process.env.FILES_CAPTURE_DIR)
      await other.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/filing-" + engine + "-folder-shortcut.png" });
    await box.getByRole("button").click();
    await other.getByText(marker, { exact: true }).first().waitFor();
    await click("Close preview", other);
    await box.waitFor();
    await owner.post("/shares/" + access + "/revoke");
    // A stale tab has no usable copy of the target or independent grant.
    if (await box.count()) await box.getByRole("button").click();
    await box.waitFor({ state: "hidden" });
    assert.deepEqual(await list(), []);
    assert.equal(await other.getByText(marker, { exact: true }).count(), 0);
    await click("Remove shortcut " + alias, shortcuts);
    await click("Cancel", dialog);
    await click("Remove shortcut " + alias, shortcuts);
    await click("Remove shortcut", dialog);
    await shortcuts.waitFor({ state: "hidden" });
    assert.equal((await owner.get("/files/" + item.id)).item.name, name);
    console.log(
      engine,
      "Opt-in folder shortcut, label, concealed target, mobile viewer, stale access rejection, removal and intact original passed",
    );
  } catch (e) {
    console.error((await other.locator("body").innerText()).slice(-460));
    throw e;
  } finally {
    await other.close();
  }
}
