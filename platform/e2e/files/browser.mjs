// Browser smoke test for the real shell build and loopback Workers. The two
// HTTPS origins are virtual inside the browser. No requests leave loopback.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sdk } from "./browser-sdk.mjs";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

import { origin as server } from "./local-client.mjs";
const app = "https://notes.example.test";
const files = "https://files.example.test";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  headless: true,
});
const ctx = await browser.newContext({ viewport: { width: 1330, height: 900 }, reducedMotion: "reduce" });
ctx.setDefaultTimeout(10000);
const errors = [];
ctx.on("page", (page) => page.on("pageerror", (e) => errors.push(e.message)));
const run = randomUUID().slice(0, 8);
const title = "Field notes " + run + ".md";
const folder = "Feedback " + run;
const csv = "Forecast " + run + ".csv";
const btn = (scope, name) => scope.getByRole("button", { name, exact: true });
const item = (scope, name) => scope.getByRole("menuitem", { name, exact: true });
const input = (scope, label) => scope.getByLabel(label, { exact: true });
const browserPage = async (page, path = "/files") => {
  await page.goto(server + path, { waitUntil: "domcontentloaded" });
  await page.locator(".files-browser").waitFor();
};

const routePicker = async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin === app) {
    if (sdk(url.pathname)) return route.fulfill(sdk(url.pathname));
    return route.fulfill({
      contentType: "text/html",
      body:
        '<!doctype html><button>Choose file</button><output></output><script type="module">' +
        'import { pickFile } from "/sdk.js"; const query=new URLSearchParams(location.search);' +
        'document.querySelector("button").onclick=async()=>{document.querySelector("output").textContent=JSON.stringify(' +
        'await pickFile({app:query.get("app"),workspace:"org_studio",mode:query.get("mode"),webOrigin:"' +
        files +
        '"}));};</script>',
    });
  }
  if (url.origin !== files) return route.abort();
  const headers = { ...request.headers(), "accept-encoding": "identity" };
  if (headers.origin === files) headers.origin = server;
  delete headers.host;
  const response = await ctx.request.fetch(server + url.pathname + url.search, {
    method: request.method(),
    headers,
    data: request.postDataBuffer() ?? undefined,
    maxRedirects: 0,
  });
  await route.fulfill({ response });
  await response.dispose();
};

