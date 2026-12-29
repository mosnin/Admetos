// A read-only Office/OpenDocument view. Work only with selected XML parts in
// the archive. No macros, formulas, external relationships, embedded HTML,
// or styles from the source ever run in the page.
import { openArchive } from "./archive";
import { MiB } from "./formats";
import { cellLimit, columnLimit, rowLimit, type Worksheet } from "./table";

type Paragraph = { kind: "paragraph"; level: number; runs: { text: string; bold?: boolean; italic?: boolean }[] };
export type Block = Paragraph | { kind: "table"; rows: string[][] } | { kind: "break" };
export type OfficeDocument =
  | { kind: "document"; blocks: Block[]; nativeDeck?: import("./slides/model").Deck; nativeDocument?: import("prosemirror-model").Node }
  | { kind: "workbook"; sheets: Worksheet[]; nativeBook?: import("./workbook/model").Book };

type Tree = Document | Element;
const descendants = (e: Tree, name: string) => Array.from(e.getElementsByTagNameNS("*", name));
const first = (e: Tree, name: string) => e.getElementsByTagNameNS("*", name)[0];
const children = (e: Tree, name: string) => Array.from(e.children).filter((c) => c.localName === name);
const plain = (s: string, level = 0): Paragraph => ({ kind: "paragraph", level, runs: [{ text: s }] });
const valueOf = (e: Tree, name: string) => first(e, name)?.textContent ?? "";
const richString = (e: Tree) =>
  descendants(e, "t")
    .map((t) => t.textContent ?? "")
    .join("");
const cap = (n: number, max: number) => {
  if (n > max) throw new Error("Document exceeds preview limits");
};
type Xml = (path: string) => Promise<Document | null>;

/** The worksheets need not be stored in display order. Resolve only local
 * xl/worksheets parts. Relationship targets are never passed to a network API. */
