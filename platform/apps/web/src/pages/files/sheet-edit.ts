import { cellLimit, columnLimit, rowLimit } from "./table";
import { type Point, type Rectangle } from "./sheet-view";

type Data = string[][];
const maxText = 8 * 1024 ** 2;
export const changes = {
  value: "Set a value",
  down: "Fill down from the top row",
  right: "Fill right from the left column",
  replace: "Find and replace text",
  clear: "Clear values",
  insertRows: "Insert empty rows above",
  insertColumns: "Insert empty columns before",
  removeRows: "Delete whole rows",
  removeColumns: "Delete whole columns",
};
export type BulkMode = keyof typeof changes;
export type RangeEdit = { mode: BulkMode; value: string; needle: string; whole: boolean };
type Edit = { rows: Data; count: number; target: Point } | { error: string };
export const noRoom = "This edit would exceed the sheet size limit.";
const tooLarge = "Choose a smaller range or shorten the text. The sheet limit is 8 MiB.";
const lengths = new WeakMap<string[], number>();

// Editing always replaces whole row arrays. Reuse the sizes of untouched
// rows to bound a sequence of pastes without rescanning every cell.
// The save path checks the final UTF-8 size, including quotes and delimiters.
export function validateInput(rows: Data) {
  let units = 0;
  for (const row of rows) {
    let size = lengths.get(row);
    if (size === undefined) {
      size = row.reduce((sum, value) => sum + value.length, 0);
      lengths.set(row, size);
    }
    units += size;
    if (units > maxText) return tooLarge;
  }
}
const outOfBounds = (h: number, w: number) => h > rowLimit || w > columnLimit || h * w > cellLimit;
const blank = (n: number) => Array<string>(n).fill("");

/** Estimate the text that can be duplicated before constructing a replacement.
 * A single cell can be several MiB. Never expand unbounded source text across a grid. */
function literal(text: string, needle: string, value: string, budget: number) {
  if (needle === value) return text;
  let size = text.length,
    start = 0;
  const chunks: string[] = [],
    pieces: string[] = [];
  for (let from = text.indexOf(needle); from !== -1; from = text.indexOf(needle, start)) {
    size += value.length - needle.length;
    if (size > budget && value.length >= needle.length) return;
    pieces.push(text.slice(start, from), value);
    // Keep replacement tokens literal. Bound intermediate references
    // even if a single character occurs millions of times.
    if (pieces.length >= 8192) {
      chunks.push(pieces.join(""));
      pieces.length = 0;
    }
    start = from + needle.length;
  }
  if (!start) return text;
  chunks.push(pieces.join(""), text.slice(start));
  return chunks.join("");
}
export function editRange(rows: Data, width: number, range: Rectangle, edit: RangeEdit): Edit {
  const { first, last, left, right } = range;
  const { mode, value, needle, whole } = edit;
  if (
    ![first, last, left, right].every(Number.isSafeInteger) ||
    first < 0 ||
    last < first ||
    left < 0 ||
    right < left ||
    last >= rows.length ||
    right >= width
  )
    return { error: "Choose cells inside this sheet." };
  const height = last - first + 1,
    cols = right - left + 1;
  const target: Point = [first, left];
  if (mode === "removeRows") {
    if (height === rows.length) return { error: "Keep at least one row." };
    const next = rows.slice(0, first).concat(rows.slice(last + 1));
    return { rows: next, count: height, target: [Math.min(first, next.length - 1), left] };
  }
  if (mode === "removeColumns") {
    if (cols === width) return { error: "Keep at least one column." };
    return {
      rows: rows.map((r) => (r.length <= left ? r : r.slice(0, left).concat(r.slice(right + 1)))),
      count: cols,
      target: [first, Math.min(left, width - cols - 1)],
    };
  }
  if (mode === "insertRows") {
    if (outOfBounds(rows.length + height, width)) return { error: noRoom };
    return {
      rows: rows.slice(0, first).concat(
        Array.from({ length: height }, () => blank(width)),
        rows.slice(first),
      ),
      count: height,
      target,
    };
  }
  if (mode === "insertColumns") {
    if (outOfBounds(rows.length, width + cols)) return { error: noRoom };
    return { rows: rows.map((r) => (r.length <= left ? r : r.slice(0, left).concat(blank(cols), r.slice(left)))), count: cols, target };
  }
  if (mode === "replace" && !needle) return { error: "Enter the text to find." };
  if (mode === "value" && !value) return { error: "Enter a value or choose Clear values." };
  if (mode === "down" && height === 1) return { error: "Choose at least two rows." };
  if (mode === "right" && cols === 1) return { error: "Choose at least two columns." };
  if (height * cols > cellLimit) return { error: noRoom };
  let count = 0,
    budget = maxText,
    cells = 0;
  const next = rows.slice();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    cells += r.length;
    for (let j = 0; j < r.length; j++) if (i < first || i > last || j < left || j > right) budget -= r[j]!.length;
  }
  for (let y = first; y <= last; y++) {
    const previous = rows[y]!;
    let row = previous;
    for (let x = left; x <= right; x++) {
      const current = previous[x] ?? "";
      let result: string | undefined;
      switch (mode) {
        case "value":
          result = value;
          break;
        case "down":
          result = rows[first]![x] ?? "";
          break;
        case "right":
          result = previous[left] ?? "";
          break;
        case "clear":
          result = "";
          break;
        case "replace":
          result = whole ? (current === needle ? value : current) : literal(current, needle, value, budget);
          break;
      }
      if (result === undefined || (budget -= result.length) < 0) return { error: tooLarge };
      if (result === current) continue;
      if (row === previous) row = previous.slice();
      while (row.length <= x) {
        if (++cells > cellLimit) return { error: noRoom };
        row.push("");
      }
      row[x] = result;
      count++;
    }
    next[y] = row;
  }
  return { rows: next, count, target };
}