async function edit(page) {
  const click = async (name) => btn(page, name).click();
  await browserPage(page, "/drive");
  await page.waitForURL(server + "/files");
  await click("New");
  await item(page,"New folder").click();
  const field = input(page, "Name");
  await field.fill("Draft " + run);
  await field.press("Enter");
  await btn(page, "Draft " + run).press("F2");
  await field.fill(folder);
  await field.press("Enter");
  await click(folder);
  await page.getByText("This folder is empty").waitFor();
  async function create(kind, name) {
    await click("New");
    await item(page, kind).click();
    await input(page, "File name").fill(name);
  }
  await create("Document · Markdown", title);
  const body = input(page, "Document content");
  await body.fill("Field notes\n\nA sunny morning in " + run);
  await body.evaluate((el) => el.setSelectionRange(0, 0));
  await click("Title");
  await body.evaluate((el) => {
    const start = el.value.indexOf("sunny");
    el.setSelectionRange(start, start + 5);
  });
  await body.press("Control+b");
  assert.equal(await body.inputValue(), "# Field notes\n\nA **sunny** morning in " + run);
  await body.press("Control+z");
  assert.equal(await body.inputValue(), "# Field notes\n\nA sunny morning in " + run);
  await body.evaluate((el) => {
    const start = el.value.indexOf("sunny");
    el.setSelectionRange(start, start + 5);
  });
  await click("Bold");
  await click("Preview");
  await page.locator(".files-paper strong").waitFor();
  await click("Create");
  const preview = page.locator(".files-viewer");
  const history = page.locator(".files-versions");
  await preview.getByText("Field notes", { exact: true }).waitFor();
  await click("Edit file");
  await input(page, "Document content").fill("# New entry");
  await click("Save version");
  await preview.getByText("New entry", { exact: true }).waitFor();
  await click("Details");
  await history.getByText(/Version 2/).waitFor();
  await history.getByRole("button", { name: /Version 1/ }).click();
  await preview.getByText("Field notes", { exact: true }).waitFor();
  const [oldVersion] = await Promise.all([page.waitForEvent("download"), preview.getByRole("link", { name: "Download v1" }).click()]);
  assert.equal(await readFile(await oldVersion.path(), "utf8"), "# Field notes\n\nA **sunny** morning in " + run);
  await click("Back to current");
  await history.getByRole("button", { name: /Restore/ }).click();
  await btn(page.getByRole("dialog", { name: "Restore version" }), "Restore").click();
  await history.getByText(/Version 3/).waitFor();
  await click("Close preview");
  await create("Spreadsheet · CSV", csv);
  await input(page, "A1").fill("Team, region");
  await input(page, "B1").fill("Forecast");
  await input(page, "A2").fill("Design");
  await input(page, "B2").fill("800");
  await input(page, "A3").fill("Operations");
  await input(page, "B3").fill("72");
  await click("Sort rows…");
  await btn(page.getByRole("dialog", { name: "Sort rows" }), "Sort rows").click();
  assert.equal(await input(page, "A2").inputValue(), "Operations");
  assert.equal(await input(page, "B2").inputValue(), "72");
  await click("Undo sort");
  assert.equal(await input(page, "A2").inputValue(), "Design");
  await click("Create");
  await preview.getByText("Team, region", { exact: true }).waitFor();
  await click("Edit sheet");
  await input(page, "B2").fill("970");
  await click("Save version");
  await preview.getByText("970", { exact: true }).waitFor();
  await click("Close preview");
  await click("Star " + csv);
  await btn(page, "Unstar " + csv).waitFor();
  await click("Starred");
  await btn(page, csv).waitFor();
  await click("Recent");
  await btn(page, title).waitFor();
  const search = page.getByRole("searchbox");
  await search.fill("morning in " + run);
  await page.getByRole("heading", { name: "Search results" }).waitFor();
  await btn(page, title).waitFor();
  await click("Clear search");
  await page.getByRole("heading", { name: "Recent", exact: true }).waitFor();
  await click("Filters for advanced search");
  const find = page.getByRole("dialog", { name: "Advanced search" });
  await find.getByLabel("Words or file name").fill(run);
  await find.getByLabel("File type").selectOption("sheet");
  await find.getByLabel("Added by").selectOption("me");
  await find.getByLabel("Starred only").check();
  // The spreadsheet is already in Recent. Its visibility alone cannot tell
  // us whether the new search has returned or the old list is still visible.
  const query = run + " type:sheet by:me is:starred";
  const [result] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/drive" && url.searchParams.get("view") === "search" && url.searchParams.get("q") === query;
    }),
    btn(find, "Search").click(),
  ]);
  assert.equal(result.status(), 200);
  assert.deepEqual((await result.json()).items.map((entry) => entry.name), [csv]);
  const checkSearch = async () => {
    await page.getByRole("heading", { name: "Search results", exact: true }).waitFor();
    await btn(page, csv).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("q"), query);
    assert.equal(await search.inputValue(), query);
    assert.equal(await btn(page, title).count(), 0);
  };
  await checkSearch();
  await page.reload();
  await checkSearch();
  await click("Clear search");
  await click("Studio workspace");
  await click(folder);
  const select = async (name) => input(page, "Select " + name).check();
  await select(title);
  await select(csv);
  await click("Move to trash");
  await btn(page, "Undo").waitFor();
  await btn(page, title).waitFor({ state: "detached" });
  await click("Undo");
  await btn(page, title).waitFor();
  await select(title);
  await select(csv);
  const [download] = await Promise.all([page.waitForEvent("download"), click("Download")]);
  assert.equal(download.suggestedFilename(), "Files.zip");
  const data = await readFile(await download.path());
  assert(data.includes(Buffer.from(title)) && data.includes(Buffer.from(csv)));
  console.log("Folder create/rename, document and sheet editing, versions, search, selection, ZIP and undo passed");
}

