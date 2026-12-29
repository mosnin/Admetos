import { useEffect, useState } from "react";
import { PDFDataRangeTransport } from "pdfjs-dist";
import { PdfParts, pdfChunk, type PdfSource } from "./pdf-parts";

export function pdfTransport(source: PdfSource) {
  const range = new PDFDataRangeTransport(source.size, null);
  const parts = new PdfParts(source, (begin, bytes) => range.onDataRange(begin, bytes));
  range.requestDataRange = (begin, end) => parts.request(begin, end);
  range.abort = () => parts.abort();
  return { range, length: source.size, rangeChunkSize: pdfChunk, disableAutoFetch: true, disableStream: true };
}

// A rendered page or a thumbnail can already be in the worker's memory.
// Check the exact grant on navigation even when PDF.js needs no new bytes.
// Never leave a cached page on screen when restoring a hidden tab.
export function usePdfAccess(remote: PdfSource | undefined, page: number) {
  const [verified, allow] = useState(0);
  useEffect(() => {
    if (!remote) return;
    let check: AbortController | undefined;
    const ensure = () => {
      check?.abort();
      allow(0);
      if (document.hidden) return;
      check = new AbortController();
      const { signal } = check;
      void remote.read(0, 1, signal).then(
        () => {
          if (!signal.aborted && !document.hidden) allow(page);
        },
        (error) => {
          if (!signal.aborted) remote.failed(error);
        },
      );
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) ensure();
    };
    ensure();
    document.addEventListener("visibilitychange", ensure);
    window.addEventListener("pageshow", restore);
    window.addEventListener("focus", ensure);
    return () => {
      check?.abort();
      document.removeEventListener("visibilitychange", ensure);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("focus", ensure);
    };
  }, [remote, page]);
  return !remote || verified === page;
}
