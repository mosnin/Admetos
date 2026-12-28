import { diffLines } from "diff";
import { columnLabel, readDelimited, type Worksheet } from "./table";
import { MiB, extension, format } from "./formats";
import type { DriveItem } from "../../client/types";
import type { OfficeDocument } from "./office";

export type Surface = { text: string } | { sheets: Worksheet[] };
export interface Line {
  a?: number;
  b?: number;
  kind: "same" | "added" | "removed";
  eol: string;
  value: string;
}
export interface Cell {
  sheet: string;
  address: string;
  before: string;
  after: string;
}
export type Difference = { kind: "lines"; added: number; removed: number; rows: Line[] } | { kind: "cells"; count: number; rows: Cell[] };
export function compareLimit(item: DriveItem) {
  const { reader } = format(item);
  return reader === "office" ? 16 * MiB : reader === "table" ? 4 * MiB : ["markdown", "text", "code"].includes(reader) ? 2 * MiB : 0;
}

export function sourceText(bytes: ArrayBuffer) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (text.includes("\0")) throw new Error("Not UTF-8 text");
  return text;
}
function documentText(doc: Extract<OfficeDocument, { kind: "document" }>) {
  return doc.blocks
    .map((b) =>
      b.kind === "paragraph" ? b.runs.map((r) => r.text).join("") : b.kind === "table" ? b.rows.map((row) => row.join("\t")).join("\n") : "",
    )
    .join("\n");
}
export async function surface(bytes: ArrayBuffer, item: DriveItem, signal: AbortSignal): Promise<Surface> {
  const { reader } = format(item);
  if (reader === "office") {
    const doc = await (await import("./office")).readOffice(bytes, signal, true);
    if (doc.kind === "workbook") return { sheets: doc.sheets };
    return { text: documentText(doc) };
  }
  const text = sourceText(bytes);
  if (reader === "table") {
    const sheet = readDelimited(text, extension(item.name) === "tsv");
    if (sheet.malformed) throw new Error("Malformed table");
    return { sheets: [{ name: "Sheet", rows: sheet.rows, truncated: sheet.truncated }] };
  }
  return { text };
}
export function compare(a: Surface, b: Surface): Difference {
  if ("sheets" in a && "sheets" in b) return compareCells(a.sheets, b.sheets);
  if (!("text" in a && "text" in b)) throw new Error("Incompatible revisions");
  return compareText(a.text, b.text);
}
export function compareText(a: string, b: string): Extract<Difference, { kind: "lines" }> {
  // Bound CPU on repetitive, unrelated, or generated sources. Do not report
  // a partial or timed-out comparison as two identical versions.
  if (a.length + b.length > 4 * MiB || a.split("\n", 50002).length > 50000 || b.split("\n", 50002).length > 50000)
    throw new Error("Too many lines");
  const changes = diffLines(a, b, { timeout: 200, maxEditLength: 1500, oneChangePerToken: true });
  if (!changes) throw new Error("Too many changes");
  let left = 1,
    right = 1,
    added = 0,
    removed = 0;
  const rows: Line[] = [];
  for (const change of changes) {
    if (!change.value) continue;
    const value = change.value.replace(/\r?\n$/, "");
    const eol = change.value.endsWith("\r\n") ? "CRLF" : change.value.endsWith("\n") ? "LF" : "No newline";
    if (change.added) {
      added++;
      rows.push({ b: right++, kind: "added", eol, value });
    } else if (change.removed) {
      removed++;
      rows.push({ a: left++, kind: "removed", eol, value });
    } else rows.push({ a: left++, b: right++, kind: "same", eol, value });
  }
  return { kind: "lines", added, removed, rows };
}
export function nearby(rows: Line[], context = 3) {
  const keep = new Set<number>();
  for (let i = 0; i < rows.length; i++) if (rows[i]!.kind !== "same") for (let j = Math.max(i - context, 0); j <= i + context; j++) keep.add(j);
  return rows.filter((_, i) => keep.has(i));
}
function compareCells(a: Worksheet[], b: Worksheet[]): Extract<Difference, { kind: "cells" }> {
  const left = new Map(a.map((s) => [s.name, s])),
    right = new Map(b.map((s) => [s.name, s]));
  if ([...a, ...b].some((s) => s.truncated) || left.size !== a.length || right.size !== b.length)
    throw new Error("Truncated or ambiguous sheet");
  const rows: Cell[] = [];
  let count = 0;
  const record = (cell: Cell) => {
    count++;
    if (rows.length < 5000) rows.push(cell);
  };
  for (const sheet of new Set([...left.keys(), ...right.keys()])) {
    const x = left.get(sheet)?.rows ?? [],
      y = right.get(sheet)?.rows ?? [];
    if (!left.has(sheet) || !right.has(sheet))
      record({ sheet, address: "Worksheet", before: left.has(sheet) ? sheet : "", after: right.has(sheet) ? sheet : "" });
    for (let r = 0; r < Math.max(x.length, y.length); r++) {
      const old = x[r] ?? [],
        next = y[r] ?? [];
      for (let c = 0; c < Math.max(old.length, next.length); c++) {
        const before = old[c] ?? "",
          after = next[c] ?? "";
        if (before !== after) record({ sheet, address: columnLabel(c) + (r + 1), before, after });
      }
    }
  }
  return { kind: "cells", count, rows };
}

// The browser exposes LF even in a CRLF document. Compute offsets against
// the untouched source so unchanged lines, any BOM and Unicode stay intact.
export function editableText(text: string) {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}
export function patchFor(source: string, edited: string) {
  const before = editableText(source),
    after = edited.replace(/\r\n?/g, "\n");
  if (before === after) return null;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  if (/[\uD800-\uDBFF]/.test(before.charAt(start - 1))) start--;
  let end = before.length,
    next = after.length;
  while (end > start && next > start && before[end - 1] === after[next - 1]) {
    end--;
    next--;
  }
  if (/[\uDC00-\uDFFF]/.test(before.charAt(end))) {
    end++;
    next++;
  }
  let raw = source.startsWith("\uFEFF") ? 1 : 0;
  let i = 0;
  const toOffset = (pos: number) => {
    while (i < pos) {
      if (source.slice(raw, raw + 2) === "\r\n") raw++;
      i++;
      raw++;
    }
    return raw;
  };
  const eol = source.match(/\r\n?|\n/)?.[0] ?? "\n";
  return { start: toOffset(start), end: toOffset(end), replacement: after.slice(start, next).replaceAll("\n", eol) };
}
export function proposed(source: string, edit: { start: number; end: number; replacement: string }) {
  return source.slice(0, edit.start) + edit.replacement + source.slice(edit.end);
}
