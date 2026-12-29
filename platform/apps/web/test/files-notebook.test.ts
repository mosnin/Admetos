import { describe, it, expect } from "vitest";
import { readNotebook } from "../src/pages/files/notebook-data";
import { family, fileSupport } from "../src/pages/files/support";
import { format, offlineDownloadOnly } from "../src/pages/files/formats";

const book = (cells: unknown[]) =>
  JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: { language_info: { name: "Python" } }, cells });
const code = (...outputs: unknown[]) => ({ cell_type: "code", source: ["1 + 1\n", "print(2)"], execution_count: 3, outputs });
const display = (data: Record<string, unknown>) => ({ output_type: "display_data", data });
const png = (width = 240, height = 132) => {
  const bytes = Buffer.alloc(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes.toString("base64");
};
describe("Reading saved notebooks", () => {
  it("provides a cell view without losing source editing and offline support", () => {
    const item = { name: "Plot.IPYNB", kind: "other" as const, mediaType: "application/json" };
    expect(format(item).reader).toBe("code");
    expect(family(item)).toBe("notebook");
    expect(fileSupport().notebook.preview).toContain("500 cells");
    expect(offlineDownloadOnly({ ...item, sizeBytes: 800 })).toBe(false);
  });
  it("reads multi-line cells, saved input numbers, streams and errors without ANSI codes", () => {
    const source = book([
      { cell_type: "markdown", source: ["# Tide", "\n"] },
      code(
        { output_type: "stream", name: "stdout", text: ["two", "\n"] },
        { output_type: "stream", name: "stderr", text: "notice" },
        { output_type: "error", traceback: ["\x1b[31mIndexError\x1b[0m", "line three"] },
        { output_type: "error", ename: "TypeError", evalue: "no number" },
      ),
      { cell_type: "raw", source: "Simple note" },
    ]);
    const doc = readNotebook("\uFEFF" + source);
    expect(doc.language).toBe("Python");
    expect(doc.cells[0]).toMatchObject({ type: "markdown", source: "# Tide\n", index: 1 });
    expect(doc.cells[1]).toEqual({
      index: 2,
      type: "code",
      source: "1 + 1\nprint(2)",
      count: 3,
      outputs: [
        { kind: "text", text: "two\n" },
        { kind: "error", text: "notice" },
        { kind: "error", text: "IndexError\nline three" },
        { kind: "error", text: "TypeError · no number" },
      ],
    });
    expect(doc.cells[2]).toMatchObject({ type: "raw", source: "Simple note" });
  });
  it("ignores widget metadata, HTML, external script and active image output and preserves an explicit text alternative", () => {
    const html = '<script src="https://unused.example"></script>';
    const result = readNotebook(
      book([
        code(
          display({ "text/html": html }),
          display({ "application/javascript": html, "text/plain": ["Table"] }),
          display({ "image/svg+xml": html }),
          display({ "application/vnd.jupyter.widget-view+json": { model_id: "private-id" } }),
          display({ "image/png": Buffer.from(html).toString("base64") }),
        ),
      ]),
    );
    expect(result.omitted).toBe(4);
    expect(result.cells[0]!.outputs[1]).toEqual({ kind: "text", text: "Table" });
    expect(JSON.stringify(result)).not.toMatch(/script|unused|private-id|base64/);
  });
  it("only passes bounded PNG or JPEG results through and limits saved plots", () => {
    const images = Array.from({ length: 9 }, () => display({ "image/png": png(), "text/plain": "A plot" }));
    const result = readNotebook(
      book([code(display({ "image/png": png(4096, 4096) }), display({ "image/png": "not encoded" }), ...images)]),
    );
    expect(result.omitted).toBe(2);
    const outputs = result.cells[0]!.outputs;
    expect(outputs.filter((r) => r.kind === "image")).toHaveLength(8);
    expect(outputs[2]).toEqual({ kind: "image", label: "A plot", src: "data:image/png;base64," + png() });
    expect(outputs.at(-1)).toEqual({ kind: "text", text: "A plot" });
  });
  it("keeps source when syntax highlighting fails or language metadata is untrusted", () => {
    const failed = readNotebook(book([code()]), () => {
      throw new Error();
    });
    expect(failed.cells[0]!.source).toBe("1 + 1\nprint(2)");
    const data = readNotebook(book([code()]).replace("Python", "../missing"), () => {
      throw new Error();
    });
    expect(data.language).toBe("");
  });
  it.each([
    "[]",
    "{}",
    "not a notebook",
    '{"nbformat":3,"cells":[]}',
    book([null]),
    book([{ ...code(), source: [{}] }]),
    book([{ ...code(), outputs: {} }]),
    book([{ ...code(), source: "s".repeat(256 * 1024 + 1) }]),
    book(new Array(501).fill(code())),
    book([code(...new Array(101).fill({}))]),
    book(new Array(11).fill(code(...new Array(100).fill({})))),
  ])("rejects malformed and over-limit content", (source) => {
    expect(() => readNotebook(source)).toThrow();
  });
});
