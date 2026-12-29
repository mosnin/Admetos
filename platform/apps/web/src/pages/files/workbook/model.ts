import * as v from "valibot";
import { boundedList, colorHex, dataObject, fields, whole, xmlText } from "../office-fields";
import { columnLabel, type Worksheet } from "../table";

export const MAX_ROWS = 2000,
  MAX_COLS = 64,
  MAX_CELLS = 20000,
  MAX_TABS = 12;
export const BOOK_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const column = whole(0, MAX_COLS - 1);
const value = fields({
  input: xmlText(8192),
  bold: v.optional(v.boolean()),
  italic: v.optional(v.boolean()),
  underline: v.optional(v.boolean()),
  align: v.optional(v.picklist(["left", "center", "right"])),
  fill: v.optional(colorHex),
  ink: v.optional(colorHex),
  format: v.optional(v.picklist(["general", "number", "currency", "percent", "date", "integer"])),
});
export type Cell = v.InferOutput<typeof value>;
export const formats = {
  general: "General",
  number: "#,##0.00",
  currency: '"$"#,##0.00',
  percent: "0.00%",
  date: "yyyy-mm-dd",
  integer: "#,##0",
};
const rule = v.pipe(
  fields({
    column,
    kind: v.picklist(["whole", "positive", "list", "percent"]),
    choices: boundedList(
      v.pipe(
        xmlText(55),
        v.check((s) => s.length > 0 && !/[,;"\r\n]/.test(s)),
      ),
      24,
    ),
  }),
  v.check((r) => r.kind !== "list" || (r.choices.length > 0 && r.choices.join(",").length <= 250)),
);
const chart = fields({ kind: v.picklist(["column", "line", "pie"]), title: xmlText(80), labels: column, values: column });
const cells = v.pipe(
  v.custom<Record<string, unknown>>((raw) => {
    if (!dataObject(raw)) return false;
    const keys = Object.keys(raw);
    return keys.length <= MAX_CELLS && keys.every((k) => /^(0|[1-9]\d{0,5})$/.test(k));
  }),
  v.record(v.string(), value),
);
const sheet = fields({
  name: v.pipe(
    v.string(),
    v.regex(/^[A-Za-z_][A-Za-z0-9_]{0,30}$/),
    v.check((s) => !/^[a-z]{1,3}[0-9]+$/i.test(s)),
  ),
  columns: whole(1, MAX_COLS),
  rows: whole(1, MAX_ROWS),
  cells,
  freeze: v.boolean(),
  rules: boundedList(rule, MAX_COLS),
  chart: v.optional(chart),
});
export type Sheet = v.InferOutput<typeof sheet>;
export type Validation = v.InferOutput<typeof rule>;
export type Chart = v.InferOutput<typeof chart>;
export type Book = { version: 1; tabs: Sheet[] };
export type Reading = { text: string; amount?: number; error?: boolean };
export type View = Record<string, Reading>[];
export type BookSource = { kind: "blank" } | { kind: "native"; book: Book } | { kind: "values"; sheets: Worksheet[]; name: string };
export type Result = { view: View; bytes?: Uint8Array };
export const address = (r: number, c: number) => String(r * MAX_COLS + c);
export const rowOf = (k: string) => Math.floor(Number(k) / MAX_COLS);
export const colOf = (k: string) => Number(k) % MAX_COLS;
export const cellName = (r: number, c: number) => columnLabel(c) + (r + 1);
export const cell = (s: Sheet, r: number, c: number): Cell => s.cells[address(r, c)] ?? { input: "" };
export const emptySheet = (name = "Data"): Sheet => ({ name, columns: 12, rows: 60, cells: {}, freeze: false, rules: [] });
export const header: Partial<Cell> = { bold: true, fill: "#235a53", ink: "#ffffff" };
const schema = fields({ version: v.literal(1), tabs: boundedList(sheet, MAX_TABS, 1) });

// Parse the permitted formula vocabulary before executing *or exporting*.
// External references, URLs, links, names, macros and dynamic data functions
// aren't part of this grammar. All references and ranges are bounded.
const functions = new Set(
  "SUM SUMIF SUMIFS SUMPRODUCT AVERAGE AVERAGEIF AVERAGEIFS ABS COUNT COUNTIF COUNTIFS COUNTA COUNTBLANK MIN MAX MEDIAN PRODUCT ROUND ROUNDUP ROUNDDOWN INT MOD POWER SQRT STDEV STDEV.S STDEV.P LARGE SMALL RANK MINIFS MAXIFS IF IFS AND OR NOT IFERROR TRUE FALSE ISNUMBER ISTEXT ISBLANK ISERROR INDEX MATCH VLOOKUP HLOOKUP XLOOKUP FIND SEARCH LEFT RIGHT MID LEN LOWER UPPER TRIM TEXT CONCATENATE CONCAT TEXTJOIN SUBSTITUTE VALUE YEAR MONTH DAY DATE TODAY NOW WEEKDAY NETWORKDAYS DAYS DATEDIF EDATE EOMONTH HOUR MINUTE SECOND TIME PMT NPV IRR".split(
    " ",
  ),
);
const token =
  /"(?:[^"]|"")*"|(?:[a-z_][a-z0-9_]*!)?\$?[a-z]{1,3}\$?[1-9]\d*(?![\w(])|[a-z_][a-z0-9_.]*|\d+(?:\.\d*)?(?:e[+-]?\d+)?|[ \t()+\-*/^%,&:<>.=]/iy;
