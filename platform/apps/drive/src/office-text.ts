import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js/index-native.js";
import { SaxesParser } from "saxes";

/** Process only human-readable parts. No relationship targets, embedded
 * objects, macros, links, styles or formulae are executed or fetched. */
const allowed =
  /^(?:word\/(?:document|header[0-9]+|footer[0-9]+|footnotes|endnotes)|xl\/(?:workbook|sharedStrings|worksheets\/sheet[0-9]+)|ppt\/slides\/slide[0-9]+|content)\.xml$/;
export const officePackage = (name: string) => /\.(?:docx|docm|dotx|xlsx|xlsm|xltx|pptx|pptm|odt|ods|odp)$/i.test(name);
const MAX_PART = 6 * 1024 ** 2,
  MAX_EXPANDED = 16 * 1024 ** 2;
const stop = new Error("Text budget reached");
export async function officeText(bytes: Uint8Array, limit: number): Promise<string | null> {
  const zip = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, checkCrc32: true });
  const seen = new Set<string>();
  let output = "",
    entries = 0,
    total = 0,
    parts = 0;
  const add = (text: string) => {
    if (!text) return;
    output += text.slice(0, Math.max(0, limit - output.length));
    if (output.length >= limit) throw stop;
  };
  try {
    for await (const entry of zip.getEntriesGenerator()) {
      if (++entries > 4096) return null;
      if (entry.directory || !allowed.test(entry.filename)) continue;
      const size = entry.uncompressedSize;
      if (
        seen.has(entry.filename) ||
        entry.encrypted ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > MAX_PART ||
        (total += size) > MAX_EXPANDED ||
        ++parts > 192
      )
        return null;
      seen.add(entry.filename);
      const parser = new SaxesParser({ xmlns: false });
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const stack: string[] = [];
      let received = 0,
        nodes = 0;
      parser.on("doctype", () => {
        throw new Error("Unsupported document type");
      });
      parser.on("opentag", (tag) => {
        if (stack.length > 96 || ++nodes > 200000) throw new Error("Oversized document");
        const local = tag.name.split(":").at(-1)!;
        stack.push(local);
        if (local === "sheet" && tag.attributes.name) add("\n" + tag.attributes.name + "\n");
        if (local === "tab" || local === "s") add(" ");
      });
      const content = (value: string) => {
        const tag = stack.at(-1);
        if (tag === "t" || tag === "v" || (entry.filename === "content.xml" && stack.some((t) => t === "p" || t === "h"))) add(value);
      };
      parser.on("text", content);
      parser.on("cdata", content);
      parser.on("closetag", () => {
        const tag = stack.pop();
        if (tag === "p" || tag === "si" || tag === "row" || tag === "h" || tag === "br") add("\n");
        if (tag === "c" || tag === "tc") add(" ");
      });
      await entry.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if ((received += chunk.length) > size) throw new Error("Archive length mismatch");
            parser.write(decoder.decode(chunk, { stream: true }));
          },
        }),
      );
      if (received !== size) return null;
      parser.write(decoder.decode()).close();
      add("\n");
    }
  } catch (error) {
    if (error !== stop) return null;
  } finally {
    await zip.close();
  }
  return (
    output
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim() || null
  );
}

/** Optional internal-only text recognition. A service binding receives raw
 * bytes, no filenames, credentials, object keys or external callback URLs. */
export interface OcrEngine {
  visual?: Pick<Fetcher,"fetch">;
  searchable?(bytes:Uint8Array):Promise<Uint8Array>;
  extract(bytes: Uint8Array, type: string): Promise<string | null>;
}
export function ocrService(binding: Fetcher): OcrEngine {
  return {
    visual: binding,
    async searchable(bytes){return (await import("./capture.js")).requestPdf(binding,bytes)},
    async extract(bytes, type) {
      const response = await binding.fetch("https://files-ocr.internal/text", {
        method: "POST",
        headers: { "content-type": type,"x-files-length":String(bytes.length) },
        redirect:"manual",signal:AbortSignal.timeout(100000),
        body: bytes.slice().buffer,
      });
      if (!response.ok) throw new Error("OCR unavailable");
      const reader = response.body?.getReader();
      if (!reader) return null;
      const decoder = new TextDecoder();
      let text = "";
      try {
        while (text.length < 256 * 1024) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += decoder.decode(chunk.value, { stream: true });
        }
        return (text + decoder.decode()).slice(0, 256 * 1024).trim() || null;
      } finally {
        await reader.cancel();
      }
    },
  };
}
