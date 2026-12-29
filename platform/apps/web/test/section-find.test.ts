import { describe, expect, it, vi } from "vitest";
import {
  firstByte,
  literal,
  InvalidSection,
  matchRange,
  passSize,
  perBatch,
  scanText,
  type FoundText,
  type TextScan,
} from "../src/pages/files/section-find";
import { sourceOffsets, sectionRange, pageSize, readSection } from "../src/pages/files/text-section";
import { normalizedSource } from "../src/pages/files/source-selection";

const bytes = (s: string) => new TextEncoder().encode(s);
const KiB = 1024;
const MiB = 1024 * KiB;
const defaults = { from: firstByte, room: 5000, input: "London", matchCase: false, complete: false, signal: new AbortController().signal };
const readFile =
  (data: Uint8Array) =>
  async ({ offset, length }: { offset: number; length: number }) =>
    data.slice(offset, offset + length).buffer;

describe("find inside a version", () => {
  it("treats query characters literally and limits the search to one short line", () => {
    for (const term of ["|^()-[]{}\\.*+?$/", "\\\\u{0061}", "[a-b]+", "(?)", "&$1", ".*", "🌏", "a".repeat(256)]) {
      expect(literal(term, true).exec("abc " + term + " end")?.[0]).toBe(term);
    }
    for (const term of ["", "a\nb", "test\r", "x".repeat(257), "\0"]) expect(() => literal(term, false)).toThrow();
    expect(literal("Indigo", true).test("indigo")).toBe(false);
    expect(literal("Indigo", false).test("indigo")).toBe(true);
  });
  it("keeps matching, display and editable UTF-16 coordinates aligned across UTF-8, BOM and mixed CRLF", () => {
    const text = "\ufeffA森 \n A\r\nB 🌏\r∆\n\n  Ék 🌁 + éK 🌁 other\r";
    const encoded = bytes(text);
    const { matches, cursor } = matchRange(encoded.buffer, encoded.length, firstByte, literal("ék 🌁", false), 10);
    expect(cursor).toEqual({ offset: encoded.length, line: 7 });
    expect(matches.map((m) => m.line)).toEqual([6, 6]);
    expect(matches.map((m) => m.length)).toEqual([8, 10]);
    const saved = normalizedSource(text);
    expect(
      matches.map((m) => {
        const { start, end } = sourceOffsets(encoded, m)!;
        return saved.slice(start, end);
      }),
    ).toEqual(["Ék 🌁", "éK 🌁"]);
    expect(sourceOffsets(encoded, { offset: 1, length: 2 })).toBeUndefined();
    expect(sourceOffsets(encoded, { offset: 0, length: 4 })).toEqual({ start: 0, end: 1 });
    const cr = encoded.indexOf(13);
    for (const [offset, length] of [
      [cr, 1],
      [cr + 1, 1],
      [-1, 1],
      [0, 0],
      [0, encoded.length + 1],
    ] as const)
      expect(sourceOffsets(encoded, { offset, length })).toBeUndefined();
  });
  it("finds each literal once even where the segment, character, line or highlight spans a boundary", async () => {
    const cut = 256 * KiB - 1040;
    for (const padding of ["\r\n", "😸\n", "é\r\n", "雨", "\r", ""]) {
      for (const delta of [-6, -2, -1, 0, 1]) {
        const input = "四🌁sky";
        const prefix = "\uFEFFHello\n";
        const before = prefix + " ".repeat(cut + delta - bytes(prefix).length) + padding;
        const line = normalizedSource(before).split("\n").length;
        const file = bytes(before + input + " \r\n" + input + "\r" + " ".repeat(KiB * 2));
        const matches: FoundText[] = [];
        await scanText({ ...defaults, input, total: file.length, read: readFile(file), onStep: (step) => matches.push(...step.matches) });
        const at = bytes(before).length,
          length = bytes(input).length;
        expect(matches).toEqual([
          { line, offset: at, length },
          { line: line + 1, offset: at + length + 3, length },
        ]);
        const page = Math.floor(at / pageSize);
        const range = sectionRange(file.length, page, matches[0]);
        expect(readSection(await readFile(file)(range), range, page, matches[0]).hit).toBe(input);
      }
    }
  });
  it("continues at the next non-overlapping hit and bounds arbitrarily dense matches", async () => {
    const data = bytes("\n" + "😊".repeat(207) + "\r\n😊😊");
    let cursor = firstByte;
    const matches: FoundText[] = [];
    for (let i = 0; i < 2; i++) {
      await scanText({
        ...defaults,
        total: data.length,
        read: readFile(data),
        from: cursor,
        input: "😊😊",
        onStep: (step) => {
          cursor = step.cursor;
          matches.push(...step.matches);
        },
      });
      if (!i) expect(matches.length).toBe(perBatch);
    }
    expect(cursor).toEqual({ line: 3, offset: data.length });
    expect(matches.at(-1)).toEqual({ line: 3, offset: data.length - 8, length: 8 });
    expect(new Set(matches.map((m) => m.offset)).size).toBe(104);
  });
  it("includes the lookahead in the per-pass bandwidth limit and only goes further on request", async () => {
    const total = passSize + MiB;
    let from = firstByte;
    const matches: FoundText[] = [];
    const read = vi.fn(async ({ offset, length }: { offset: number; length: number }) => {
      const data = new Uint8Array(length).fill(32);
      if (offset <= passSize && offset + length > passSize + 6) data.set(bytes("London"), passSize - offset);
      return data.buffer;
    });
    const onStep = (step: TextScan) => {
      from = step.cursor;
      matches.push(...step.matches);
    };
    await scanText({ ...defaults, total, read, onStep });
    expect(matches).toHaveLength(0);
    expect(read.mock.calls.reduce((n, [{ length }]) => n + length, 0)).toBe(passSize);
    expect(Math.max(...read.mock.calls.map(([{ length }]) => length))).toBe(4 * MiB);
    expect(from.offset).toBeLessThan(passSize);
    await scanText({ ...defaults, from, total, read, onStep });
    expect(matches).toEqual([{ line: 1, offset: passSize, length: 6 }]);
    expect(from.offset).toBe(total);
    await scanText({ ...defaults, total, read, onStep, complete: true });
    expect(matches.length).toBe(2);
  });
  it("ignores a late reply after pause, incomplete ranges and malformed UTF-8", async () => {
    const controller = new AbortController();
    const onStep = vi.fn();
    const data = bytes("London");
    const args = { ...defaults, total: data.length, onStep };
    await expect(
      scanText({
        ...args,
        signal: controller.signal,
        read: async () => {
          controller.abort();
          return data.buffer;
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(scanText({ ...args, read: async () => data.slice(1).buffer })).rejects.toThrow("Incomplete range");
    data[4] = 0xff;
    await expect(scanText({ ...args, read: async () => data.buffer })).rejects.toBeInstanceOf(InvalidSection);
    expect(onStep).not.toHaveBeenCalled();
  });
});