export function validFormula(input: string, names: string[]) {
  if (!input.startsWith("=")) return true;
  if (input.length < 2 || input.length > 1024) return false;
  let at = 1,
    depth = 0,
    count = 0;
  const tabs = names.map((s) => s.toUpperCase());
  while (at < input.length) {
    token.lastIndex = at;
    const value = token.exec(input)?.[0]?.toUpperCase();
    if (!value || ++count > 300) return false;
    at += value.length;
    if (value.startsWith('"')) continue;
    const ref = /^(?:([A-Z_][A-Z0-9_]*)!)?\$?([A-Z]{1,3})\$?(\d+)$/.exec(value);
    if (ref) {
      const col = [...ref[2]!].reduce((n, s) => n * 26 + s.charCodeAt(0) - 64, 0);
      if (col > MAX_COLS || Number(ref[3]) > MAX_ROWS || (ref[1] && !tabs.includes(ref[1]))) return false;
      continue;
    }
    if (/^[A-Z_]/.test(value) && (!functions.has(value) || (!["TRUE", "FALSE"].includes(value) && input.slice(at).trimStart()[0] !== "(")))
      return false;
    if (value === "(" && ++depth > 24) return false;
    if (value === ")" && --depth < 0) return false;
  }
  return !depth;
}
function checkBounds(book: Book, draft = false) {
  const names = book.tabs.map((t) => t.name);
  if (new Set(names.map((s) => s.toLowerCase())).size !== names.length) throw Error("Choose different sheet names.");
  let cells = 0,
    formulas = 0;
  for (const tab of book.tabs) {
    for (const [k, c] of Object.entries(tab.cells)) {
      if (rowOf(k) >= tab.rows || colOf(k) >= tab.columns) throw Error("A cell is outside this sheet.");
      if (++cells > MAX_CELLS) throw Error("Keep the workbook under 20,000 filled or formatted cells.");
      if (!draft && c.input.startsWith("=")) {
        if (++formulas > 1000) throw Error("Keep the workbook under 1,000 formulas.");
        if (!validFormula(c.input, names))
          throw Error(
            "Check the formula in " +
              tab.name +
              " " +
              cellName(rowOf(k), colOf(k)) +
              ". Only local cells and supported functions are available.",
          );
      }
    }
    if (tab.rules.some((r) => r.column >= tab.columns) || new Set(tab.rules.map((r) => r.column)).size !== tab.rules.length)
      throw Error("Check the column rules.");
    if (tab.chart && Math.max(tab.chart.labels, tab.chart.values) >= tab.columns) throw Error("Check the chart columns.");
  }
  if (!draft && new TextEncoder().encode(JSON.stringify(book)).length > 2 * 1024 * 1024) throw Error("Keep workbook data under 2 MiB.");
  return book;
}
export function parseBook(raw: unknown): Book {
  const parsed = v.safeParse(schema, raw, { abortEarly: true });
  if (!parsed.success) throw Error("Check sheet names, sizes and cell values. Sheet names use letters, numbers and underscores.");
  return checkBounds(parsed.output);
}
export function numeric(value: string) {
  return /^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?%?$/.test(value) && Number.isFinite(Number(value.replace(/%$/, "")));
}
// Never upgrade imported data or pasted multi-cell text to executable formulas.
export function literal(value: string) {
  if (!value) return "";
  if (numeric(value) && value.replace(/[^0-9]/g, "").length <= 15) return value;
  return "'" + value;
}
export function engineInput(s: string) {
  if (!s.startsWith("=") && /^\s*[=+@-]/.test(s) && !numeric(s)) return "'" + s;
  return s;
}
export const displayInput = (s: string) => (s.startsWith("'") ? s.slice(1) : s);
export function canImport(sheets: Worksheet[]) {
  return (
    sheets.length > 0 &&
    sheets.length <= MAX_TABS &&
    !sheets.some((s) => s.truncated || s.rows.length > MAX_ROWS || s.rows.some((r) => r.length > MAX_COLS)) &&
    sheets.reduce((n, s) => n + s.rows.reduce((sum, r) => sum + r.filter(Boolean).length, 0), 0) <= MAX_CELLS
  );
}
export function imported(sheets: Worksheet[]): Book {
  if (!canImport(sheets)) throw Error("Choose complete sheets with up to 2,000 rows and 64 columns each.");
  const used = new Set<string>();
  const tabs = sheets.map((s, i) => {
    let name = s.name
      .replace(/\.[^.]+$/, "")
      .replace(/[^A-Za-z0-9_]+/g, "_")
      .slice(0, 25);
    if (!/^[A-Za-z_]/.test(name) || /^[a-z]{1,3}\d+$/i.test(name)) name = "Data_" + (i + 1);
    while (used.has(name.toLowerCase())) name += "_";
    used.add(name.toLowerCase());
    const tab = emptySheet(name);
    tab.rows = Math.max(60, s.rows.length);
    tab.columns = Math.max(12, ...s.rows.map((r) => r.length));
    s.rows.forEach((r, y) =>
      r.forEach((v, x) => {
        if (v) tab.cells[address(y, x)] = { input: literal(v), ...(y ? {} : header) };
      }),
    );
    tab.freeze = true;
    return tab;
  });
  return parseBook({ version: 1, tabs });
}
export function initial(source: BookSource, recovered?: string): Book {
  // Keep unfinished formulas editable on recovery. The engine and export
  // always revalidate the complete workbook before doing any work.
  if (recovered !== undefined) return checkBounds(v.parse(schema, JSON.parse(recovered), { abortEarly: true }), true);
  if (source.kind === "native") return parseBook(source.book);
  if (source.kind === "values") return imported(source.sheets);
  return { version: 1, tabs: [emptySheet()] };
}
export function dataRows(s: Sheet) {
  let last = 0;
  for (const [key, v] of Object.entries(s.cells)) if (v.input) last = Math.max(last, rowOf(key));
  return last;
}
export const columnTitle = (s: Sheet, c: number) =>
  columnLabel(c) + (cell(s, 0, c).input ? " · " + displayInput(cell(s, 0, c).input).slice(0, 60) : "");
