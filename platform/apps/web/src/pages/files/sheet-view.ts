import { cellLimit, cellPosition, columnLabel, delimitedText } from "./table";

export const tests = {
  contains: "Contains",
  is: "Equals",
  not: "Doesn’t contain",
  starts: "Starts with",
  empty: "Is empty",
  filled: "Is not empty",
  above: "Greater than",
  atLeast: "At least",
  below: "Less than",
  atMost: "At most",
};
export type Rule = { column: number; op: keyof typeof tests; value: string };
export type SheetView = { header: boolean; rules: Rule[]; order?: { column: number; ascending: boolean } };
export const emptyRule = (column: number): Rule => ({ column, op: "contains", value: "" });
export const hasInput = (op: Rule["op"]) => op !== "empty" && op !== "filled";
export const numeric = (op: Rule["op"]) => op === "above" || op === "below" || op === "atLeast" || op === "atMost";

// Use displayed decimal numbers only. Never interpret a formula or
// guess at the currency, percent scale or grouping of a formatted cell.
export function decimal(value: string) {
  const text = value.trim();
  if (text.length > 128 || !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) return;
  const n = Number(text);
  if (Number.isFinite(n)) return n;
}
const fold = (value: string) => value.trim().normalize("NFC").toLocaleLowerCase();
export function validRule(rule: Rule) {
  return !hasInput(rule.op) || (numeric(rule.op) ? decimal(rule.value) !== undefined : !!rule.value.trim());
}
function check(rule: Rule) {
  const needle = fold(rule.value),
    number = decimal(rule.value);
  return (row: string[]) => {
    const value = row[rule.column] ?? "";
    switch (rule.op) {
      case "contains":
        return fold(value).includes(needle);
      case "is":
        return fold(value) === needle;
      case "not":
        return !fold(value).includes(needle);
      case "starts":
        return fold(value).startsWith(needle);
      case "empty":
        return !value.trim();
      case "filled":
        return !!value.trim();
    }
    const n = decimal(value);
    if (n === undefined || number === undefined) return false;
    switch (rule.op) {
      case "above":
        return n > number;
      case "atLeast":
        return n >= number;
      case "below":
        return n < number;
      case "atMost":
        return n <= number;
    }
  };
}

/** Positions always point into the unmodified sheet. Use the original
 * row id for links, comments, row headers and exports. */
export function viewRows(rows: string[][], view?: SheetView) {
  const all = Array.from({ length: rows.length }, (_, i) => i);
  if (!view || !rows.length) return all;
  const conditions = view.rules.map(check);
  const filtered = all.filter((n) => (!view.header || n !== 0) && conditions.every((test) => test(rows[n]!)));
  if (view.order) {
    const { column, ascending } = view.order;
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    const keys = rows.map((row) => {
      const v = row[column]?.trim() ?? "";
      return { v, n: decimal(v) };
    });
    filtered.sort((a, b) => {
      const x = keys[a]!,
        y = keys[b]!;
      if (!x.v || !y.v) return Number(!x.v) - Number(!y.v);
      if (x.n !== undefined && y.n !== undefined) return (ascending ? 1 : -1) * (x.n - y.n);
      if (x.n !== undefined || y.n !== undefined) return x.n !== undefined ? -1 : 1;
      return (ascending ? 1 : -1) * collator.compare(x.v, y.v);
    });
  }
  return view.header ? [0, ...filtered] : filtered;
}
export type Point = [number, number]; // row, column in the current view
export type Rectangle = { first: number; last: number; left: number; right: number };
export function rectangle([r, c]: Point, [y, x]: Point): Rectangle {
  return { first: Math.min(r, y), last: Math.max(r, y), left: Math.min(c, x), right: Math.max(c, x) };
}
export const cellName = ([r, c]: Point, order: number[]) => columnLabel(c) + ((order[r] ?? r) + 1);

export function readRange(input: string, order: number[], width: number, sourceRows: number): [Point, Point] | undefined {
  const parts = input.trim().split(":");
  if (!parts.length || parts.length > 2) return;
  const a = cellPosition(parts[0]!, 0, sourceRows, width),
    b = cellPosition(parts.at(-1)!, 0, sourceRows, width);
  if (!a || !b) return;
  const start = order.indexOf(a.row),
    end = order.indexOf(b.row);
  if (start < 0 || end < 0) return;
  return [
    [start, a.column],
    [end, b.column],
  ];
}

export function rangeFacts(rows: string[][], r: Rectangle) {
  let count = 0,
    numbers = 0,
    sum = 0,
    correction = 0,
    min = Infinity,
    max = -Infinity;
  const total = (r.last - r.first + 1) * (r.right - r.left + 1);
  for (let y = r.first; y <= r.last; y++) {
    const row = rows[y] ?? [];
    // Some worksheets are sparse. Never allocate a padded copy just
    // to count empty cells or compute a summary.
    for (let x = r.left; x <= r.right && x < row.length; x++) {
      const value = row[x]?.trim();
      if (!value) continue;
      count++;
      const n = decimal(value);
      if (n === undefined) continue;
      const next = sum + n;
      correction += Math.abs(sum) >= Math.abs(n) ? sum - next + n : n - next + sum;
      sum = next;
      min = Math.min(n, min);
      max = Math.max(n, max);
      numbers++;
    }
  }
  const result = sum + correction;
  return {
    total,
    count,
    numbers,
    sum: numbers && Number.isFinite(result) ? result : undefined,
    mean: numbers && Number.isFinite(result) ? result / numbers : undefined,
    min: numbers ? min : undefined,
    max: numbers ? max : undefined,
  };
}

export function selectedText(rows: string[][], r: Rectangle) {
  if ((r.last - r.first + 1) * (r.right - r.left + 1) > cellLimit) return;
  const data: string[][] = [];
  let budget = 0;
  for (let y = r.first; y <= r.last; y++) {
    const row: string[] = [];
    for (let x = r.left; x <= r.right; x++) {
      let v = rows[y]?.[x] ?? "";
      // Clipboard recipients may evaluate leading operators as formulas.
      // Keep explicitly signed decimal numbers usable as numbers.
      if ((/^[\t\r\n]/.test(v) || /^[=+@-]/.test(v.replace(/[^ -\uffff]/g, " ").trimStart())) && decimal(v) === undefined) v = "'" + v;
      budget += v.length + 1;
      if (budget > 4 * 1024 * 1024) return;
      row.push(v);
    }
    data.push(row);
  }
  const result = delimitedText(data, { delimiter: "\t", newline: "\n" });
  return new TextEncoder().encode(result).byteLength <= 4 * 1024 * 1024 ? result : undefined;
}
