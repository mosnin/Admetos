import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { zip } from "./fixtures.mjs";
const src = process.env.FILES_OFFICE_DIR;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1340, height: 860 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(16000);
const owner = as("owner");
const btn = (name) => page.getByRole("button", { name, exact: true }),
  click = (name) => btn(name).click();
const field = (name) => page.getByLabel(name, { exact: true });
const editor = page.locator(".files-window[data-editor=true]");
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, name + ".png") });
};
const folder = await owner.post("/folders", { parent: null, name: "Round trip " + randomUUID().slice(0, 7), space: "private" });
const start = async (name, action, bytes) => {
  const input = bytes ?? (await readFile(join(src, name)));
  const file = await upload(name, input, { folder: folder.id, space: "private" });
  await page.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
  await click(action);
  await editor.waitFor();
  return { name, input, file };
};
const save = async ({ file, name, input }) => {
  await click("Save version");
  await editor.waitFor({ state: "hidden" });
  const next = (await owner.get("/files/" + file.id)).item;
  assert.notEqual(next.versionId, file.versionId);
  assert.equal(next.name, name);
  const bytes = async (versionId) =>
    Buffer.from(await (await owner.request("/files/" + file.id + "/content?v=" + versionId + "&download=1")).arrayBuffer());
  assert.deepEqual(await bytes(file.versionId), Buffer.from(input));
  const output = await bytes(next.versionId);
  assert.notDeepEqual(output, Buffer.from(input));
  if (src) await writeFile(join(src, "Saved " + name), output);
  return next;
};
const minimal = (extra = {}) =>
  zip({
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    "word/document.xml":
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>First topic</w:t></w:r></w:p></w:body></w:document>',
    ...extra,
  });
try {
  const conflict = await start("Early draft.docx", "Edit document", await minimal());
  await field("Paragraph 1").fill("A competing change");
  await click("Cancel");
  await click("Keep editing");
  assert.equal(await field("Paragraph 1").inputValue(), "A competing change");
  await upload(conflict.name, await minimal({ "word/notes.xml": "<notes/>" }), {
    folder: folder.id,
    space: "private",
    replace: conflict.file.id,
    baseVersionId: conflict.file.versionId,
  });
  await click("Save version");
  await page.getByText(/A newer version exists/).waitFor();
  await snap("office-conflict");
  await field("Copy name").fill("Keep " + folder.id + ".docx");
  await click("Save copy");
  await editor.waitFor({ state: "hidden" });
  const copy = (await owner.get("?space=private")).items.find((r) => r.name === "Keep " + folder.id + ".docx");
  assert(copy && copy.id !== conflict.file.id);
  const unsafe = await start("Protected.docx", "Edit document", await minimal({ "word/vbaProject.bin": "placeholder" }));
  await editor.getByText(/needs another editor/).waitFor();
  assert(await btn("Save version").isDisabled());
  await click("Cancel");
  if (src) {
    const excel = await start("Visitor totals.xlsx", "Edit workbook");
    assert.equal(await field("A2").inputValue(), "April");
    await field("B2").fill("Invalid");
    assert(await btn("Save version").isDisabled());
    await field("B2").fill("108");
    await field("A2").fill("Early April");
    await field("Section").selectOption({ label: "Rates" });
    await field("B2").fill("24.85");
    await click("Review changes · 3");
    await snap("excel-edit");
    await save(excel);
    if ((await owner.get("/usage")).renderer) {
      await click("Page layout");
      await page.locator(".pdf-letters span").filter({ hasText: "1002" }).first().waitFor();
      console.log("Private renderer recalculated and displayed the edited workbook");
    } else {
      await page.locator(".files-stage").getByText("Early April",{exact:true}).first().waitFor();
      assert.equal(await btn("Page layout").count(),0);
      console.log("Worksheet preview reopened with the edited cell and without renderer-dependent controls");
    }
    const doc = await start("Field report.docx", "Edit document");
    await field("Paragraph 1").fill("Summer research report");
    await snap("word-edit");
    await save(doc);
    const deck = await start("Harbor.pptx", "Edit slides");
    await field("Paragraph 1").fill("Tour of the harbor");
    await save(deck);
    const pdf = await start("Registration.pdf", "Fill form");
    await field("name").fill("Robin Turner");
    await field("materials").check();
    await field("day").selectOption({ label: "Tuesday" });
    await snap("form");
    await save(pdf);
    await click("Fill form");
    assert.equal(await field("name").inputValue(), "Robin Turner");
    assert(await field("materials").isChecked());
    assert.equal(await field("day").inputValue(), "Tuesday");
    await click("Cancel");
  }
  assert.deepEqual(errors, []);
  console.log(
    "Office conflict and copy, protected-package refusal" + (src ? ", workbook formulas, Word, PowerPoint and PDF fields" : "") + " passed",
  );
} catch (error) {
  console.error((await page.locator("body").innerText()).slice(-860), errors);
  await snap("structured-error");
  throw error;
} finally {
  await browser.close();
}