export function ruleError(s: Sheet, r: number, c: number, v: Reading | undefined) {
  const rule = s.rules.find((x) => x.column === c);
  if (!r || !rule || !v?.text) return;
  if (rule.kind === "list") return rule.choices.includes(v.text) ? undefined : "Choose a value in the list.";
  const n = v.amount;
  if (rule.kind === "whole") return n !== undefined && Number.isInteger(n) ? undefined : "Enter a whole number.";
  if (rule.kind === "positive") return n !== undefined && n >= 0 ? undefined : "Enter zero or a positive number.";
  return n !== undefined && n >= 0 && n <= 1 ? undefined : "Enter a percentage from 0% to 100%.";
}
export function issues(book: Book, view: View) {
  const result: { tab: number; r: number; c: number; message: string }[] = [];
  for (const [tab, t] of book.tabs.entries()) {
    for (const [k, reading] of Object.entries(view[tab] ?? {})) {
      const r = rowOf(k),
        c = colOf(k);
      const message = reading.error ? "Check this formula." : ruleError(t, r, c, reading);
      if (message) result.push({ tab, r, c, message });
    }
  }
  return result;
}
export function series(t: Sheet, view: View[number], chart: Chart) {
  const points: { label: string; n: number; row: number }[] = [];
  const last = dataRows(t);
  for (let i = 1; i <= last; i++) {
    const label = view[address(i, chart.labels)]?.text,
      amount = view[address(i, chart.values)]?.amount;
    if (label && typeof amount === "number" && Number.isFinite(amount)) points.push({ label, n: amount, row: i });
  }
  return points;
}
export type Pivot = { group: number; across?: number; values: number; measure: "sum" | "average" | "count"; name: string };
/** A visible cross-tab of ordinary Excel formulas. Changes in the original
 * range recalculate both here and in Excel. A new category needs a refresh. */