// Keep the first part in flight while the user leaves Files. Pause must
// finish that part, and Resume must reuse its acknowledgement.
async function transfer(page) {
  const file = "Background " + run + ".txt";
  const contents = "Kept my place " + run;
  const held = Promise.withResolvers();
  const parts = "**/api/drive/uploads/*/parts/*";
  let count = 0;
  await page.route(parts, async (route) => {
    count++;
    await held.promise;
    await route.continue();
  });
  const queue = page.getByRole("complementary", { name: "Uploads" });
  try {
    const sending = page.waitForRequest(parts);
    await input(page, "Upload files").setInputFiles({ name: file, mimeType: "text/plain", buffer: Buffer.from(contents) });
    await sending;
    await btn(queue, "Pause").click();
    await page.getByRole("link", { name: "Home", exact: true }).click();
    await page.waitForURL(server + "/");
    await queue.getByText(file, { exact: true }).waitFor();
    held.resolve();
    await btn(queue, "Resume").click();
    await queue.getByText(/Uploaded ·/).waitFor();
    await page.getByRole("link", { name: "Files", exact: true }).click();
    await btn(page, folder).click();
    await btn(page, file).click();
    await page.locator(".files-viewer").getByText(contents, { exact: true }).waitFor();
    await btn(page, "Close preview").click();
    await btn(queue, "Dismiss").click();
    assert.equal(count, 1);
  } finally {
    held.resolve();
    await page.unroute(parts);
  }
  console.log("Upload queue survives shell navigation and resumes without retransmitting");
}

async function conflicts(page) {
  const second = await ctx.newPage();
  await btn(page, title).click();
  await btn(page, "Edit file").click();
  await browserPage(second, "/files");
  await btn(second, folder).click();
  await btn(second, title).click();
  await btn(second, "Edit file").click();
  await input(page, "Document content").fill("# First editor " + run);
  await input(second, "Document content").fill("# Other editor " + run);
  await btn(page, "Save version").click();
  await page
    .locator(".files-paper")
    .getByText("First editor " + run)
    .waitFor();
  await btn(page, "Close preview").click();
  await btn(second, "Save version").click();
  await second.getByText(/The original changed/).waitFor();
  assert.equal(await input(second, "Document content").inputValue(), "# Other editor " + run);
  await btn(second, "Save copy").click();
  await second
    .locator(".files-paper")
    .getByText("Other editor " + run)
    .waitFor();
  await second.close();
  await browserPage(page, "/files?space=private");
  await btn(page, "Copy of " + title).waitFor();
  await browserPage(page);
  await btn(page, folder).click();
  await btn(page, title).click();
  await page
    .locator(".files-paper")
    .getByText("First editor " + run)
    .waitFor();
  await btn(page, "Close preview").click();
  console.log("Two editors preserve the current version and save conflicting edits privately");
}

