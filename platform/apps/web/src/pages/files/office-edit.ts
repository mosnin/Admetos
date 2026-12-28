// Only replace a literal cell or existing text run in a bounded, unsigned
// Office Open XML package. Never evaluate formulas, fetch a relationship,
// process embedded code or save a flattened export over the original.
import { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } from "@zip.js/zip.js/index-native.js";
import { openArchive, safePath, type Archive } from "./archive";
import { MiB } from "./formats";
import { validField, type FieldModel, type PartField } from "./structured";

const ns = {
  word: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  cell: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  drawing: "http://schemas.openxmlformats.org/drawingml/2006/main",
  slides: "http://schemas.openxmlformats.org/presentationml/2006/main",
  xml: "http://www.w3.org/XML/1998/namespace",
  rel: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
};
const unsupported = () => new Error("This file needs a compatible Office editor. Its original has been kept intact.");
function requirePart(value: unknown): asserts value {
  if (!value) throw unsupported();
}
const nodes = (tree: Document | Element, tag: string, uri = "*") => Array.from(tree.getElementsByTagNameNS(uri, tag));
const child = (node: Element, tag: string) => Array.from(node.children).find((n) => n.localName === tag && n.namespaceURI === node.namespaceURI);
const attributes = (element: Element, value: string) => {
  element.textContent = value;
  if (/^\s|\s$/.test(value)) element.setAttributeNS(ns.xml, "xml:space", "preserve");
};
function protectedPart(path: string) {
  return /(?:^|\/)(?:_xmlsignatures|externallinks|embeddings|activex|macrosheets|pivotcache|querytables|connections\.xml|vbaproject[^/]*|vba.*\.bin)(?:\/|$)/i.test(
    path,
  );
}