async function workbook(xml: Xml, compare = false): Promise<OfficeDocument> {
  const book = await xml("xl/workbook.xml");
  if (!book) throw new Error("Missing workbook");
  const rels = await xml("xl/_rels/workbook.xml.rels");
  const parts = new Map<string, string>();
  for (const rel of rels ? descendants(rels, "Relationship") : []) {
    const path = (rel.getAttribute("Target") ?? "").replace(/^\/?xl\//, "").replace(/^\.\//, "");
    if (rel.getAttribute("TargetMode") !== "External" && /^worksheets\/[^/:\\]+\.xml$/.test(path))
      parts.set(rel.getAttribute("Id") ?? "", "xl/" + path);
  }
  const shared = await xml("xl/sharedStrings.xml");
  const strings = shared ? descendants(shared, "si").map(richString) : [];
  const styles = await xml("xl/styles.xml");
  const formats = new Map<number, string>();
  if (styles)
    for (const f of descendants(styles, "numFmt")) formats.set(Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode") ?? "");
  const xfs = styles && first(styles, "cellXfs");
  const fmt = xfs ? children(xfs, "xf").map((xf) => Number(xf.getAttribute("numFmtId"))) : [];
  const epoch = /^(true|1)$/.test(first(book, "workbookPr")?.getAttribute("date1904") ?? "") ? 24107 : 25569;
  const cellValue = (c: Element) => {
    const v = valueOf(c, "v");
    const type = c.getAttribute("t");
    if (type === "inlineStr") return richString(c);
    if (!v && first(c, "f")) return "=" + valueOf(c, "f");
    if (type === "s") return strings[Number(v)] ?? "";
    if (type === "b") return v === "1" ? "TRUE" : "FALSE";
    if (!v || (type && type !== "n") || !Number.isFinite(Number(v))) return v;
    const format = fmt[Number(c.getAttribute("s"))] ?? 0;
    const mask = formats.get(format)?.replace(/"[^"]*"|\[[^\]]*]/g, "") ?? "";
    if (/y|d/i.test(mask) || (format >= 14 && format <= 17) || format === 22) {
      const date = new Date(Math.round((Number(v) - epoch) * 86400000));
      if (Number.isFinite(date.getTime()))
        return date
          .toISOString()
          .slice(0, Number(v) % 1 ? 19 : 10)
          .replace("T", " ");
    }
    if (format === 9 || format === 10 || mask.includes("%")) return Number((Number(v) * 100).toFixed(6)) + "%";
    return v;
  };
  const sheets: Worksheet[] = [];
  let cells = 0;
  let chars = 0;
  const all = descendants(book, "sheet");
  cap(all.length, 64);
  for (const [index, meta] of all.entries()) {
    if (meta.getAttribute("state")?.toLowerCase().includes("hidden")) continue;
    const id = meta.getAttribute("r:id") ?? "";
    const path = parts.get(id) ?? (!rels ? "xl/worksheets/sheet" + (index + 1) + ".xml" : "");
    if (!path) continue;
    const data = await xml(path);
    if (!data) continue;
    const rows: string[][] = [];
    let truncated = false;
    for (const row of descendants(data, "row")) {
      const y = Number(row.getAttribute("r") ?? rows.length + 1) - 1;
      if (!Number.isInteger(y) || y < 0 || y >= rowLimit) {
        truncated = true;
        break;
      }
      while (rows.length <= y) rows.push([]);
      const values = rows[y]!;
      for (const cell of children(row, "c")) {
        const address = /^([A-Z]{1,3})\d+$/.exec(cell.getAttribute("r") ?? "");
        const x = address ? [...address[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : values.length;
        if (x >= columnLimit) {
          truncated = true;
          continue;
        }
        if (++cells > cellLimit) {
          truncated = true;
          break;
        }
        const formula = compare && first(cell, "f");
        const value = cellValue(cell) + (formula && valueOf(cell, "v") ? " · =" + formula.textContent : "");
        chars += value.length;
        cap(chars, 8 * MiB);
        values[x] = value;
      }
      if (cells > cellLimit) break;
    }
    sheets.push({ name: meta.getAttribute("name") ?? "Sheet " + (index + 1), rows, truncated });
    if (cells > cellLimit) break;
  }
  if (!sheets.length) throw new Error("No visible worksheets");
  return { kind: "workbook", sheets };
}

function wordDocument(doc: Document): OfficeDocument {
  const body = first(doc, "body");
  if (!body) throw new Error("Missing document body");
  const blocks: Block[] = [];
  for (const node of Array.from(body.children)) {
    cap(blocks.length, 6000);
    if (node.localName === "tbl") {
      const rows = children(node, "tr").map((r) => children(r, "tc").map(richString));
      cap(
        rows.reduce((n, r) => n + r.length, 0),
        10000,
      );
      blocks.push({ kind: "table", rows });
    } else if (node.localName === "p") {
      const style = first(node, "pStyle")?.getAttribute("w:val") ?? "";
      const level = /^title$/i.test(style) ? 1 : Number(/^heading\s?([1-6])/i.exec(style)?.[1] ?? "0");
      const runs = descendants(node, "r").map((r) => ({
        text: Array.from(r.children)
          .map((t) => (t.localName === "t" ? t.textContent : t.localName === "br" ? "\n" : t.localName === "tab" ? "\t" : ""))
          .join(""),
        bold: !!first(r, "b"),
        italic: !!first(r, "i"),
      }));
      blocks.push({ kind: "paragraph", level, runs });
    }
  }
  return { kind: "document", blocks };
}

function openDocument(doc: Document): OfficeDocument {
  const book = first(doc, "spreadsheet");
  const count = (el: Element, type: string) => Math.max(1, Math.floor(Number(el.getAttribute("table:number-" + type + "-repeated")) || 1));
  if (book) {
    const sheets: Worksheet[] = [];
    let cells = 0,
      chars = 0;
    for (const table of children(book, "table")) {
      if (/^(false|0)$/.test(table.getAttribute("table:display") ?? "")) continue;
      const rows: string[][] = [];
      let truncated = false;
      for (const row of descendants(table, "table-row")) {
        const values: string[] = [];
        for (const cell of Array.from(row.children)) {
          if (cell.localName !== "table-cell" && cell.localName !== "covered-table-cell") continue;
          const repeat = count(cell, "columns");
          const text = cell.textContent ?? "";
          if (values.length + repeat > columnLimit && text) truncated = true;
          for (let i = 0; i < repeat && values.length < columnLimit; i++) values.push(text);
        }
        while (values.length && !values.at(-1)) values.pop();
        const repeat = count(row, "rows");
        chars += repeat * values.reduce((n, v) => n + v.length, 0);
        cap(chars, 8 * MiB);
        if (repeat + rows.length > rowLimit || cells + repeat * values.length > cellLimit) {
          truncated = true;
          break;
        }
        for (let i = 0; i < repeat; i++) rows.push(values);
        cells += repeat * values.length;
      }
      sheets.push({ name: table.getAttribute("table:name") || "Sheet " + (sheets.length + 1), rows, truncated });
      cap(sheets.length, 64);
    }
    if (!sheets.length) throw new Error("Missing sheets");
    return { kind: "workbook", sheets };
  }
  const show = first(doc, "presentation");
  if (show) {
    const parts = children(show, "page");
    cap(parts.length, 250);
    const blocks: Block[] = [];
    for (const page of parts) {
      if (blocks.length) blocks.push({ kind: "break" });
      const list = descendants(page, "*").filter((e) => e.localName === "p" || e.localName === "h");
      if (!list.length) blocks.push(plain(""));
      for (const element of list) blocks.push(plain(element.textContent ?? "", element.localName === "h" ? 2 : 0));
      cap(blocks.length, 6000);
    }
    return { kind: "document", blocks };
  }
  const nodes = descendants(doc, "*").filter((e) => e.localName === "p" || e.localName === "h");
  cap(nodes.length, 6000);
  return { kind: "document", blocks: nodes.map((e) => plain(e.textContent ?? "", e.localName === "h" ? 2 : 0)) };
}

export async function readOffice(data: ArrayBuffer, signal: AbortSignal, compare = false): Promise<OfficeDocument> {
  const archive = await openArchive(data, signal);
  let remaining = 24 * MiB;
  const xml: Xml = async (path) => {
    if (!archive.entries.has(path)) return null;
    const bytes = await archive.read(path, Math.min(remaining, 8 * MiB));
    remaining -= bytes.length;
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source)) throw new Error("Unsupported XML declaration");
    const parsed = new DOMParser().parseFromString(source, "application/xml");
    if (first(parsed, "parsererror")) throw new Error("Malformed XML");
    return parsed;
  };
  try {
    if (archive.entries.has("xl/workbook.xml")) {
      const result = await workbook(xml, compare);
      if (!compare && result.kind === "workbook" && archive.entries.has("customXml/admetos-source.xml")) {
        const { reopen } = await import("./native-package");
        const data = await reopen(archive, "workbook");
        if (data)
          try {
            result.nativeBook = (await import("./workbook/model")).parseBook(data);
          } catch {
            /* fall back to standard preview */
          }
      }
      return result;
    }
    const word = await xml("word/document.xml");
    if (word) {
      const result = wordDocument(word);
      if (!compare && result.kind === "document" && archive.entries.has("customXml/admetos-source.xml")) {
        try {
          const { reopen } = await import("./native-package");
          const data = await reopen(archive, "writer");
          if (data) result.nativeDocument = (await import("./writer/model")).parseWriter(data);
        } catch {
          /* Another editor may have updated the document. Use the regular view. */
        }
      }
      return result;
    }
    const odf = await xml("content.xml");
    if (odf) return openDocument(odf);
    const presentation = await xml("ppt/presentation.xml");
    const rels = await xml("ppt/_rels/presentation.xml.rels");
    const slides: string[] = [];
    if (presentation && rels) {
      const paths = new Map<string, string>(),
        used = new Set<string>();
      for (const rel of descendants(rels, "Relationship")) {
        const mode = rel.getAttribute("TargetMode");
        const id = rel.getAttribute("Id");
        const path = "ppt/" + (rel.getAttribute("Target") ?? "").replace(/^\.\//, "").replace(/^\/?ppt\//, "");
        if (!id || (mode && mode !== "Internal") || !/^ppt\/slides\/slide[0-9]{1,9}\.xml$/.test(path) || !archive.entries.has(path))
          continue;
        if (paths.has(id)) throw new Error("Duplicate relationship");
        paths.set(id, path);
      }
      const order = first(presentation, "sldIdLst");
      for (const slide of order ? children(order, "sldId") : []) {
        const path = paths.get(slide.getAttribute("r:id") ?? "");
        if (!path) continue;
        if (used.has(path)) throw new Error("Duplicate slide");
        used.add(path);
        slides.push(path);
      }
    } else
      slides.push(
        ...[...archive.entries.keys()]
          .filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path))
          .sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
      );
    if (!slides.length) throw new Error("Unsupported document");
    cap(slides.length, 250);
    const blocks: Block[] = [];
    for (const path of slides) {
      const slide = await xml(path);
      if (!slide) continue;
      if (blocks.length) blocks.push({ kind: "break" });
      const paragraphs = descendants(slide, "p");
      if (!paragraphs.length) blocks.push(plain(""));
      for (const [i, p] of paragraphs.entries()) blocks.push(plain(richString(p), i === 0 ? 2 : 0));
      cap(blocks.length, 6000);
    }
    if (!compare && archive.entries.has("customXml/admetos-source.xml")) {
      try {
        const source = await (await import("./native-package")).reopen(archive, "slides");
        if (source !== undefined) return { kind: "document", blocks, nativeDeck: (await import("./slides/model")).docData(source) };
      } catch {
        /* normal text fallback */
      }
    }
    return { kind: "document", blocks };
  } finally {
    await archive.close();
  }
}
