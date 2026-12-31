import { describe, expect, it } from "vitest";
import {
  boxSelection,
  clearSelection,
  currentSelection,
  isComplete,
  moveAnchor,
  replaceSelection,
  selectedItems,
  toggleItem,
} from "../src/pages/files/browser/selection";
import { adjacentRow, nextMatch } from "../src/pages/files/browser/navigation";

const rows = "abcdef".split("").map((id) => ({ id, name: id.toUpperCase() }));
const names = (entries: typeof rows) => entries.map((r) => r.name);

describe("Files selection membership", () => {
  it("preserves independent picks and shrinks the end of a Shift range", () => {
    let state = clearSelection<(typeof rows)[number]>();
    state = toggleItem(state, rows, "a");
    state = toggleItem(state, rows, "c");
    const extended = toggleItem(state, rows, "f", { range: true });
    expect(names(selectedItems(extended, rows))).toEqual(["A", "C", "D", "E", "F"]);
    const shorter = toggleItem(extended, rows, "d", { range: true });
    expect(names(selectedItems(shorter, rows))).toEqual(["A", "C", "D"]);
    const reversed = toggleItem(shorter, rows, "b", { range: true });
    expect(names(selectedItems(reversed, rows))).toEqual(["A", "B", "C"]);
    expect(names(selectedItems(state, rows))).toEqual(["A", "C"]);
  });

  it("uses stable ids after reordering, ignores a stale target and starts from current keyboard focus", () => {
    const order = [...rows].reverse().map((r) => ({ ...r }));
    const state = replaceSelection([rows[0]!]);
    const current = toggleItem(state, order, "c", { range: true, origin: "e" });
    expect(names(selectedItems(current, order))).toEqual(["E", "D", "C", "A"]);
    expect(toggleItem(current, order, "removed", { range: true })).toBe(current);
    const focus = moveAnchor(current, "b");
    const renewed = toggleItem(focus, order, "a", { range: true });
    expect(names(selectedItems(renewed, order))).toEqual(["E", "D", "C", "B", "A"]);
  });

  it("keeps a single-item picker single even during a range gesture", () => {
    const current = toggleItem(replaceSelection([rows[0]!]), rows, "e", { single: true, range: true, origin: "a" });
    expect([...current.ids]).toEqual(["e"]);
    expect(toggleItem(current, rows, "e", { single: true }).ids.size).toBe(0);
  });

  it("distinguishes the loaded page from all results and expires a reviewed snapshot on refresh", () => {
    const page = rows.slice(0, 2);
    const local = replaceSelection(page);
    expect(isComplete(local, page, true, rows.length)).toBe(false);
    expect(isComplete(local, page, false, page.length)).toBe(true);
    expect(isComplete(local, [], false, 0)).toBe(false);
    const all = replaceSelection(rows, 7);
    expect(isComplete(all, page, true, rows.length)).toBe(true);
    expect(currentSelection(all, 7)).toBe(all);
    expect(currentSelection(all, 8).ids.size).toBe(0);
    expect(currentSelection(local, 8)).toBe(local);
    const freshPage = [
      { id: "b", name: "New B" },
      { id: "a", name: "A" },
      { id: "x", name: "Arrived later" },
    ];
    expect(names(selectedItems(all, freshPage))).toEqual(["New B", "A", "C", "D", "E", "F"]);
    expect(isComplete(all, freshPage, true, rows.length)).toBe(false);
  });

  it("keeps off-page choices only for an additive box and releases the snapshot on replacement", () => {
    const all = replaceSelection(rows, 1);
    const page = rows.slice(0, 2);
    const keep = boxSelection(all, new Set(["b", "d", "f"]), true, "b");
    expect(names(selectedItems(keep, page))).toEqual(["B", "D", "F"]);
    const next = boxSelection(keep, new Set(["a"]), false, "a");
    expect(names(selectedItems(next, page))).toEqual(["A"]);
    expect(next.snapshot).toBeUndefined();
    expect(boxSelection(next, new Set(), false).anchor).toBeUndefined();
  });
});

describe("Files keyboard navigation", () => {
  const grid = [
    { left: 10, top: 0 },
    { left: 110, top: 0.25 },
    { left: 210, top: 0 },
    { left: 10, top: 80 },
    { left: 110, top: 80 },
    { left: 10, top: 200 },
  ];
  const move = (from: number, delta: 1 | -1) => adjacentRow(grid.length, from, delta, (i) => grid[i]!);
  it("uses the closest column of the adjacent row, including short final rows", () => {
    expect(move(2, 1)).toBe(4);
    expect(move(4, 1)).toBe(5);
    expect(move(4, -1)).toBe(1);
    expect(move(5, -1)).toBe(3);
  });
  it("does not move sideways when there is no previous or next row", () => {
    expect(move(1, -1)).toBe(-1);
    expect(adjacentRow(5, 3, 1, (i) => grid[i]!)).toBe(-1);
  });
  it("wraps type-ahead and cycles repeated letters when no longer prefix matches", () => {
    const names = ["Design", "Draft", "News", "Images"];
    const find = (from: number, q: string) => nextMatch(names.length, from, q, (i) => names[i]!);
    expect(find(2, "d")).toBe(0);
    expect(find(0, "dr")).toBe(1);
    expect(find(0, "dd")).toBe(1);
    expect(find(2, "dz")).toBe(-1);
    expect(nextMatch(0, 0, "a", () => "")).toBe(-1);
  });
});
