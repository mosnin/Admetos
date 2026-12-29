import { Uint8ArrayReader, ZipReader, type FileEntry } from "@zip.js/zip.js/index-native.js";
import { SaxesParser } from "saxes";
import { TextMap, type MappedText } from "./search-locations.js";

// Resolve only whitelisted parts already in this archive, never a URL.
// The central directory, declared sizes and actual decompressed bytes
// each have a budget. Neither formulas nor embedded objects are run.
const sheetPath = /^xl\/worksheets\/[^/\\:?#]{1,128}\.xml$/;
const slidePath = /^ppt\/slides\/slide[0-9]{1,9}\.xml$/;
const wordPath = /^word\/(?:document|header[0-9]+|footer[0-9]+|footnotes|endnotes)\.xml$/;
const allowed =
  /^(?:xl\/(?:workbook\.xml|sharedStrings\.xml|styles\.xml|_rels\/workbook\.xml\.rels)|ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels)|content\.xml)$/;
const MiB = 1024 ** 2;
const invalid = () => {
  throw new Error("Unsupported Office part");
};
type Parts = Map<string, FileEntry>;
type Events = {
  open?: (tag: string, attr: Record<string, string>, stack: string[]) => void;
  text?: (value: string, tag: string, stack: string[]) => void;
  close?: (tag: string, stack: string[]) => void;
};

async function read(entry: FileEntry | undefined, events: Events) {
  if (!entry) return;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const stack: string[] = [];
  let received = 0,
    nodes = 0;
  const parser = new SaxesParser({ xmlns: false });
  parser.on("doctype", invalid);
  parser.on("opentag", (tag) => {
    if (stack.length > 96 || ++nodes > 200000) invalid();
    const local = tag.name.split(":").at(-1)!;
    stack.push(local);
    events.open?.(local, tag.attributes, stack);
  });
  const add = (value: string) => events.text?.(value, stack.at(-1) ?? "", stack);
  parser.on("text", add);
  parser.on("cdata", add);
  parser.on("closetag", () => {
    const local = stack.pop()!;
    events.close?.(local, stack);
  });
  await entry.getData(
    new WritableStream<Uint8Array>({
      write(chunk) {
        if ((received += chunk.length) > entry.uncompressedSize) invalid();
        parser.write(decoder.decode(chunk, { stream: true }));
      },
    }),
  );
  if (received !== entry.uncompressedSize) invalid();
  parser.write(decoder.decode()).close();
}