async function storage(page) {
  await btn(page, "Storage").click();
  const limits = async () => {
    await btn(page, "Change storage limit").click();
    const dialog = page.getByRole("dialog", { name: "Change storage limit" });
    const value = input(dialog, "Storage limit in GiB");
    const save = btn(dialog, "Save limit");
    return { dialog, value, save };
  };
  const usage = async () => (await ctx.request.get(server + "/api/drive/usage")).json();
  const before = await usage();
  const limit = await limits();
  await limit.value.fill("0");
  assert(await limit.save.isDisabled());
  await limit.dialog.getByText(/must cover/).waitFor();
  const reduced = before.quota === 1024 ** 3 ? 2 : 1;
  try {
    await limit.value.fill(String(reduced));
    await limit.save.click();
    await page.getByText("Limit saved").waitFor();
    assert.equal((await usage()).quota, reduced * 1024 ** 3);
    const restore = await limits();
    await restore.value.fill(String(before.quota / 1024 ** 3));
    await restore.save.click();
    await page.getByText("Limit saved").waitFor();
    assert.equal((await usage()).quota, before.quota);
  } finally {
    if ((await usage()).quota !== before.quota) {
      await ctx.request.post(server + "/api/drive/quota", { headers: { Origin: server }, data: { bytes: before.quota } });
    }
  }
  await btn(page, "Studio workspace").click();
  const name = "Discard " + run;
  await btn(page,"New").click();
  await item(page,"New folder").click();
  await input(page, "Name").fill(name);
  await input(page, "Name").press("Enter");
  await btn(page, name).click();
  // A hidden file input is also present at the root during navigation.
  // Exercise the destination's visible picker and verify the chosen parent.
  await page.getByRole("heading", { name, exact: true }).waitFor();
  await page.getByText("This folder is empty").waitFor();
  await btn(page, "New").click();
  const upload = page.waitForEvent("filechooser");
  await item(page, "Upload files").click();
  await (await upload).setFiles({ name: "Delete.txt", mimeType: "text/plain", buffer: Buffer.from("Delete " + run) });
  await btn(page, "Delete.txt").waitFor();
  await btn(page.getByRole("complementary", { name: "Uploads" }), "Dismiss").click();
  assert((await usage()).bytes > before.bytes);
  await btn(page.getByRole("navigation", { name: "Folder path" }), "Studio workspace").click();
  const select = () => input(page, "Select " + name).check();
  await select();
  await btn(page, "Move to trash").click();
  await btn(page, "Undo").waitFor();
  await btn(page, "Trash").click();
  await select();
  await btn(page, "Delete forever").click();
  const confirm = page.getByRole("dialog", { name: "Delete forever" });
  await btn(confirm, "Cancel").click();
  assert((await usage()).bytes > before.bytes);
  if (!(await input(page, "Select " + name).isChecked())) await select();
  await btn(page, "Delete forever").click();
  await btn(confirm, "Delete forever").click();
  await page.getByText(/2 items deleted/).waitFor();
  await input(page, "Select " + name).waitFor({ state: "detached" });
  assert.equal((await usage()).bytes, before.bytes);
  console.log("Manager quota validation and permanent deletion with cancellation and storage release passed");
}

async function copyAndDownload(page) {
  const name = "Personal " + run;
  await input(page, "Select " + title).check();
  await btn(page, "Copy").click();
  const dialog = page.getByRole("dialog", { name: "Copy " + title });
  const where = dialog.getByRole("combobox", { name: "Copy to" });
  assert.equal(await where.inputValue(), "private");
  await where.selectOption({ label: "Workspace" });
  await dialog.getByText(/Everyone in the workspace/).waitFor();
  await where.selectOption({ label: "Only me" });
  await btn(dialog, "New folder").click();
  await input(dialog, "New folder name").fill(name);
  await btn(dialog, "Create").click();
  await dialog.getByText(name, { exact: true }).waitFor();
  await btn(dialog, "Copy here").click();
  const review=page.getByRole("dialog",{name:"Copy · 1 item"});
  await review.getByText(title,{exact:true}).waitFor();
  await btn(review,"Copy 1").click();
  await btn(page.getByRole("dialog",{name:"Copy results"}),"Done").click();
  await page.getByText("1 completed", { exact: true }).waitFor();
  await browserPage(page, "/files?space=private");
  await btn(page, name).waitFor();
  await input(page, "Select " + name).check();
  await input(page, "Select Copy of " + title).check();
  const [download] = await Promise.all([page.waitForEvent("download"), btn(page, "Download").click()]);
  const zip = await readFile(await download.path());
  assert(zip.includes(Buffer.from(name + "/" + title)));
  assert(zip.includes(Buffer.from("Copy of " + title)));
  assert(zip.includes(Buffer.from("First editor " + run)));
  assert(zip.includes(Buffer.from("Other editor " + run)));
  console.log("App attachment to a new private folder, copy permissions and mixed file/folder ZIP passed");
}

