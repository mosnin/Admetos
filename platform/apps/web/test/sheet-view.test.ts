import { describe, it, expect } from "vitest";
import {
  cellName,
  decimal,
  rangeFacts,
  readRange,
  rectangle,
  selectedText,
  validRule,
  viewRows,
  type Rule,
} from "../src/pages/files/sheet-view";
import { readDelimited } from "../src/pages/files/table";

const rows = [["Place", "Value"], ["Kite", "20"], ["Café", "10"], ["CAFE\u0301", "-7.5"], ["Field", ""], ["Cabin", "10"], ["Upper"]];
function choose(...rules: Rule[]) {
  return viewRows(rows, { rules, header: true, order: { column: 1, ascending: true } });
}
describe("private sheet views", () => {
  it("combines canonical text and numeric conditions using original positions", () => {
    const before = structuredClone(rows);
    const order = choose({ column: 0, op: "contains", value: " café " }, { column: 1, op: "atLeast", value: "0" });
    expect(order).toEqual([0, 2]);
    expect(choose({ column: 0, op: "starts", value: "ca" })).toEqual([0, 3, 2, 5]);
    expect(choose({ column: 0, op: "is", value: "CAfÉ" })).toEqual([0, 3, 2]);
    expect(choose({ column: 1, op: "empty", value: "" })).toEqual([0, 4, 6]);
    expect(choose({ column: 1, op: "filled", value: "" })).toEqual([0, 3, 2, 5, 1]);
    expect(choose({ column: 0, op: "not", value: "ca" })).toEqual([0, 1, 4, 6]);
    expect(choose({ column: 1, op: "above", value: "10" })).toEqual([0, 1]);
    expect(choose({ column: 1, op: "below", value: "10" })).toEqual([0, 3]);
    expect(choose({ column: 1, op: "atMost", value: "10" })).toEqual([0, 3, 2, 5]);
    expect(rows).toEqual(before);
  });
  it("keeps empty cells last in both directions and ties in source order", () => {
    expect(viewRows(rows, { rules: [], header: true, order: { column: 1, ascending: false } })).toEqual([0, 1, 2, 5, 3, 4, 6]);
    expect(viewRows([], { rules: [], header: true })).toEqual([]);
    expect(viewRows(rows, { rules: [{ column: 1, op: "is", value: "20" }], header: false })).toEqual([1]);
  });
  it("does not coerce formatted, invalid or non-finite numbers", () => {
    for (const n of ["NaN", "0x20", "1e999", "=25", "$4", "1,250", "5%", " ", "2_2"]) {
      expect(decimal(n)).toBeUndefined();
      expect(validRule({ column: 1, op: "above", value: n })).toBe(false);
    }
    expect(decimal("-.5")).toBe(-0.5);
    expect(decimal("+3.7e2")).toBe(370);
    expect(rangeFacts([["1e308", "1e308"]], rectangle([0, 0], [0, 1])).sum).toBeUndefined();
  });
  it("keeps original addresses in a sorted subset and rejects hidden endpoints", () => {
    const order = [0, 3, 2, 5];
    expect(cellName([1, 1], order)).toBe("B4");
    expect(readRange("B4:B6", order, 2, rows.length)).toEqual([
      [1, 1],
      [3, 1],
    ]);
    expect(readRange("A6:B4", order, 2, rows.length)).toEqual([
      [3, 0],
      [1, 1],
    ]);
    for (const input of ["A2", "B4:A7", "A3:", "A1:B4:B6", "C4", "A0"]) expect(readRange(input, order, 2, rows.length)).toBeUndefined();
  });
  it("calculates on visible values only with compensated summation and empty fields", () => {
    const data = [rows[3]!, rows[2]!, rows[6]!];
    expect(rangeFacts(data, rectangle([2, 1], [0, 0]))).toEqual({
      total: 6,
      count: 5,
      numbers: 2,
      sum: 2.5,
      mean: 1.25,
      min: -7.5,
      max: 10,
    });
    expect(rangeFacts([["1e16", "1", "-1e16"]], rectangle([0, 0], [0, 2])).sum).toBe(1);
  });
  it("copies only the selected rectangle and quotes separators and formula-like input", () => {
    const data = [
      ["hidden", "=2+3", "@entry", "-1", "hidden"],
      ["hidden", "x\ty", "q\nq", " +cmd"],
    ];
    const copy = selectedText(data, rectangle([0, 1], [1, 3]))!;
    expect(readDelimited(copy, true).rows).toEqual([
      ["'=2+3", "'@entry", "-1"],
      ["x\ty", "q\nq", "' +cmd"],
    ]);
    expect(selectedText([["x"]], rectangle([0, 0], [5000, 255]))).toBeUndefined();
    expect(selectedText([["界".repeat(1500000)]], rectangle([0, 0], [0, 0]))).toBeUndefined();
  });
});