const byNumber = (a: string, b: string) => Number(a.match(/([0-9]+)\.xml$/)?.[1]) - Number(b.match(/([0-9]+)\.xml$/)?.[1]);
async function relationships(parts: Parts, family: "xl" | "ppt") {
  const entry = parts.get(family === "xl" ? "xl/_rels/workbook.xml.rels" : "ppt/_rels/presentation.xml.rels");
  if (!entry) return;
  const out = new Map<string, string>();
  await read(entry, {
    open(tag, a) {
      if (tag !== "Relationship" || !a.Id || !a.Target || (a.TargetMode && a.TargetMode !== "Internal")) return;
      const relative = a.Target.replace(/^\.\//, "").replace(family === "xl" ? /^\/?xl\// : /^\/?ppt\//, "");
      const path = family + "/" + relative;
      if (!(family === "xl" ? sheetPath : slidePath).test(path) || !parts.has(path)) return;
      if (out.has(a.Id)) invalid();
      out.set(a.Id, path);
    },
  });
  return out;
}

type SheetStyle = { epoch: number; formats: Map<number, string>; keys: number[] };
function displayed(value: string, kind: string, index: number, strings: string[], style: SheetStyle) {
  if (kind === "s") return /^\d{1,8}$/.test(value) ? (strings[Number(value)] ?? "") : "";
  if (kind === "b") return value === "1" ? "TRUE" : "FALSE";
  if (!value || (kind && kind !== "n") || !Number.isFinite(Number(value))) return value;
  const code = style.keys[index] ?? 0;
  const mask = style.formats.get(code) ?? "";
  if (/y|d/i.test(mask) || (code >= 14 && code <= 17) || code === 22) {
    const date = new Date(Math.round((Number(value) - style.epoch) * 86400000));
    if (Number.isFinite(date.getTime()))
      return date
        .toISOString()
        .slice(0, Number(value) % 1 ? 19 : 10)
        .replace("T", " ");
  }
  if (code === 9 || code === 10 || mask.includes("%")) return Number((Number(value) * 100).toFixed(6)) + "%";
  return value;
}

async function workbook(parts: Parts, out: TextMap) {
  const rel = await relationships(parts, "xl");
  const meta: { name: string; path: string }[] = [];
  const style: SheetStyle = { epoch: 25569, formats: new Map(), keys: [] };
  let absolute = 0;
  const used = new Set<string>();
  await read(parts.get("xl/workbook.xml"), {
    open(tag, a) {
      if (tag === "workbookPr" && /^(true|1)$/.test(a.date1904 ?? "")) style.epoch = 24107;
      if (tag !== "sheet") return;
      if (++absolute > 256) invalid();
      if (a.state?.toLowerCase().includes("hidden")) return;
      const path = rel ? rel.get(a["r:id"] ?? "") : "xl/worksheets/sheet" + absolute + ".xml";
      if (!path || !parts.has(path)) return;
      if (used.has(path)) invalid();
      used.add(path);
      const name = (a.name ?? "")
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
        .slice(0, 100)
        .trim();
      meta.push({ name: name || "Sheet " + absolute, path });
    },
  });
  const independent = !parts.has("xl/workbook.xml");
  if (independent)
    for (const path of [...parts.keys()].filter((path) => sheetPath.test(path)).sort(byNumber))
      meta.push({ name: "Sheet " + (meta.length + 1), path });
  await read(parts.get("xl/styles.xml"), {
    open(tag, a, stack) {
      if (tag === "numFmt" && a.numFmtId && a.formatCode)
        style.formats.set(Number(a.numFmtId), a.formatCode.slice(0, 512).replace(/"[^"]*"|\[[^\]]*]/g, ""));
      if (tag === "xf" && stack.at(-2) === "cellXfs") style.keys.push(Number(a.numFmtId ?? 0));
    },
  });
  const strings: string[] = [];
  let current = "";
  await read(parts.get("xl/sharedStrings.xml"), {
    open(tag) {
      if (tag === "si") current = "";
    },
    text(v, tag, stack) {
      if (tag === "t" && stack.includes("si") && !stack.includes("rPh")) current += v;
    },
    close(tag) {
      if (tag === "si") strings.push(current.replace(/[ \t\r\n]+/g, " ").trim());
    },
  });

  for (const [index, metaSheet] of meta.entries()) {
    if (out.full) {
      out.result.clipped = true;
      break;
    }
    if (!independent) {
      out.begin("worksheet", index + 1, metaSheet.name);
      out.append(metaSheet.name);
      out.newline();
    }
    let row = -1,
      column = -1,
      kind = "",
      value = "",
      fmt = 0,
      active = false;
    await read(parts.get(metaSheet.path), {
      open(tag, a) {
        if (tag === "row") {
          const r = Number(a.r);
          row = Number.isSafeInteger(r) && r > 0 ? r - 1 : row + 1;
          column = -1;
        }
        if (tag !== "c") return;
        if (active) invalid();
        active = true;
        const address = /^([A-Z]{1,3})\d+$/.exec(a.r ?? "");
        column = address ? [...address[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : column + 1;
        kind = a.t ?? "";
        fmt = Number(a.s ?? 0);
        value = "";
      },
      text(v, tag, stack) {
        if (active && (tag === "v" || (tag === "t" && stack.includes("is") && !stack.includes("rPh")))) value += v;
      },
      close(tag) {
        if (tag === "row") out.newline();
        if (tag !== "c") return;
        active = false;
        const string = displayed(value, kind, fmt, strings, style);
        const bounded = row >= 0 && row < 1048576 && column >= 0 && column < 16384;
        out.append(string, bounded ? [row, column] : undefined);
      },
    });
    out.end();
  }
  // Some imported archives have orphan parts but no workbook map.
  // Preserve the legacy text fallback without inventing a sheet position.
  if (independent)
    for (const s of strings) {
      if (out.full) break;
      out.append(s);
      out.newline();
    }
}

async function presentation(parts: Parts, out: TextMap) {
  const rel = await relationships(parts, "ppt");
  const ordered: string[] = [];
  const used = new Set<string>();
  await read(parts.get("ppt/presentation.xml"), {
    open(tag, a, stack) {
      if (tag !== "sldId" || stack.at(-2) !== "sldIdLst") return;
      const path = rel?.get(a["r:id"] ?? "");
      if (!path) return;
      if (used.has(path)) invalid();
      used.add(path);
      ordered.push(path);
    },
  });
  if (!rel || !parts.has("ppt/presentation.xml")) ordered.push(...[...parts.keys()].filter((path) => slidePath.test(path)).sort(byNumber));
  for (const [index, path] of ordered.entries()) {
    if (out.full) {
      out.result.clipped = true;
      break;
    }
    let paragraph = "";
    out.begin("slide", index + 1);
    await read(parts.get(path), {
      open(tag) {
        if (tag === "br") paragraph += "\n";
      },
      text(v, tag) {
        if (tag === "t") paragraph += v;
      },
      close(tag) {
        if (tag === "p") {
          out.append(paragraph);
          out.newline();
          paragraph = "";
        }
      },
    });
    out.append(paragraph);
    out.end();
  }
}

async function word(parts: Parts, out: TextMap) {
  const names = [...parts.keys()].filter((n) => wordPath.test(n) && n !== "word/document.xml").sort();
  for (const name of ["word/document.xml", ...names]) {
    if (out.full) {
      out.result.clipped = true;
      break;
    }
    let block = 0,
      paragraph = "";
    const main = name === "word/document.xml";
    out.end();
    await read(parts.get(name), {
      open(tag, _a, stack) {
        if (main && stack.at(-2) === "body" && (tag === "p" || tag === "tbl")) out.begin("paragraph", ++block);
        if (tag === "br" || tag === "tab") paragraph += " ";
      },
      text(v, tag, stack) {
        if (tag === "t" && !stack.includes("del")) paragraph += v;
      },
      close(tag, stack) {
        if (tag === "p" || tag === "tc") {
          out.append(paragraph);
          paragraph = "";
          if (tag === "p") out.newline();
        }
        if (stack.at(-1) === "body" && (tag === "p" || tag === "tbl")) out.end();
      },
    });
    out.append(paragraph);
  }
}

function repeated(raw: string | undefined, maximum: number) {
  const n = Math.floor(Number(raw));
  return n > 0 ? Math.min(n, maximum) : 1;
}
async function openDocument(parts: Parts, out: TextMap) {
  let value = "",
    tab = 0,
    page = 0,
    paragraph = 0;
  let row = 0,
    nextRow = 0,
    column = 0;
  let cell: [number, number] | undefined;
  let ignore = 0;
  const inBook = (stack: string[]) => stack.includes("spreadsheet");
  await read(parts.get("content.xml"), {
    open(tag, a, stack) {
      if (ignore) return;
      if (tag === "table" && stack.at(-2) === "spreadsheet") {
        if (/^(false|0)$/.test(a["table:display"] ?? "")) {
          ignore = stack.length;
          return;
        }
        const name = (a["table:name"] ?? "")
          .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
          .trim()
          .slice(0, 100);
        out.begin("worksheet", ++tab, name || "Sheet " + tab);
        row = nextRow = 0;
        column = 0;
        if (name) {
          out.append(name);
          out.newline();
        }
      }
      if (inBook(stack)) {
        if (tag === "table-row") {
          row = nextRow;
          nextRow += repeated(a["table:number-rows-repeated"], 1048576);
          column = 0;
        }
        if ((tag === "table-cell" || tag === "covered-table-cell") && stack.at(-2) === "table-row") {
          // Repeated ranges are stored once. Open their first occurrence,
          // without expanding a document-controlled repeat count in memory.
          cell = column < 16384 && row < 1048576 ? [row, column] : undefined;
          column += repeated(a["table:number-columns-repeated"], 16384);
        }
      }
      if (tag === "page" && stack.at(-2) === "presentation") out.begin("slide", ++page);
      if ((tag === "p" || tag === "h") && stack.includes("text") && !inBook(stack) && !stack.includes("presentation"))
        out.begin("paragraph", ++paragraph);
      if (tag === "tab" || tag === "s" || tag === "line-break") value += " ";
    },
    text(v, _tag, stack) {
      if (!ignore && (stack.includes("p") || stack.includes("h"))) value += v;
    },
    close(tag, stack) {
      if (ignore) {
        if (stack.length < ignore) ignore = 0;
        return;
      }
      if (tag === "p" || tag === "h") {
        out.append(value, cell);
        out.newline();
        value = "";
        if (stack.includes("text") && !inBook(stack) && !stack.includes("presentation")) out.end();
      }
      if (tag === "table-cell" || tag === "covered-table-cell") cell = undefined;
      if (tag === "page" || (tag === "table" && stack.at(-1) === "spreadsheet")) out.end();
    },
  });
}

export async function officeParts(bytes: Uint8Array, limit: number): Promise<MappedText | null> {
  const zip = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, checkCrc32: true, checkOverlappingEntry: true });
  const parts: Parts = new Map();
  let entries = 0,
    total = 0;
  try {
    for await (const entry of zip.getEntriesGenerator()) {
      if (++entries > 4096) return null;
      const path = entry.filename;
      if (entry.directory || !(allowed.test(path) || sheetPath.test(path) || slidePath.test(path) || wordPath.test(path))) continue;
      const size = entry.uncompressedSize;
      if (
        parts.has(path) ||
        entry.encrypted ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > 6 * MiB ||
        (total += size) > 16 * MiB ||
        parts.size >= 192
      )
        return null;
      parts.set(path, entry);
    }
    const out = new TextMap(limit);
    if (parts.has("word/document.xml")) await word(parts, out);
    else if (parts.has("xl/workbook.xml") || [...parts.keys()].some((p) => sheetPath.test(p))) await workbook(parts, out);
    else if (parts.has("content.xml")) await openDocument(parts, out);
    else await presentation(parts, out);
    return out.result.text ? out.finish() : null;
  } catch {
    return null;
  } finally {
    await zip.close();
  }
}
