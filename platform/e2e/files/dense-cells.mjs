import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { chromium, webkit, firefox } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { zip } from "./fixtures.mjs";

const tag = randomUUID().slice(0, 6),
  owner = as("owner");
const search = "Tern" + tag;
const hidden = "Private" + tag;
const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const rows = Array.from(
  { length: 1200 },
  (_, i) =>
    `<row r="${i + 1}"><c><v>${i + 1}</v></c>${Array.from({ length: 37 }, (_, j) => "<c><v>" + (110000 + i * 17 + j) + "</v></c>").join("")}</row>`,
).join("");
const xlsx = await zip({
  "xl/workbook.xml": `<workbook ${ns}><sheets><sheet name="Daily totals" sheetId="1"/></sheets></workbook>`,
  "xl/worksheets/sheet1.xml": `<worksheet ${ns}><sheetData>${rows}<row r="1201"><c r="AK1201" t="inlineStr"><is><t>${search}</t></is></c></row></sheetData></worksheet>`,
});
const odf =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const ods = await zip({
  "content.xml": `<office:document-content ${odf}><office:body><office:spreadsheet>
<table:table table:name="Internal" table:display="false"><table:table-row><table:table-cell><text:p>${hidden}</text:p></table:table-cell></table:table-row></table:table>
<table:table table:name="Summary"><table:table-row><table:table-cell><text:p>Summary</text:p></table:table-cell></table:table-row></table:table>
<table:table table:name="Moorings"><table:table-row table:number-rows-repeated="318"><table:table-cell/></table:table-row>
<table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="31"/><table:covered-table-cell/><table:table-cell table:number-columns-repeated="3"><text:p>${search}</text:p></table:table-cell></table:table-row></table:table>
</office:spreadsheet></office:body></office:document-content>`,
});
const odt = await zip({
  "content.xml": `<office:document-content ${odf}><office:body><office:text><text:h>Wildlife survey</text:h><text:p/>
<text:p>Habitat and numbers for ${search}</text:p></office:text></office:body></office:document-content>`,
});
const books = [];
for (const [name, bytes, label, position] of [
  ["Visitor counts " + tag + ".xlsx", xlsx, "Daily totals · AK1201", [1, 1201, 37]],
  ["Harbour " + tag + ".ods", ods, "Moorings · AG319", [2, 319, 33]],
  ["Bird count " + tag + ".odt", odt, "Paragraph 3", null],
]) {
  books.push({ name, label, position, item: await upload(name, bytes, { space: "private" }) });
}
const list = async (q, who = owner) => (await who.get("?view=search&q=" + q)).items;
const deadline = Date.now() + 30000;
let found = [];
while (Date.now() < deadline) {
  found = await list(search);
  if (found.length === 3) break;
  await pause(200);
}
assert.equal(found.length, 3, JSON.stringify(found.map((m) => [m.name, m.textLocation])));
assert.deepEqual(await list(hidden), []);
assert.deepEqual(await list(search, as("member")), []);
const ask = await owner.post("/actions", {
  op: "evidence",
  question: search,
  mode: "question",
  files: books.map(({ item }) => ({ id: item.id, version: item.versionId })),
});
for (const book of books) {
  const location = found.find((f) => f.id === book.item.id)?.textLocation;
  const expected = book.position
    ? {
        kind: "worksheet",
        number: book.position[0],
        name: book.label.split(" · ")[0],
        cell: { row: book.position[1] - 1, column: book.position[2] - 1 },
      }
    : { kind: "paragraph", number: 3 };
  assert.deepEqual(location, expected);
  assert.deepEqual(ask.sources.find((s) => s.id === book.item.id)?.passages[0]?.location, expected);
}
const engine = process.env.FILES_ENGINE || "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1370, height: 895 }, reducedMotion: "reduce" });
page.setDefaultTimeout(26000);
const faults = [];
page.on("pageerror", (e) => faults.push(e.message));
const snap = async (key) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/regions-" + engine + "-" + key + ".png", animations: "disabled" });
};
try {
  await page.goto(origin + "/files?q=" + search);
  for (const b of books) await page.getByText(b.label, { exact: true }).first().waitFor();
  await snap("all");
  for (const { item, name, position } of books) {
    if (name.endsWith(".ods")) await page.setViewportSize({ width: 366, height: 766 });
    const file = page.getByRole("button", { name, exact: true });
    await file.focus();
    await page.keyboard.press("Enter");
    await page.waitForURL((u) => u.searchParams.get("version") === item.versionId);
    const url = new URL(page.url());
    const hit = position
      ? page.locator(`[data-highlight=true][data-cell="${position[1] - 1}-${position[2] - 1}"]`)
      : page.locator("[data-review-block=true]").first();
    if (position) {
      assert.equal(url.searchParams.get("worksheet"), String(position[0]));
      assert.equal(url.searchParams.get("cell"), position.slice(1).join("."));
    } else assert.equal(url.searchParams.get("paragraph"), "3");
    await hit.waitFor();
    assert.ok((await hit.textContent()).includes(search));
    await page.waitForFunction(
      (selector) => {
        const e = document.querySelector(selector);
        if (!e) return false;
        const box = e.getBoundingClientRect();
        return box.left >= -1 && box.top > 0 && box.bottom <= innerHeight + 1 && box.right <= innerWidth + 1;
      },
      position ? "[data-cell][data-highlight=true]" : "[data-review-block=true]",
    );
    await snap(name.split(".").at(-1));
    assert.ok(!(await page.locator("body").innerText()).includes(hidden));
    await page.getByRole("button", { name: "Close preview", exact: true }).click();
    await file.waitFor();
  }
  assert.deepEqual(faults, []);
  console.log(
    engine,
    "exact XLSX address after 45,600 cells, repeated ODS cell on mobile, hidden tab, ODT heading and paragraph, Ask Files, search and private visibility passed",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-600), faults);
  await snap("error");
  throw e;
} finally {
  await browser.close();
}
