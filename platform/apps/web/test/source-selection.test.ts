import { describe, expect, it } from "vitest";
import { ChangeSet } from "@codemirror/state";
import { normalizedSource, retainedRange, validSource } from "../src/pages/files/source-selection";

describe("stable positions on a saved text revision", () => {
  it("normalizes a single UTF-8 signature and CRLF without splitting an astral character", () => {
    const text = normalizedSource("\uFEFFHello\r\n🔎\r\nWorld");
    expect(text).toBe("Hello\n🔎\nWorld");
    expect(validSource(text, { from: 6, to: 7 })).toBe(false);
    expect(validSource(text, { from: 7, to: 9 })).toBe(false);
    expect(validSource(text, { from: 6, to: 8 })).toBe(true);
    expect(validSource(text, { from: 0, to: 50 })).toBe(false);
    expect(validSource("x".repeat(65537), { from: 0, to: 65537 })).toBe(false);
    expect(normalizedSource("\uFEFF\uFEFF")).toBe("\uFEFF");
  });
  it("maps before and after insertions in both directions while rejecting newly inserted words", () => {
    // 'ahello!' -> 'a***hello??!'
    const change = ChangeSet.of(
      [
        { from: 1, insert: "***" },
        { from: 6, insert: "??" },
      ],
      7,
    ).desc;
    const saved = { from: 1, to: 6 },
      current = { from: 4, to: 9 };
    expect(retainedRange(change, saved)).toEqual(current);
    expect(retainedRange(change.invertedDesc, current)).toEqual(saved);
    expect(retainedRange(change.invertedDesc, { from: 1, to: 4 })).toBeUndefined();
    expect(retainedRange(change.invertedDesc, { from: 4, to: 10 })).toBeUndefined();
    expect(retainedRange(undefined, saved)).toBeUndefined();
  });
  it("refuses substitutions, overlapping deletes and joins across a removed character", () => {
    const source = { from: 1, to: 6 };
    for (const insert of ["", "x", "lo"]) {
      const delta = ChangeSet.of({ from: 4, to: 5, insert }, 8).desc;
      expect(retainedRange(delta, source)).toBeUndefined();
      expect(retainedRange(delta.invertedDesc, source)).toBeUndefined();
      expect(retainedRange(delta, { from: 4, to: 5 })).toBeUndefined();
    }
    const both = ChangeSet.of({ from: 0, insert: "OK " }, 8).desc.composeDesc(ChangeSet.of({ from: 10, to: 11 }, 11).desc);
    expect(retainedRange(both, source)).toEqual({ from: 4, to: 9 });
  });
});