export function pivot(book: Book, index: number, view: View[number], p: Pivot) {
  const source = book.tabs[index]!,
    last = dataRows(source);
  const field = (c: number) => Array.from({ length: last }, (_, n) => view[address(n + 1, c)]?.text ?? "");
  const categories = (c: number) => [...new Set(field(c).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const groups = categories(p.group),
    across = p.across != null ? categories(p.across) : [""];
  if ([...groups, ...across].some((label) => /[?*~]/.test(label) || /^[=<>]/.test(label)))
    throw Error("Use categories without wildcards or comparison signs for this summary.");
  if (!groups.length || !across.length) throw Error("Choose a column with values below its heading.");
  if (groups.length * across.length > 300 || across.length > 22) throw Error("Choose up to 300 groups and 22 column categories.");
  const valueLabel = displayInput(cell(source, 0, p.values).input) || columnLabel(p.values);
  const t = emptySheet(p.name);
  t.freeze = true;
  t.rows = Math.max(60, groups.length + 1);
  t.columns = Math.max(12, across.length + 1);
  t.cells["0"] = { input: literal(displayInput(cell(source, 0, p.group).input) || "Group"), ...header };
  const ref = (c: number) => source.name + "!$" + columnLabel(c) + "$2:$" + columnLabel(c) + "$" + (last + 1);
  for (const [col, heading] of across.entries()) {
    t.cells[address(0, col + 1)] = { input: literal(heading || p.measure + " · " + valueLabel), ...header };
  }
  for (const [i, label] of groups.entries()) {
    const row = i + 1;
    t.cells[address(row, 0)] = { input: literal(label), bold: true };
    for (const [c] of across.entries()) {
      const criteria =
        ref(p.group) + ",$A" + (row + 1) + (p.across === undefined ? "" : "," + ref(p.across) + "," + columnLabel(c + 1) + "$1");
      const input =
        p.measure === "count"
          ? "=COUNTIFS(" + criteria + "," + ref(p.values) + ',"<>")'
          : p.measure === "average"
            ? "=IFERROR(AVERAGEIFS(" + ref(p.values) + "," + criteria + "),0)"
            : "=SUMIFS(" + ref(p.values) + "," + criteria + ")";
      t.cells[address(row, c + 1)] = { input, format: p.measure === "count" ? "integer" : "number" };
    }
  }
  return parseBook({ ...book, tabs: [...book.tabs, t] });
}
