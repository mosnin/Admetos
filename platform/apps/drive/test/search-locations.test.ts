import { describe, it, expect } from "vitest";
import { TextReader, ZipWriter, Uint8ArrayWriter } from "@zip.js/zip.js/index-native.js";
import { officeParts } from "../src/office-parts.js";
import { lookupLocations } from "../src/search-locations.js";
import { writeFile, trash, share, unshare, purge, makePreviews, sweep, indexStatus, copyFile } from "../src/drive.js";
import { library } from "../src/library.js";
import { command } from "../src/commands.js";
import type { SourceReplies } from "@admetos/contracts";
import { ADA, BOB, ORG, world, person, text } from "./harness.js";

const ada = person(ADA),
  bob = person(BOB),
  space = { kind: "private" as const, userId: ADA };
async function doc(parts: Record<string, string>) {
  const archive = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [path, body] of Object.entries(parts)) await archive.add(path, new TextReader(body));
  return archive.close();
}
const xlsx = () =>
  doc({
    "xl/worksheets/sheet5.xml": '<sheet><row><c t="inlineStr"><is><t>Classified</t></is></c></row></sheet>',
    "xl/sharedStrings.xml": "<sst><si><t>NeverShown</t></si><si><r><t>Swan</t></r><r><t>sea</t></r></si></sst>",
    "xl/worksheets/sheet2.xml":
      '<worksheet><sheetData><row r="14"><c r="C14" t="inlineStr"><is><t>Mixed 😅 team</t></is></c><c r="E14" t="s"><v>1</v></c><c r="F14" s="1"><v>45292</v></c></row><row r="15"><c r="A15" s="2"><v>0.36</v></c><c r="B15" t="b"><v>1</v></c><c r="G15"><f>NeverCalled()</f><v>87500</v></c></row></sheetData></worksheet>',
    "xl/worksheets/sheet8.xml": '<sheet><row r="1"><c t="inlineStr"><is><t>Cover 🧭 and data</t></is></c></row></sheet>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="x" Target="/xl/worksheets/sheet8.xml"/><Relationship Id="y" Target="./worksheets/sheet2.xml"/><Relationship Id="z" Target="worksheets/sheet5.xml"/><Relationship Id="foreign" TargetMode="External" Target="https://invalid.example/cell"/></Relationships>',
    "xl/styles.xml": '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/></cellXfs></styleSheet>',
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Start" r:id="x"/><sheet name="Hidden" state="veryHidden" r:id="z"/><sheet name="Regions 🇬🇧" r:id="y"/><sheet name="External" r:id="foreign"/></sheets></workbook>',
    "customXml/document.xml": "<t>NeverShared</t>",
  });
const pptx = () =>
  doc({
    "ppt/slides/slide1.xml": "<root><p><a:t>Sales ok</a:t></p><p><a:t>Southampton</a:t></p></root>",
    "ppt/slides/slide2.xml": "<root><p><a:t>Ignored</a:t></p></root>",
    "ppt/slides/slide8.xml": "<root><p><a:t>Sales team</a:t></p></root>",
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="a" Target="/ppt/slides/slide8.xml"/><Relationship Id="b" Target="slides/slide1.xml"/></Relationships>',
    "ppt/presentation.xml": '<p:presentation><p:sldIdLst><p:sldId r:id="a"/><p:sldId r:id="b"/></p:sldIdLst></p:presentation>',
  });
const docx = () =>
  doc({
    "word/header1.xml": "<root><w:p><w:r><w:t>Confidential</w:t></w:r></w:p></root>",
    "word/document.xml":
      "<w:document><w:body><w:p><w:r><w:t>😊 Introduction</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Swift arctic </w:t></w:r><w:r><w:t>migration</w:t></w:r></w:p></w:body></w:document>",
  });