async function appearance(page) {
  await browserPage(page);
  await btn(page, "Actions for " + folder).click();
  await item(page, "Folder color…").click();
  const dialog = page.getByRole("dialog", { name: "Folder color" });
  await btn(dialog, "Teal").click();
  const color = () =>
    page.locator(".files-entry").filter({has:btn(page,folder)})
      .locator(".files-type")
      .evaluate((n) => getComputedStyle(n).color);
  const save = async (action) => {
    const [saved] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/drive/display")),
      action(),
    ]);
    assert.equal(saved.status(), 200);
  };
  await save(() => btn(page, "Grid").click());
  await page.getByRole("button",{name:/^Sort files/}).click();
  await save(() => page.getByRole("menuitemradio", { name: "File size", exact: true }).click());
  await page.reload();
  await page.locator('.files-browser[data-layout="grid"]').waitFor();
  assert.match(await page.getByRole("button",{name:/^Sort files/}).textContent(), /File size ↓/);
  assert.equal(await color(), "rgb(25, 150, 135)");
  await save(() => btn(page, "List").click());
  await page.getByRole("button",{name:/^Sort files/}).click();
  await save(() => page.getByRole("menuitemradio", { name: "Name", exact: true }).click());
  console.log("Personal folder color, layout and sort order survived reload");
}

async function pick(page, mode, product = "notes") {
  await page.goto(app + "/?app=" + product + "&mode=" + mode);
  const popupPromise = page.waitForEvent("popup");
  await btn(page, "Choose file").click();
  const popup = await popupPromise;
  await popup.locator(".files-browser").waitFor();
  if (product !== "notes") {
    await popup.getByText(/couldn’t be verified/).waitFor();
    assert.equal(await btn(popup, "Choose file").count(), 0);
    await popup.close();
  } else {
    await popup.getByText("Choose a file for Notes").waitFor();
    await btn(popup, folder).click();
    await input(popup, "Select " + title).check();
    await btn(popup, "Choose file").click();
    await popup
      .getByRole("dialog")
      .getByText(/notes\.example\.test/)
      .waitFor();
    assert.equal(await page.locator("output").textContent(), "");
    await btn(popup.getByRole("dialog"), mode === "copy" ? "Send copy" : "Use file").click();
  }
  await page.waitForFunction(() => document.querySelector("output").textContent !== "");
  return JSON.parse(await page.locator("output").textContent());
}

try {
  const web = await ctx.newPage();
  await edit(web);
  await transfer(web);
  await conflicts(web);
  await storage(web);
  await ctx.route("https://**/*", routePicker);
  const client = await ctx.newPage();
  const reference = await pick(client, "reference");
  assert.equal(reference.name, title);
  assert.deepEqual(Object.keys(reference).sort(), ["bytes", "id", "mediaType", "name", "tracking", "urn", "versionId","workspace"]);
  const copy = await pick(client, "copy");
  assert.equal(copy.name, title);
  assert.notEqual(copy.id, reference.id);
  assert.equal(await pick(client, "copy", "unknown"), null);
  await browserPage(web, "/files?view=apps");
  await btn(web, title).waitFor();
  await input(web, "Select " + title).check();
  await btn(web, "Move to trash").click();
  await btn(web, "Undo").waitFor();
  await btn(web, "Trash").click();
  await input(web, "Space").selectOption({ label: "App files" });
  await input(web, "Select " + title).check();
  await btn(web, "Restore").click();
  await input(web, "Select " + title).waitFor({ state: "detached" });
  await btn(web, "App files").click();
  await btn(web, title).waitFor();
  await copyAndDownload(web);
  await appearance(web);
  assert.deepEqual(errors, []);
  console.log("Cross-origin SDK picker, consent, reference, separate attachment, unverified app and app browsing passed");
} finally {
  await browser.close();
}
