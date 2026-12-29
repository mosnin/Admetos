// Start with a cold tab. Preparing a file is the only online action in that
// tab before editing. All the editors, WASM and workers must be ready then.
import { chromium, firefox, webkit } from "playwright-core";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { as, origin, upload } from "./local-client.mjs";
import { pdf, zip } from "./fixtures.mjs";
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const tag = randomUUID().slice(0, 7),
  owner = as("owner"),
  member = as("member");
const folder = await owner.post("/folders", { name: "Fieldwork " + tag, space: "private" });
const url = origin + "/files?folder=" + folder.id;
const errors = [];
const make = async () => {
  const ctx = await browser.newContext({ viewport: { width: 1380, height: 934 }, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(18000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  return page;
};
let p;
const btn = (name) => p.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const field = (name) => p.getByLabel(name, { exact: true });
const body = () => p.getByRole("textbox", { name: "Document body" });
const write = async (value) => {
  await body().focus();
  await p.keyboard.press("Control+End");
  await p.keyboard.insertText(value);
};
const cell = (key) => p.getByRole("gridcell", { name: key, exact: true });
const input = async (key, value) => {
  await cell(key).click();
  await field("Formula bar").fill(value);
  await field("Formula bar").press("Enter");
};
const create = async (type, format, extension, fill) => {
  const name = "Dunes " + tag + "." + extension;
  if (p.url() !== url) await p.goto(url);
  await p.waitForLoadState("networkidle");
  await click("New");
  await p.getByRole("menuitem", { name: format, exact: true }).click();
  await field("File name").fill(name);
  await fill();
  await click("Create " + type);
  await btn("Create " + type).waitFor({ state: "detached" });
  await p.locator(".files-viewer .writer-page,.files-viewer .files-sheet,.files-viewer .deck-reader").first().waitFor();
  await p.waitForLoadState("networkidle");
  const item = (await owner.get("?folder=" + folder.id)).items.find((i) => i.name === name);
  assert(item?.id, name);
  return item;
};
const snap = async (key) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + key + ".png" });
};
const prepare = async ({ name }) => {
  await click("Actions for " + name);
  await p.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
  await click("Save in this tab");
  await p.getByText("Available offline in this tab.", { exact: true }).waitFor();
  await click("Done");
};
const open = ({ name }) => p.locator(".files-offline-name").filter({ hasText: name }).click();
const edit = async (file) => {
  await open(file);
  await click(file.name.endsWith(".pdf") ? "Fill form" : "Edit offline");
  await btn("Queue changes").waitFor();
  for (const label of ["Edit together", "Save version", "Make a copy"]) assert.equal(await btn(label).count(), 0);
};
const queue = async () => {
  await click("Queue changes");
  await p.getByText("Changes kept in this tab.", { exact: false }).waitFor();
};
const publish = async (file) => {
  await open(file);
  await click("Save version");
  await click("Save to Files");
  await p.getByText(/Version saved\. Choose/).waitFor();
  assert.equal((await owner.get("/files/" + file.id)).version, 2);
};
const drafts = () => owner.post("/actions", { op: "drafts" });
const local = async () =>
  zip({
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    "word/document.xml":
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Tide levels</w:t></w:r></w:p></w:body></w:document>',
  });
