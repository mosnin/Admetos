import { it, expect } from "vitest";
import { compare, compareText, editableText, patchFor, proposed, sourceText, nearby } from "../src/pages/files/comparison";
it("compares concrete old and new lines, including trailing newline differences", () => {
  const change = compareText("A\nB\nC\nD\nE\nF\n", "A\nB\nC\nD\n2\nF\n");
  expect(change).toMatchObject({ added: 1, removed: 1 });
  expect(change.rows[4]).toMatchObject({ kind: "removed", a: 5, value: "E" });
  expect(change.rows[5]).toMatchObject({ kind: "added", b: 5, value: "2" });
  expect(nearby(change.rows, 1)).toHaveLength(4);
  expect(compareText("end", "end\n")).toMatchObject({ added: 1, removed: 1 });
  expect(compareText("end\r\n", "end\n")).toMatchObject({ added: 1, removed: 1 });
  expect(() => compareText("\n".repeat(55000), "")).toThrow();
});
it("compares addressable sheet values, formula text, added tabs and sparse rows", () => {
  const a = { sheets: [{ name: "Q1", rows: [["Products", "=A2"], [], ["Cakes", "8"]] }] };
  const b = {
    sheets: [
      { name: "Q1", rows: [["Products", "=A3"], [], ["Cakes", "12"]] },
      { name: "Q2", rows: [] },
    ],
  };
  expect(compare(a, b)).toEqual({
    kind: "cells",
    count: 3,
    rows: [
      { sheet: "Q1", address: "B1", before: "=A2", after: "=A3" },
      { sheet: "Q1", address: "B3", before: "8", after: "12" },
      { sheet: "Q2", address: "Worksheet", before: "", after: "Q2" },
    ],
  });
  expect(() => compare(a, { sheets: [{ ...a.sheets[0]!, truncated: true }] })).toThrow();
});
it("maps browser textarea edits to raw UTF-8 including mixed line endings, BOM and surrogate pairs", () => {
  for (const [input, edited, wanted] of [
    ["\uFEFFHello\r\n😀first\nEnd", "Hello\n😄first\nEnd", "\uFEFFHello\r\n😄first\nEnd"],
    ["First\nSecond\r\nLast", "Start\nFirst\nSecond\nLast", "Start\nFirst\nSecond\r\nLast"],
    ["first\r\nlast", "first\nmore\nlast", "first\r\nmore\r\nlast"],
    ["😀😃", "😃", "😃"],
    ["ab", "abc", "abc"],
    ["", "😀", "😀"],
    ["ab", "", ""],
  ] as const) {
    const source = sourceText(new TextEncoder().encode(input).buffer);
    const patch = patchFor(source, edited)!;
    expect(proposed(source, patch)).toBe(wanted);
    expect(patchFor(source, editableText(source))).toBeNull();
  }
});