export type Change = { before: Data; after: Data; from: Point; to: Point; label: string; time: number };
export type History = { past: Change[]; future: Change[] };
export const emptyHistory = (): History => ({ past: [], future: [] });
// Rows are immutable. Count shared rows once, including undo and redo.
// Values shared by separate rows may be overestimated, which trims sooner.
function trim(entries: Change[]) {
  let cost = 0;
  const seen = new Set<string[]>();
  for (let i = entries.length - 1; i >= 0; i--) {
    const c = entries[i]!;
    if (i === entries.length - 1) for (const row of c.after) seen.add(row);
    cost += c.before.length * 8;
    for (const row of c.before) {
      if (seen.has(row)) continue;
      seen.add(row);
      cost += 24 + 8 * row.length;
      for (const s of row) cost += 2 * s.length;
    }
    if (cost > 24 * 1024 ** 2) return entries.slice(Math.min(entries.length - 1, i + 1));
  }
  return entries;
}
export function record(history: History, edit: Change): History {
  const { past, future } = history;
  const previous = past.at(-1);
  if (!previous || previous.after !== edit.before) return { past: [edit], future: [] };
  const gap = edit.time - previous.time;
  if (
    edit.label === "edit" &&
    previous.label === "edit" &&
    !future.length &&
    gap >= 0 &&
    gap <= 900 &&
    edit.from[0] === previous.from[0] &&
    edit.from[1] === previous.from[1]
  ) {
    return { past: [...past.slice(0, -1), { ...edit, before: previous.before }], future: [] };
  }
  return { past: trim([...past.slice(-29), edit]), future: [] };
}
export function travel(history: History, rows: Data, direction: "undo" | "redo") {
  const { past, future } = history;
  if (direction === "undo") {
    const c = past.at(-1);
    if (!c || c.after !== rows) return;
    return { history: { past: past.slice(0, -1), future: [...future, c] }, rows: c.before, target: c.from };
  }
  const c = future.at(-1);
  if (!c || c.before !== rows) return;
  return { history: { past: [...past, c], future: future.slice(0, -1) }, rows: c.after, target: c.to };
}
