import { describe, expect, it } from "vitest";
import { pastedFiles } from "../src/pages/files/paste-files";

const png = new File(["pixels"], "image.png", { type: "image/png" });
const source = new File(["let n = 3;"], "例.ts", { type: "text/plain" });
const tray = (files: File[], items: unknown[]) =>
  ({
    files,
    items,
    getData() {
      throw new Error("The other clipboard flavors should never be read");
    },
  }) as unknown as DataTransfer;

describe("Files device paste", () => {
  it("takes the actual files and leaves text, links and markup alone", () => {
    const text = { kind: "string", type: "text/plain" };
    const html = { kind: "string", type: "text/html" };
    expect(pastedFiles(tray([], [text, html]))).toEqual([]);
    const entries = pastedFiles(tray([png, source], [{ kind: "file" }, html, text, { kind: "file" }]));
    expect(entries).toHaveLength(2);
    expect(entries[0]?.file).toBe(png);
    expect(entries[1]?.file).toBe(source);
    expect(entries[1]?.path).toEqual([]);
    expect(pastedFiles(tray([png], []))[0]?.file).toBe(png);
  });
  it("rejects incomplete transfers and mixed directories as one unit", () => {
    const file = { kind: "file" };
    const directory = { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) };
    expect(() => pastedFiles(tray([png], [file, file]))).toThrow("Upload folder");
    expect(() => pastedFiles(tray([png, source], [file, directory]))).toThrow("Upload folder");
    const nested = new File(["text"], "nested.md");
    Object.defineProperty(nested, "webkitRelativePath", { value: "Folder/nested.md" });
    expect(() => pastedFiles(tray([nested], []))).toThrow("Upload folder");
    expect(() => pastedFiles(tray([], [file]))).toThrow("Upload folder");
  });
  it("checks the count before processing any candidate folder", () => {
    const files = Array(2000).fill(source);
    expect(pastedFiles(tray(files, []))).toHaveLength(2000);
    expect(() => pastedFiles(tray([...files, png], []))).toThrow("2,000");
    expect(() =>
      pastedFiles(
        tray(
          [],
          Array(2001).fill({
            kind: "file",
            webkitGetAsEntry: () => {
              throw new Error("too soon");
            },
          }),
        ),
      ),
    ).toThrow("2,000");
  });
});