async function indexed(name: string, bytes: Uint8Array, ocr?: string) {
  const w = world(),
    d = w.drive;
  if (ocr) {
    d.ocr = { extract: async () => ocr };
    await command(d, person(ADA, "owner"), { op: "recognition", set: { automatic: true, revision: 0 } });
  }
  const f = await writeFile(d, ada, { name, bytes, space });
  expect(await makePreviews(d)).toBe(1);
  const find = async (query: string, p = ada) => {
    const l = await library(d, p, { view: "search", query, browse: { sort: "default", ascending: true } });
    return { order: l.order, location: l.textLocations?.[f.id], snippet: l.snippets?.[f.id] };
  };
  const maps = () => Number((w.raw.prepare("SELECT count(*) n FROM files_text_map").get() as { n: number }).n);
  return { ...w, d, f, find, maps };
}
describe("Indexed document positions", () => {
  it("maps display values to visible sheets in workbook order and to the exact cell", async () => {
    const { d, f, find } = await indexed("RegionsBook.xlsx", await xlsx());
    const location = { kind: "worksheet", number: 2, name: "Regions 🇬🇧" };
    for (const [term, row, column] of [
      ["Swansea", 13, 4],
      ["87500", 14, 6],
      ["2024", 13, 5],
      ["36", 14, 0],
      ["TRUE", 14, 1],
      ["Mixed", 13, 2],
    ] as const) {
      expect(await find(term), term).toMatchObject({ order: [f.id], location: { ...location, cell: { row, column } } });
      expect((await find(term)).snippet).toContain(term);
    }
    expect((await find("Cover")).location).toMatchObject({ kind: "worksheet", number: 1, name: "Start", cell: { row: 0, column: 0 } });
    for (const q of ["NeverShown", "NeverCalled", "NeverShared", "Hidden", "External", "Classified"])
      expect((await find(q)).order).toEqual([]);
    expect(await indexStatus(d, ada, f.id)).toMatchObject({ status: "text" });
    const response = (await command(d, ada, {
      op: "evidence",
      files: [{ id: f.id, version: f.versionId }],
      mode: "question",
      question: "Swansea",
    })) as SourceReplies["evidence"];
    expect(response.sources[0]?.passages[0]?.location).toEqual({ ...location, cell: { row: 13, column: 4 } });
  });
  it("distinguishes the second displayed slide and ignores unused parts", async () => {
    const { f, find } = await indexed("Quarter.pptx", await pptx());
    expect(await find("Southampton")).toMatchObject({ order: [f.id], location: { kind: "slide", number: 2 } });
    expect((await find('"Sales team"')).location).toEqual({ kind: "slide", number: 1 });
    expect((await find("Ignored")).order).toEqual([]);
  });
  it("resolves paragraph positions including empty paragraphs and never mislabels a header", async () => {
    const { find } = await indexed("Letter.docx", await docx());
    expect((await find('"arctic migration"')).location).toEqual({ kind: "paragraph", number: 3 });
    expect((await find("Confidential")).location).toBeUndefined();
  });
  it("skips a blank first page for OCR results without changing page numbers", async () => {
    const { find } = await indexed("Invoice.pdf", text("%PDF-1.7\n%%EOF"), "\fNewport fees\fCardiff costs");
    expect((await find("Newport")).location).toEqual({ kind: "page", number: 2 });
    expect((await find("Cardiff")).location).toEqual({ kind: "page", number: 3 });
  });
  it("checks the live version and grant, backfills legacy previews, and drops the map with the last copy", async () => {
    const { f, d, find, raw, maps } = await indexed("Old.xlsx", await xlsx());
    expect(maps()).toBe(1);
    raw.exec("DELETE FROM files_text_map;UPDATE preview SET places_ready=0");
    expect((await find("Swansea")).location).toBeUndefined();
    await sweep(d);
    expect((await find("Swansea")).location).toMatchObject({ kind: "worksheet", number: 2 });
    expect((await find("Swansea", bob)).location).toBeUndefined();
    const { shareId } = await share(d, ada, f.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect((await find("Swansea", bob)).location).toMatchObject({ number: 2 });
    await unshare(d, ada, shareId);
    expect((await find("Swansea", bob)).location).toBeUndefined();
    const copy = await copyFile(d, ada, f.id, { space, folderId: null });
    await writeFile(d, ada, { name: f.name, space, bytes: text("New terms"), replaceFileId: f.id });
    expect((await lookupLocations(d, ORG, [[f.id, f.versionId, 1]])).size).toBe(0);
    expect((await find("Swansea")).location).toBeUndefined();
    await trash(d, ada, f.id);
    await purge(d, ada, f.id);
    expect(maps()).toBe(1);
    await trash(d, ada, copy.id);
    await purge(d, ada, copy.id);
    expect(maps()).toBe(0);
  });
  it("clips the text independently of locations and rejects malicious XML and duplicate targets", async () => {
    const result = await officeParts(await docx(), 10);
    expect(result?.text.length).toBeLessThanOrEqual(10);
    expect(result?.clipped).toBe(true);
    expect(
      await officeParts(await doc({ "xl/workbook.xml": "<!DOCTYPE xml><workbook/>", "xl/worksheets/sheet1.xml": "<sheet/>" }), 100),
    ).toBeNull();
    expect(
      await officeParts(
        await doc({
          "xl/workbook.xml": '<workbook><sheet r:id="a"/><sheet r:id="b"/></workbook>',
          "xl/_rels/workbook.xml.rels":
            '<x><Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="worksheets/sheet1.xml"/></x>',
          "xl/worksheets/sheet1.xml": "<sheet><c><v>1</v></c></sheet>",
        }),
        100,
      ),
    ).toBeNull();
  });
});

describe("large and OpenDocument location maps", () => {
  it("finds a value beyond both the old cell index and the first 256 KiB and upgrades a legacy map in the background", async () => {
    const rows = Array.from(
      { length: 2100 },
      (_, i) => '<row><c t="inlineStr"><is><t>Gauge ' + i + " 🌿</t></is></c>" + "<c><v>1234567</v></c>".repeat(19) + "</row>",
    ).join("");
    const bytes = await doc({
      "xl/workbook.xml": '<workbook><sheets><sheet name="Tides"/></sheets></workbook>',
      "xl/worksheets/sheet1.xml":
        "<worksheet><sheetData>" +
        rows +
        '<row r="2101"><c r="D2101" t="inlineStr"><is><t>Breakwater</t></is></c></row></sheetData></worksheet>',
    });
    const { find, raw, d, f } = await indexed("Deep.xlsx", bytes);
    const location = { kind: "worksheet", number: 1, name: "Tides", cell: { row: 2100, column: 3 } };
    expect(await find("Breakwater")).toMatchObject({ location, order: [f.id] });
    const ask = async () =>
      (await command(d, ada, {
        op: "evidence",
        mode: "question",
        files: [{ id: f.id, version: f.versionId }],
        question: "Breakwater",
      })) as SourceReplies["evidence"];
    expect((await ask()).sources[0]?.passages[0]?.location).toEqual(location);
    expect((await indexStatus(d, ada, f.id)).bytes).toBeGreaterThan(256 * 1024);
    expect((await ask()).sources[0]?.partial).toBe(false);
    raw.exec("UPDATE files_text_map SET clipped=1");
    expect((await ask()).sources[0]?.partial).toBe(true);
    expect(raw.prepare("SELECT places_ready FROM preview").get()).toEqual({ places_ready: 2 });
    raw.exec("UPDATE preview SET places_ready=1;UPDATE files_text_map SET cells='[]'");
    expect((await find("Breakwater")).location).not.toHaveProperty("cell");
    await sweep(d);
    expect(await find("Breakwater")).toMatchObject({ location });
    expect(raw.prepare("SELECT places_ready FROM preview").get()).toEqual({ places_ready: 2 });
    expect(await makePreviews(d)).toBe(0);
  }, 20000);
  it("uses the first address of a repeated ODS cell after empty repeated rows and ignores suppressed sheets", async () => {
    const bytes = await doc({
      "content.xml":
        "<office:document-content><office:body><office:spreadsheet>" +
        '<table:table table:name="Ports"><table:table-row><table:table-cell><text:p>Home</text:p></table:table-cell></table:table-row></table:table>' +
        '<table:table table:name="Private" table:display="false"><table:table-row><table:table-cell><text:p>Undisclosed</text:p></table:table-cell></table:table-row></table:table>' +
        '<table:table table:name="South"><table:table-row table:number-rows-repeated="389"><table:table-cell/></table:table-row>' +
        '<table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="34"/><table:covered-table-cell/><table:table-cell table:number-columns-repeated="3"><text:p>Écluse</text:p><text:p>Dockmaster</text:p></table:table-cell></table:table-row>' +
        "<table:table-row><table:table-cell><text:p>Lockkeeper</text:p></table:table-cell></table:table-row></table:table>" +
        "</office:spreadsheet></office:body></office:document-content>",
    });
    const { find } = await indexed("Canal.ods", bytes);
    expect((await find("Undisclosed")).order).toEqual([]);
    const sheet = { kind: "worksheet", number: 2, name: "South" };
    for (const term of ["Écluse", "Dockmaster"]) expect((await find(term)).location).toEqual({ ...sheet, cell: { row: 389, column: 35 } });
    expect((await find("Lockkeeper")).location).toEqual({ ...sheet, cell: { row: 391, column: 0 } });
    expect((await find("South")).location).toEqual(sheet);
  });
  it("keeps headings and blank paragraphs in ODT paragraph numbering", async () => {
    const { find } = await indexed(
      "Brief.odt",
      await doc({
        "content.xml":
          "<office:document-content><office:body><office:text><text:h>Intro</text:h><text:p/><text:p>Site <text:span>Wetlands</text:span></text:p></office:text></office:body></office:document-content>",
      }),
    );
    expect((await find("Wetlands")).location).toEqual({ kind: "paragraph", number: 3 });
  });
});