try {
  p = await make();
  const doc = await create("document", "Document · Word", "docx", () => write("Sand survey"));
  const book = await create("workbook", "Workbook · Excel", "xlsx", () => input("A1", "9"));
  const slides = await create("presentation", "Presentation · PowerPoint", "pptx", () => field("Object text").fill("Low tide"));
  await p.context().close();
  const foreign = await upload("Recorded levels " + tag + ".docx", await local(), { folder: folder.id });
  const form = await upload("Permit " + tag + ".pdf", pdf("Survey permit", { field: "text" }), { folder: folder.id });
  const previous = await drafts();
  p = await make();
  for (const file of [book, doc, slides, form, foreign]) await prepare(file);
  await p.waitForLoadState("networkidle");
  const sent = [],
    missing = [];
  let disconnected = true;
  p.context().on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && path.endsWith("/drafts")) sent.push(path);
    if (disconnected && /(\.wasm|\.css|\.m?js)$/.test(path)) missing.push(path);
  });
  await p.context().setOffline(true);
  await click("Open offline files");
  await edit(book);
  await input("B1", "3");
  await input("C1", "=A1*B1");
  await cell("C1").filter({ hasText: "27" }).waitFor();
  await snap("offline-formula");
  await queue();
  await edit(book);
  await cell("C1").filter({ hasText: "27" }).waitFor();
  await input("B1", "4");
  await cell("C1").filter({ hasText: "36" }).waitFor();
  await queue();
  await edit(slides);
  await field("Object text").fill("Spring tide");
  await queue();
  await edit(slides);
  assert.equal(await field("Object text").inputValue(), "Spring tide");
  await click("Cancel");
  await click("Close offline preview");
  await edit(form);
  await field("Researcher").fill("Robin Field");
  await queue();
  await edit(form);
  assert.equal(await field("Researcher").inputValue(), "Robin Field");
  await click("Cancel");
  await click("Close offline preview");
  await edit(foreign);
  await field("Paragraph 1").fill("Evening tide");
  await queue();
  await edit(doc);
  assert.equal(await btn("Link to a file").count(), 0);
  await write(" · Morning observations");
  await snap("offline-document");
  const newer = await upload(doc.name, await local(), { replace: doc.id, baseVersionId: doc.versionId });
  assert.deepEqual(missing, []);
  disconnected = false;
  await Promise.all([p.waitForResponse((r) => r.url().endsWith("/api/drive/files/" + doc.id) && r.ok()), p.context().setOffline(false)]);
  await p.waitForLoadState("networkidle");
  await body().filter({ hasText: "Morning observations" }).waitFor();
  await queue();
  assert.deepEqual(await drafts(), previous);
  assert.deepEqual(sent, []);
  await open(doc);
  await p.getByText(/A newer version is online/).waitFor();
  assert.equal(await btn("Save version").count(), 0);
  await click("Save private copy");
  await click("Save to Files");
  await p.getByText(/Private copy saved/).waitFor();
  assert.equal((await owner.get("/files/" + doc.id)).item.versionId, newer.versionId);
  const copy = (await owner.get("?view=search&q=" + tag)).items.find((i) => i.name === "Offline copy - " + doc.name);
  assert(copy);
  await member.request("/files/" + copy.id, undefined, 404);
  for (const file of [book, slides, foreign, form]) await publish(file);
  await click("Done");
  for (const [file, action, check] of [
    [copy, "Edit document", async () => body().filter({ hasText: "Morning observations" }).waitFor()],
    [form, "Fill form", async () => assert.equal(await field("Researcher").inputValue(), "Robin Field")],
    [foreign, "Edit document", async () => assert.equal(await field("Paragraph 1").inputValue(), "Evening tide")],
    [book, "Edit workbook", async () => cell("C1").filter({ hasText: "36" }).waitFor()],
    [slides, "Edit slides", async () => assert.equal(await field("Object text").inputValue(), "Spring tide")],
  ]) {
    await p.waitForLoadState("networkidle");
    await p.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
    await click(action);
    await check();
    await click("Cancel");
    await btn(action).waitFor();
    await p
      .locator(
        ".files-viewer .writer-page,.files-viewer .files-paper,.files-viewer .files-sheet,.files-viewer .deck-reader,.files-viewer .pdf-letters",
      )
      .first()
      .waitFor();
  }
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Cold offline Word, Excel formulas, slides, external document, PDF form, re-edit, encrypted queue, online conflict copy and published formats passed",
  );
} catch (e) {
  console.error((await p?.locator("body").innerText())?.slice(-970), errors.slice(-3));
  if (p) await snap("offline-office-error-" + engine).catch(() => {});
  throw e;
} finally {
  await browser.close();
}
