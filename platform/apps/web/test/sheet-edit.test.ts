import { describe, it, expect } from "vitest";
import {
  validateInput,
  editRange,
  emptyHistory,
  record,
  travel,
  type Change,
  type RangeEdit,
  type BulkMode,
} from "../src/pages/files/sheet-edit";
import { rectangle } from "../src/pages/files/sheet-view";
import { readDelimited, delimitedText } from "../src/pages/files/table";

const data = [
  ["Place", "Hours", "Notes"],
  ["Lake", "18"],
  ["Hill", "16", "good"],
  ["Dune", "4", "good day"],
];
const full = rectangle([1, 1], [3, 2]);
const action = (mode: BulkMode, value = "", needle = "", whole = false): RangeEdit => ({ mode, value, needle, whole });
function result(edit: RangeEdit, range = full, rows = data) {
  const out = editRange(rows, Math.max(...rows.map((r) => r.length)), range, edit);
  if ("error" in out) throw new Error(out.error);
  return out;
}
describe("working with ranges in delimited sheets", () => {
  it("copies the leading values without changing other rows or evaluating text", () => {
    const old = structuredClone(data);
    const down = result(action("down"));
    expect(down.count).toBe(4);
    expect(down.rows[0]).toBe(data[0]);
    expect(down.rows[1]).toBe(data[1]);
    expect(down.rows[2]).toEqual(["Hill", "18", ""]);
    expect(result(action("right")).rows[1]).toEqual(["Lake", "18", "18"]);
    expect(result(action("value", "=1+1")).rows[3]).toEqual(["Dune", "=1+1", "=1+1"]);
    expect(result(action("clear")).count).toBe(5);
    expect(data).toEqual(old);
  });
  it("replaces literal text, respects case, and reports the number of cells changed", () => {
    const r = result(action("replace", "$&$1$'", "good"));
    expect(r.count).toBe(2);
    expect(r.rows[3]![2]).toBe("$&$1$' day");
    expect(result(action("replace", "", "good", true)).count).toBe(1);
    expect(result(action("replace", "x", "Good")).count).toBe(0);
    expect(result(action("replace", "B", "ab"), rectangle([0, 0], [0, 0]), [["ab".repeat(9000) + "a"]]).rows).toEqual([
      ["B".repeat(9000) + "a"],
    ]);
  });
  it("inserts whole rows or columns, keeps empty fields and preserves quoted data", () => {
    const rows = readDelimited('id,note,year\r\n1,"Field, west",2026\r\n2,"First\r\nSecond",2027').rows;
    const r = rectangle([1, 1], [1, 1]);
    const next = result(action("insertColumns"), r, rows);
    expect(next.rows[1]).toEqual(["1", "", "Field, west", "2026"]);
    expect(result(action("removeColumns"), r, next.rows).rows).toEqual(rows);
    const added = result(action("insertRows"), r, rows);
    expect(added.rows[1]).toEqual(["", "", ""]);
    expect(readDelimited(delimitedText(added.rows, { delimiter: ",", newline: "\r\n" })).rows).toEqual(added.rows);
    expect(result(action("removeRows"), r, added.rows).rows).toEqual(rows);
  });
  it("keeps one cell and returns the nearest target after edge removal", () => {
    expect(result(action("removeRows")).target).toEqual([0, 1]);
    expect(result(action("removeColumns")).target).toEqual([1, 0]);
    for (const mode of ["removeRows", "removeColumns"] as const)
      expect(() => result(action(mode), rectangle([0, 0], [3, 2]))).toThrow("Keep at least");
    for (const mode of ["down", "right"] as const) expect(() => result(action(mode), rectangle([1, 1], [1, 1]))).toThrow("at least two");
  });
  it("checks the whole grid after repeated pastes, including unchanged rows", () => {
    const prior = [["a".repeat(6 * 1024 ** 2)]];
    expect(validateInput(prior)).toBeUndefined();
    expect(validateInput([...prior, ["b".repeat(3 * 1024 ** 2)]])).toContain("8 MiB");
    expect(validateInput([...prior, ["b"]])).toBeUndefined();
  });
  it("bounds expansion before allocating the requested result", () => {
    const huge = "x".repeat(100000);
    const range = rectangle([0, 0], [0, 0]);
    expect(() => result(action("replace", huge, "x"), range, [[huge]])).toThrow("8 MiB");
    expect(() => result(action("insertColumns"), range, [Array(256).fill("")])).toThrow("size limit");
    expect(() =>
      result(
        action("insertRows"),
        range,
        Array.from({ length: 10000 }, () => [""]),
      ),
    ).toThrow("size limit");
    expect(() =>
      result(
        action("value", huge),
        rectangle([0, 0], [90, 0]),
        Array.from({ length: 91 }, () => [""]),
      ),
    ).toThrow("8 MiB");
    expect(() => result(action("replace", ""))).toThrow("text to find");
    expect(() => result(action("clear"), rectangle([-1, 0], [2, 1]))).toThrow("inside");
  });
});
function change(before: string[][], after: string[][], time: number, label = "edit"): Change {
  return { before, after, time, label, from: [0, 0], to: [0, 0] };
}
describe("delimited sheet history", () => {
  it("coalesces consecutive typing in one cell, then separates a paste, sort and navigation", () => {
    const a = [["a"]],
      b = [["ab"]],
      c = [["abc"]],
      d = [["abc"], ["1"]],
      e = [["1"], ["abc"]];
    let h = record(emptyHistory(), change(a, b, 0));
    h = record(h, change(b, c, 500));
    expect(h.past).toHaveLength(1);
    h = record(h, change(c, d, 512, "paste"));
    h = record(h, change(d, e, 520, "sort"));
    expect(h.past).toHaveLength(3);
    let current = e;
    for (const [dir, expected] of [
      ["undo", [d, c, a]],
      ["redo", [c, d, e]],
    ] as const)
      for (const rows of expected) {
        const step = travel(h, current, dir)!;
        h = step.history;
        current = step.rows;
        expect(current).toBe(rows);
      }
  });
  it("rejects stale snapshots and clears redo on divergent edits", () => {
    const a = [["a"]],
      b = [["b"]],
      c = [["c"]],
      d = [["d"]];
    let h = record(emptyHistory(), change(a, b, 0));
    h = record(h, { ...change(b, c, 1), from: [0, 1] });
    expect(h.past).toHaveLength(2);
    expect(travel(h, d, "undo")).toBeUndefined();
    const prev = travel(h, c, "undo")!;
    const future = record(prev.history, change(b, d, 2));
    expect(travel(future, d, "redo")).toBeUndefined();
    expect(travel(future, d, "undo")?.rows).toBe(b);
    expect(record(h, change(d, a, 3)).past).toHaveLength(1);
  });
  it("keeps at most thirty operations and trims large history", () => {
    let h = emptyHistory(),
      a = [[""]];
    for (let i = 0; i < 34; i++) {
      const b = [[String(i)]];
      h = record(h, change(a, b, i * 1000));
      a = b;
    }
    expect(h.past).toHaveLength(30);
    for (let i = 0; i < 4; i++) {
      const b = [["z".repeat(6400000)]];
      h = record(h, change(a, b, 50000 + i, "paste"));
      a = b;
    }
    expect(h.past.length).toBeLessThan(3);
  });
});
