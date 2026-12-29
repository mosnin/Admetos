import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { zip, pdf } from "./fixtures.mjs";

const who = as("owner"),
  member = as("member"),
  tag = randomUUID().slice(0, 6);
const word = "Seabird" + tag;
const r = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const s = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const p = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const a = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const shared = await zip({
  "xl/workbook.xml": `<workbook ${s} ${r}><sheets><sheet name="Summary" sheetId="1" r:id="start"/><sheet state="hidden" name="Private" r:id="secret"/><sheet name="Conservation" r:id="sites"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels":
    '<Relationships><Relationship Id="sites" Target="/xl/worksheets/sheet2.xml"/><Relationship Id="start" Target="worksheets/sheet6.xml"/><Relationship Id="secret" Target="worksheets/sheet3.xml"/></Relationships>',
  "xl/sharedStrings.xml": `<sst ${s}><si><t>Unreferenced${tag}</t></si><si><r><t>${word} </t></r><r><t>nesting area</t></r></si></sst>`,
  "xl/worksheets/sheet2.xml": `<worksheet ${s}><sheetData><row r="1"><c t="inlineStr"><is><t>Site 🌿</t></is></c></row><row r="34"><c r="B34" t="inlineStr"><is><t>Harbour</t></is></c><c r="E34" t="s"><v>1</v></c></row></sheetData></worksheet>`,
  "xl/worksheets/sheet3.xml": `<worksheet ${s}><sheetData><row><c t="inlineStr"><is><t>Restricted${tag}</t></is></c></row></sheetData></worksheet>`,
  "xl/worksheets/sheet6.xml": `<worksheet ${s}><sheetData><row><c t="inlineStr"><is><t>Sites</t></is></c></row></sheetData></worksheet>`,
});
const deck = await zip({
  "ppt/slides/slide2.xml": `<p:sld ${p} ${a}><p:cSld><a:p><a:r><a:t>This slide appears first</a:t></a:r></a:p></p:cSld></p:sld>`,
  "ppt/slides/slide1.xml": `<p:sld ${p} ${a}><p:cSld><a:p><a:r><a:t>${word} survey</a:t></a:r></a:p></p:cSld></p:sld>`,
  "ppt/presentation.xml": `<p:presentation ${p} ${r}><p:sldIdLst><p:sldId id="310" r:id="two"/><p:sldId id="311" r:id="one"/></p:sldIdLst></p:presentation>`,
  "ppt/_rels/presentation.xml.rels":
    '<Relationships><Relationship Id="one" Target="slides/slide1.xml"/><Relationship Id="two" Target="slides/slide2.xml"/></Relationships>',
});
const doc = await zip({
  "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Conservation survey</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>${word} migration route</w:t></w:r></w:p></w:body></w:document>`,
});
const rows = [];
for (const [name, data, kind, num, label] of [
  ["Nesting sites " + tag + ".xlsx", shared, "worksheet", 2, "Conservation · E34"],
  ["Survey briefing " + tag + ".pptx", deck, "slide", 2, "Slide 2"],
  ["Migration " + tag + ".docx", doc, "paragraph", 3, "Paragraph 3"],
  ["Field notes " + tag + ".pdf", pdf(word + " on the coast"), "page", 2, "Page 2"],
]) {
  const file = await upload(name, data, { space: "private" });
  rows.push({ file, name, kind, num, label });
}
const list = async (q, actor = who) => (await actor.get("?view=search&q=" + encodeURIComponent(q))).items;
let matches = [];
for (let i = 0; i < 60; i++) {
  matches = await list(word);
  if (matches.length === 4) break;
  await pause(350);
}
assert.equal(matches.length, 4, JSON.stringify(matches.map((m) => m.name)));
for (const { file, kind, num } of rows) {
  const hit = matches.find((m) => m.id === file.id);
  assert.equal(hit.textLocation?.kind, kind, JSON.stringify(hit));
  assert.equal(hit.textLocation.number, num);
}
assert.deepEqual(
  (await list(word, member)).map((x) => x.name),
  [],
);
for (const q of ["Restricted" + tag, "Unreferenced" + tag]) assert.deepEqual(await list(q), []);
const ask = await who.post("/actions", {
  op: "evidence",
  files: rows.map(({ file: f }) => ({ id: f.id, version: f.versionId })),
  mode: "question",
  question: word,
});
assert.equal(ask.sources.length, 4);
for (const { file, kind, num } of rows) {
  const ref = ask.sources.find((s) => s.id === file.id)?.passages[0];
  assert.equal(ref?.location?.kind, kind, JSON.stringify(ref));
  assert.equal(ref.location.number, num);
  if (kind === "worksheet") assert.deepEqual(ref.location.cell, { row: 33, column: 4 });
}
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1400, height: 930 }, reducedMotion: "reduce" });
page.setDefaultTimeout(14500);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const button = (name) => page.getByRole("button", { name, exact: true });
async function inView(locator) {
  await locator.waitFor();
  const visible = await locator.evaluate(
    (element) =>
      new Promise((resolve) => {
        const done = (ok) => {
          io.disconnect();
          clearTimeout(timer);
          resolve(ok);
        };
        const io = new IntersectionObserver(
          ([entry]) => {
            if (entry.intersectionRatio > 0.65) done(true);
          },
          { threshold: [0, 0.65] },
        );
        const timer = setTimeout(() => done(false), 3000);
        io.observe(element);
      }),
  );
  assert.ok(visible, "Expected " + locator + " inside the visible reader");
}
const snap = async (key) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/located-" + engine + "-" + key + ".png", animations: "disabled" });
};
try {
  const search = origin + "/files?q=" + word;
  await page.goto(search);
  for (const { label } of rows) await page.getByText(label, { exact: true }).first().waitFor();
  const terms = page.locator(".files-match mark").filter({ hasText: word });
  assert.equal(await terms.count(), 4);
  for (const term of await terms.all()) await inView(term);
  await snap("search");
  for (const { file, name, kind, num, label } of rows) {
    if (kind === "paragraph") await page.setViewportSize({ width: 370, height: 780 });
    if (kind === "page") await page.setViewportSize({ width: 1320, height: 900 });
    await button(name).waitFor();
    await button(name).focus();
    await page.keyboard.press("Enter");
    await page.waitForURL((u) => u.searchParams.get("item") === file.urn || u.searchParams.get("item")?.endsWith(file.id));
    const url = new URL(page.url());
    assert.equal(url.searchParams.get(kind), String(num), url.href);
    assert.equal(url.searchParams.get("version"), file.versionId);
    assert.ok(!url.href.includes("Conservation"));
    if (kind === "worksheet") {
      assert.equal(url.searchParams.get("cell"), "34.5");
      const cell = page.locator('[data-highlight="true"][data-cell="33-4"]');
      await inView(cell);
      assert.ok((await cell.innerText()).includes(word));
    } else if (kind === "page") {
      await page.waitForFunction(() => document.querySelector('[aria-label="Page number"]')?.value === "2");
      await page.locator(".pdf-reader canvas").first().waitFor();
    } else {
      const marked = page.locator('[data-review-block="true"]').first();
      await inView(marked);
      assert.ok((await marked.textContent()).includes(word));
    }
    await snap(kind);
    console.log(engine, label, "opened");
    await page.goto(search);
  }
  assert.deepEqual(errors, []);
  console.log(engine, "private documents, realistic relationships, exact jumps, citations, hidden sheet and mobile paragraph passed");
} catch (e) {
  await snap("error");
  console.error(page.url(), (await page.locator("body").innerText()).slice(-860), errors);
  throw e;
} finally {
  await browser.close();
}
