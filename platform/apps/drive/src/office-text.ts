import {officeParts} from "./office-parts.js";

export const officePackage = (name: string) => /\.(?:docx|docm|dotx|xlsx|xlsm|xltx|pptx|pptm|odt|ods|odp)$/i.test(name);
export async function officeText(bytes: Uint8Array, limit: number): Promise<string | null> {
  return (await officeParts(bytes,limit))?.text??null;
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
        const value=(text + decoder.decode()).slice(0, 256 * 1024);
        // Form feeds keep page numbers stable, including a blank cover.
        return value.trim() ? value : null;
      } finally {
        await reader.cancel();
      }
    },
  };
}