type PackagePlan = { fields: PartField[]; patched: Map<string, Document> };
export async function inspectOfficePackage(archive: Archive) {
  let total = 0, xmlLimit = 16 * MiB;
  const names = new Set<string>();
  requirePart(archive.entries.size <= 2500);
  for (const [name, e] of archive.entries) {
    const key = name.toLowerCase();
    requirePart(!names.has(key) && safePath(name) && !e.encrypted && !protectedPart(name));
    requirePart(Number.isSafeInteger(e.uncompressedSize) && e.uncompressedSize >= 0 && e.uncompressedSize <= 20 * MiB);
    names.add(key);
    total += e.uncompressedSize;
    requirePart(total <= 64 * MiB);
  }
  const xml = async (path: string) => {
    requirePart(archive.entries.has(path));
    const bytes = await archive.read(path, Math.min(6 * MiB, xmlLimit));
    xmlLimit -= bytes.length;
    const source = new TextDecoder("utf8", { fatal: true }).decode(bytes);
    requirePart(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source));
    const doc = new DOMParser().parseFromString(source, "application/xml");
    requirePart(!nodes(doc, "parsererror").length);
    return doc;
  };
  const types = await xml("[Content_Types].xml");
  for (const tag of Array.from(types.documentElement.children))
    requirePart(!/vba|macroEnabled|signature|activex/i.test(tag.getAttribute("ContentType") ?? ""));
  return {xml,types};
}
async function inspect(archive: Archive, extension: string, changes?: Map<string, string>): Promise<PackagePlan> {
  let modified = 0, count = 0, chars = 0;
  const fields: PartField[] = [], patched = new Map<string, Document>();
  const {xml}=await inspectOfficePackage(archive);
  const add = (field: Omit<PartField, "id">, edit: (s: string) => void) => {
    if (!field.value && field.kind === "formula") return;
    const id = String(++count);
    chars += field.value.length;
    requirePart(count <= 10000 && chars <= 2 * MiB);
    const full = { ...field, id };
    fields.push(full);
    if (changes?.has(id)) {
      const value = changes.get(id)!;
      requirePart(validField(full, value));
      edit(value);
      modified++;
    }
  };
  const rels = async (path: string, folder: "xl" | "ppt") => {
    const rel = await xml(path);
    const map = new Map<string, string>();
    const regex = folder === "xl" ? /^(?:\/xl\/)?worksheets\/[^:/\\]+\.xml$/ : /^(?:\/ppt\/)?slides\/slide\d+\.xml$/;
    for (const n of nodes(rel, "Relationship")) {
      const target = n.getAttribute("Target") ?? "";
      if (n.getAttribute("TargetMode") !== "External" && regex.test(target)) {
        const id = n.getAttribute("Id")!;
        requirePart(!!id && !map.has(id));
        map.set(id, target.startsWith("/") ? target.slice(1) : folder + "/" + target);
      }
    }
    return map;
  };
  if (extension === "xlsx") {
    const main = "xl/workbook.xml";
    const book = await xml(main);
    requirePart(book.documentElement.namespaceURI === ns.cell && nodes(book, "workbookProtection").every((el) => !el.attributes.length));
    const sheets = nodes(book, "sheet", ns.cell);
    requirePart(sheets.length > 0 && sheets.length <= 64);
    const targets = await rels("xl/_rels/workbook.xml.rels", "xl");
    const strings = "xl/sharedStrings.xml";
    const shared = archive.entries.has(strings) ? await xml(strings) : null;
    const texts = shared ? nodes(shared, "si", ns.cell) : [];
    const seen = new Set<string>();
    let sharedChange = false;
    for (const sheet of sheets) {
      const path = targets.get(sheet.getAttributeNS(ns.rel, "id") ?? "");
      requirePart(path && !seen.has(path));
      seen.add(path);
      const doc = await xml(path);
      requirePart(doc.documentElement.namespaceURI === ns.cell && !nodes(doc, "sheetProtection").length);
      const hidden = /hidden/i.test(sheet.getAttribute("state") ?? "");
      const group = sheet.getAttribute("name")!;
      requirePart(group && group.length <= 64);
      const used = new Set<string>();
      for (const c of nodes(doc, "c", ns.cell)) {
        const label = c.getAttribute("r") ?? "";
        requirePart(/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(label) && !used.has(label));
        used.add(label);
        const formula = child(c, "f"),
          v = child(c, "v"),
          is = child(c, "is");
        if (formula) {
          requirePart(!["array", "dataTable"].includes(formula.getAttribute("t") ?? ""));
          if (changes?.size && v) {
            v.remove();
            patched.set(path, doc);
          }
          if (!hidden) add({ group, label, kind: "formula", value: "=" + (formula.textContent || "Shared formula") }, () => {});
          continue;
        }
        if (hidden || (!v && !is) || c.hasAttribute("cm") || c.hasAttribute("vm") || c.parentElement?.getAttribute("hidden") === "1") continue;
        const type = c.getAttribute("t") ?? "n";
        const t = type === "s" ? texts[Number(v?.textContent)] : type === "inlineStr" ? is : undefined;
        if (t && child(t, "t") && t.children.length === 1) {
          add({ group, label, kind: "text", multiline: true, value: child(t, "t")!.textContent ?? "" }, (next) => {
            if (type === "s") sharedChange = true;
            const groupNode = doc.createElementNS(ns.cell, "is"),
              text = doc.createElementNS(ns.cell, "t");
            attributes(text, next);
            groupNode.appendChild(text);
            c.setAttribute("t", "inlineStr");
            (v ?? is)!.replaceWith(groupNode);
            patched.set(path, doc);
          });
        } else if (v && (type === "n" || type === "b")) {
          const value = v.textContent ?? "";
          if (!value) continue;
          add({ group, label, kind: type === "b" ? "boolean" : "number", value }, (next) => {
            v.textContent = next;
            patched.set(path, doc);
          });
        }
      }
    }
    if (changes?.size) {
      if (shared && sharedChange) {
        shared.documentElement.removeAttribute("count");
        shared.documentElement.removeAttribute("uniqueCount");
        patched.set(strings, shared);
      }
      const root = book.documentElement;
      const calc = child(root, "calcPr") ?? book.createElementNS(ns.cell, "calcPr");
      calc.setAttribute("fullCalcOnLoad", "1");
      calc.setAttribute("forceFullCalc", "1");
      calc.setAttribute("calcId", "0");
      if (!calc.parentElement) {
        const after = Array.from(root.children).find((n) =>
          /^(oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)$/.test(
            n.localName,
          ),
        );
        root.insertBefore(calc, after ?? null);
      }
      patched.set(main, book);
    }
  } else {
    const word = extension === "docx";
    requirePart(word || extension === "pptx");
    const parts: string[] = [];
    if (word) {
      if (archive.entries.has("word/settings.xml")) {
        const settings = await xml("word/settings.xml");
        requirePart(!nodes(settings, "documentProtection").length && !nodes(settings, "trackRevisions").length);
      }
      parts.push("word/document.xml");
    } else {
      const main = await xml("ppt/presentation.xml");
      requirePart(main.documentElement.namespaceURI === ns.slides && !nodes(main, "modifyVerifier").length);
      const targets = await rels("ppt/_rels/presentation.xml.rels", "ppt");
      for (const ref of nodes(main, "sldId", ns.slides)) {
        const path = targets.get(ref.getAttributeNS(ns.rel, "id") ?? "");
        requirePart(path && !parts.includes(path) && parts.length < 200);
        parts.push(path);
      }
    }
    const uri = word ? ns.word : ns.drawing;
    for (const [i, path] of parts.entries()) {
      const doc = await xml(path);
      if (word) requirePart(doc.documentElement.namespaceURI === ns.word);
      if (!word && doc.documentElement.getAttribute("show") === "0") continue;
      const paras = nodes(doc, "p", uri);
      for (const [n, p] of paras.entries()) {
        if (nodes(p, "fldChar").length || nodes(p, "instrText").length || nodes(p, "fld").length) continue;
        const strings = nodes(p, "t", uri).filter((t) => t.parentElement?.localName === "r" && t.textContent?.trim());
        for (const [j, t] of strings.entries()) {
          let protectedRun = false;
          for (let current = t.parentElement; current; current = current.parentElement) {
            if (["del", "moveFrom", "ins", "sdt", "fldSimple", "txbxContent"].includes(current.localName)) protectedRun = true;
          }
          if (protectedRun || nodes(t.parentElement!, "vanish").length) continue;
          add(
            {
              group: word ? "Document" : "Slide " + (i + 1),
              label: "Paragraph " + (n + 1) + (strings.length > 1 ? " · part " + (j + 1) : ""),
              kind: "text",
              value: t.textContent!,
            },
            (next) => {
              requirePart(!/[\r\n]/.test(next));
              attributes(t, next);
              patched.set(path, doc);
            },
          );
        }
      }
    }
  }
  requirePart(fields.some((f) => f.kind !== "formula") && modified === (changes?.size ?? 0));
  return { fields, patched };
}

