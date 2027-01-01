import type { Token } from "marked";
import { raster } from "./raster-header";

// Notebook cells are a saved record. There is no kernel, output renderer,
// external resource resolver or widget environment in this reader.
type Value = Record<string, unknown>;
type Piece = { text: string; token: string };
export type Result = { kind: "text" | "error"; text: string } | { kind: "image"; src: string; label: string } | { kind: "omitted" };
export type NotebookCell = {
  index: number;
  type: "markdown" | "code" | "raw";
  source: string;
  outputs: Result[];
  count?: number;
  tokens?: Token[];
  code?: Piece[];
};
export type Notebook = { language: string; cells: NotebookCell[]; omitted: number };
type Formatter = (input: { text: string; ext: string; markdown: boolean }) => Piece[] | Token[];
const KiB = 1024;
const languages = new Set("python python3 javascript typescript java bash sh sql c cpp rust go ruby json yaml xml html".split(" "));
const record = (value: unknown): value is Value => !!value && !Array.isArray(value) && typeof value === "object";
function multi(value: unknown, sep = "") {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length <= 65536 && value.every((part) => typeof part === "string")) return value.join(sep);
}
const ansiColor = new RegExp(String.fromCharCode(27) + String.raw`\[[\d;:]{0,64}m`, "g");
function plain(value: string) {
  return value.replace(ansiColor, "").replace(/[^\t\n\r -~\u0080-\uffff]/g, "");
}
function savedOutput(out: unknown, permitImage: () => boolean): Result {
  const skipped = { kind: "omitted" as const };
  if (!record(out)) return skipped;
  let text: string | undefined;
  let error = false;
  switch (out.output_type) {
    case "stream":
      text = multi(out.text);
      error = out.name === "stderr";
      break;
    case "error":
      error = true;
      text = multi(out.traceback, "\n") || [out.ename, out.evalue].filter((v) => typeof v === "string").join(" · ");
      break;
    case "display_data":
    case "execute_result": {
      if (!record(out.data)) return skipped;
      const data = out.data;
      text = multi(data["text/plain"]);
      for (const type of ["image/png", "image/jpeg"] as const) {
        const raw = multi(data[type]);
        if (!raw || raw.length > 2 * 1024 * KiB) continue;
        const value = raw.replace(/[\s]/gu, "");
        if (!value || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) continue;
        const png = type === "image/png";
        try {
          const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
          if (raster(bytes, png, 4_000_000) && permitImage())
            return {
              kind: "image",
              src: "data:" + type + ";base64," + value,
              label:
                plain(text ?? "")
                  .slice(0, 200)
                  .trim() || "Saved plot",
            };
        } catch {
          /* Try a supplied plain text alternative. */
        }
      }
      break;
    }
  }
  if (text === undefined || text.length > 256 * KiB) return skipped;
  return { kind: error ? "error" : "text", text: plain(text) };
}
export function readNotebook(text: string, format?: Formatter): Notebook {
  if (text.length > 4 * 1024 * KiB) throw new Error("Large source");
  const book: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!record(book) || book.nbformat !== 4 || !Array.isArray(book.cells) || book.cells.length > 500)
    throw new Error("Unsupported notebook");
  const metadata = record(book.metadata) ? book.metadata : {};
  const info = record(metadata.language_info) ? metadata.language_info : {};
  const kernel = record(metadata.kernelspec) ? metadata.kernelspec : {};
  const primary = info.name ?? kernel.language;
  const language = typeof primary === "string" && /^[\p{L}\d_ .+#-]{1,48}$/u.test(primary) ? primary.trim() : "";
  const syntax = language.toLowerCase();
  const ext = languages.has(syntax) ? (syntax === "python3" ? "python" : syntax) : "";
  let outputs = 0,
    images = 0,
    omitted = 0,
    formatting = 180000,
    tokens = 30000;
  const cells = book.cells.map((cell, index): NotebookCell => {
    if (!record(cell)) throw new Error("Invalid cell");
    const type = cell.cell_type;
    const source = multi(cell.source);
    if ((type !== "markdown" && type !== "code" && type !== "raw") || source === undefined || source.length > 256 * KiB)
      throw new Error("Unsupported cell");
    const row: NotebookCell = { index: index + 1, type, source, outputs: [] };
    if (type === "code") {
      const n = cell.execution_count;
      if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) row.count = n;
      if (cell.outputs !== undefined && !Array.isArray(cell.outputs)) throw new Error("Invalid output list");
      const results = cell.outputs ?? [];
      if (results.length > 100 || (outputs += results.length) > 1000) throw new Error("Too many outputs");
      row.outputs = results.map((value: unknown) => {
        const result = savedOutput(value, () => ++images <= 8);
        if (result.kind === "omitted") omitted++;
        return result;
      });
    }
    const markdown = type === "markdown";
    if (
      format &&
      (markdown || (type === "code" && ext)) &&
      source.length &&
      source.length < 64000 &&
      source.length <= formatting &&
      tokens > 0
    ) {
      formatting -= source.length;
      try {
        const parts = format({ text: source, ext, markdown });
        if (parts.length && (tokens -= parts.length) >= 0) {
          if (markdown) row.tokens = parts as Token[];
          else row.code = parts as Piece[];
        }
      } catch {
        /* Plain text stays readable if highlighting fails. */
      }
    }
    return row;
  });
  return { language, cells, omitted };
}
