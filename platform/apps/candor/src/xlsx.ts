/**
 * The first sheet of an XLSX workbook as a table of text cells (ADR 0078
 * decision 16): enough to import a questionnaire, and nothing more. No
 * formulas are evaluated (a cell's cached value is read as text), no styles,
 * no macros, no external links. Written for Candor with no dependency: an
 * XLSX file is a ZIP archive of XML parts, read here with the platform's own
 * `DecompressionStream("deflate-raw")`.
 *
 * A workbook is untrusted input, so every size is bounded: the archive's
 * entries, each part's inflated size (counted while inflating, whatever the
 * archive claims), the parts read in total and the cells kept. ZIP64,
 * encryption and any compression but stored and deflate are refused.
 */

export const XLSX_LIMITS = {
  entries: 4000,
  /** Inflated bytes of one part. */
  partBytes: 32 * 1024 * 1024,
  /** Inflated bytes read across the parts Candor opens. */
  totalBytes: 64 * 1024 * 1024,
  cells: 200_000,
  columns: 64,
} as const;

export class XlsxError extends Error {}

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

interface Entry {
  name: string;
  method: number;
  flags: number;
  compressed: number;
  size: number;
  offset: number;
}

/** The central directory: every entry's name, method, sizes and where its local header is. */
function entries(buf: Uint8Array): Map<string, Entry> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError("not a ZIP archive");
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  let p = view.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff || cdSize === 0xffffffff) throw new XlsxError("ZIP64 archives are not read");
  if (count > XLSX_LIMITS.entries) throw new XlsxError("too many entries");
  if (p + cdSize > buf.length) throw new XlsxError("the central directory is cut short");
  const out = new Map<string, Entry>();
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || view.getUint32(p, true) !== SIG_CENTRAL) throw new XlsxError("a damaged central directory");
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compressed = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const offset = view.getUint32(p + 42, true);
    const name = decoder.decode(buf.subarray(p + 46, p + 46 + nameLen));
    out.set(name, { name, method, flags, compressed, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** One part's bytes, inflated with a running count that stops at the limit, whatever the header said. */
async function readPart(buf: Uint8Array, e: Entry, budget: { left: number }): Promise<Uint8Array> {
  if (e.flags & 0x1) throw new XlsxError("encrypted workbooks are not read");
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (e.offset + 30 > buf.length || view.getUint32(e.offset, true) !== SIG_LOCAL) throw new XlsxError("a damaged entry");
  const start = e.offset + 30 + view.getUint16(e.offset + 26, true) + view.getUint16(e.offset + 28, true);
  if (start + e.compressed > buf.length) throw new XlsxError("an entry is cut short");
  const data = buf.subarray(start, start + e.compressed);
  const cap = Math.min(XLSX_LIMITS.partBytes, budget.left);
  if (e.method === 0) {
    if (data.length > cap) throw new XlsxError("a part is too large");
    budget.left -= data.length;
    return data;
  }
  if (e.method !== 8) throw new XlsxError("an unsupported compression method");
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > cap) throw new XlsxError("a part is too large");
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    throw err instanceof XlsxError ? err : new XlsxError("a part does not inflate");
  }
  budget.left -= total;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** XML character data as text: the five named entities and numeric references; anything else stays as written. */
export function xmlText(s: string): string {
  return s.replace(/&(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[ref] ?? whole;
  });
}

/** The text of every `<t>` in a fragment (a shared string or an inline string, rich runs joined). */
function texts(fragment: string): string {
  let out = "";
  for (const m of fragment.matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g)) out += xmlText(m[1] ?? "");
  return out;
}

const attr = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1];

/** "AB" to 27 (zero-based column). */
function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Which part is the first sheet: the workbook's first `<sheet>`, through its relationship, else sheet1.xml. */
function firstSheetPath(workbook: string | null, rels: string | null): string {
  const first = workbook ? /<(?:\w+:)?sheet\b([^>]*)\/?>/.exec(workbook) : null;
  const rid = first ? /(?:^|\s)(?:\w+:)?id="([^"]*)"/.exec(first[1]!)?.[1] : undefined;
  if (rid && rels) {
    for (const m of rels.matchAll(/<(?:\w+:)?Relationship\b([^>]*)\/?>/g)) {
      if (attr(m[1]!, "Id") !== rid) continue;
      const target = attr(m[1]!, "Target");
      if (!target) break;
      const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
      // Only a part inside the workbook's own folder; a `..` would name something else.
      if (/^xl\/[A-Za-z0-9_/.-]+\.xml$/.test(path) && !path.includes("..")) return path;
      break;
    }
  }
  return "xl/worksheets/sheet1.xml";
}

/** The first sheet of an XLSX workbook as rows of text cells, in row order; gaps between rows are empty rows. */
export async function readXlsxTable(bytes: Uint8Array): Promise<string[][]> {
  const zip = entries(bytes);
  const budget = { left: XLSX_LIMITS.totalBytes };
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const part = async (name: string) => {
    const e = zip.get(name);
    return e ? decoder.decode(await readPart(bytes, e, budget)) : null;
  };
  const sheetPath = firstSheetPath(await part("xl/workbook.xml"), await part("xl/_rels/workbook.xml.rels"));
  const sheet = await part(sheetPath);
  if (sheet === null) throw new XlsxError("the workbook has no sheet");
  const sharedXml = await part("xl/sharedStrings.xml");
  const shared: string[] = [];
  if (sharedXml) for (const m of sharedXml.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)) shared.push(texts(m[1]!));

  const table: string[][] = [];
  let cells = 0;
  let nextRow = 1;
  for (const r of sheet.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const declared = Number(attr(r[1]!, "r"));
    const rowNumber = Number.isInteger(declared) && declared >= nextRow ? declared : nextRow;
    if (rowNumber - 1 > 100_000) throw new XlsxError("rows too far down");
    while (table.length < rowNumber - 1) table.push([]);
    nextRow = rowNumber + 1;
    const row: string[] = [];
    let nextCol = 0;
    for (const c of (r[2] ?? "").matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      if (++cells > XLSX_LIMITS.cells) throw new XlsxError("too many cells");
      const ref = /^([A-Z]{1,3})[0-9]+$/.exec(attr(c[1]!, "r") ?? "");
      const col = ref ? columnIndex(ref[1]!) : nextCol;
      nextCol = col + 1;
      if (col >= XLSX_LIMITS.columns) continue;
      const type = attr(c[1]!, "t") ?? "n";
      const inner = c[2] ?? "";
      const v = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1];
      let value = "";
      if (type === "s") value = v !== undefined ? (shared[Number(xmlText(v))] ?? "") : "";
      else if (type === "inlineStr") value = texts(inner);
      else if (type === "b") value = v === undefined ? "" : xmlText(v) === "1" ? "TRUE" : "FALSE";
      else value = v === undefined ? "" : xmlText(v);
      while (row.length < col) row.push("");
      row[col] = value;
    }
    table.push(row);
  }
  return table;
}

/** Whether bytes start like a ZIP archive (an XLSX workbook). */
export const looksLikeZip = (bytes: Uint8Array) => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