type NativeModel = { native: Pick<import("./draft").Draft, "book" | "writer" | "deck" | "mode"> };
export async function officeFields(bytes: ArrayBuffer, extension: string, signal: AbortSignal): Promise<FieldModel | NativeModel> {
  const archive = await openArchive(bytes, signal);
  let fields: PartField[];
  try {
    if (archive.entries.has("customXml/admetos-source.xml") && (extension === "docx" || extension === "xlsx" || extension === "pptx")) {
      // The native model is useful only when the entire Office package still
      // matches it. Never replace an externally edited original from stale data.
      requirePart(!Array.from(archive.entries.keys()).some(protectedPart));
      const { reopen } = await import("./native-package");
      const source = await reopen(archive, extension === "pptx" ? "slides" : extension === "docx" ? "writer" : "workbook");
      signal.throwIfAborted();
      if (source !== undefined) {
        if (extension === "pptx")
          return { native: { mode: "text", deck: { kind: "native", deck: (await import("./slides/model")).docData(source) } } };
        if (extension === "docx")
          return { native: { mode: "text", writer: { kind: "native", doc: (await import("./writer/model")).parseWriter(source) } } };
        return { native: { mode: "table", book: { kind: "native", book: (await import("./workbook/model")).parseBook(source) } } };
      }
    }
    fields = (await inspect(archive, extension)).fields;
  } finally {
    await archive.close();
  }
  return {
    title: extension === "xlsx" ? "Edit cells" : extension === "docx" ? "Edit document text" : "Edit slide text",
    guidance:
      extension === "xlsx"
        ? "Edit existing literal values. Formulas are read-only. Numbers, including dates and percentages, use stored values. Recalculate in a compatible spreadsheet app to refresh results and charts."
        : "Edit existing text, one formatted part at a time. Styling and images stay in the file. Longer text may move content or overflow. Check the layout after saving.",
    fields,
    async build(changes, stop) {
      requirePart(changes.size > 0 && changes.size <= 1000);
      const input = await openArchive(bytes, stop);
      try {
        const { patched } = await inspect(input, extension, changes);
        const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, signal: stop });
        let total = 0;
        for (const [name, entry] of input.entries) {
          stop.throwIfAborted();
          if (entry.directory) {
            await writer.add(name, undefined, { directory: true });
            continue;
          }
          const xml = patched.get(name);
          const data = xml ? new TextEncoder().encode(new XMLSerializer().serializeToString(xml)) : await input.read(name);
          total += data.byteLength;
          requirePart(total <= 68 * MiB);
          await writer.add(name, new Uint8ArrayReader(data), { lastModDate: entry.lastModDate, level: 6 });
        }
        const result = await writer.close();
        requirePart(result.length <= 24 * MiB);
        return result;
      } finally {
        await input.close();
      }
    },
    close() {},
  };
}
