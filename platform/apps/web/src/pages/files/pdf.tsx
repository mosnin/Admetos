import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Zoom } from "./zoom";
import { Button } from "../../components/ui";

GlobalWorkerOptions.workerSrc = worker;

/** Render one page at a time. Never embed the document or enable PDF actions. */
export default function Pdf({ bytes }: { bytes: ArrayBuffer }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const [plain, setPlain] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    const task = getDocument({
      data: bytes.slice(0),
      useWorkerFetch: false,
      useWasm: false,
      maxImageSize: 16_000_000,
      isOffscreenCanvasSupported: false,
      useSystemFonts: true,
    });
    task.onPassword = () => {
      if (alive) setError("Download this password-protected PDF to unlock it.");
      void task.destroy();
    };
    task.promise.then(
      (pdf) => {
        if (alive) setDoc(pdf);
      },
      () => {
        if (alive) setError((message) => message || "This PDF could not be opened. Download the original to read it.");
      },
    );
    return () => {
      alive = false;
      void task.destroy();
    };
  }, [bytes]);
  useEffect(() => {
    if (!frame.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!doc || !width) return;
    let active = true;
    let cancel: (() => void) | undefined;
    void doc
      .getPage(page)
      .then(async (p) => {
        if (!active) return;
        if (frame.current) frame.current.scrollTop = 0;
        if (plain) {
          const content = await p.getTextContent();
          if (active)
            setText(content.items.map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : "") : "")).join("") || "This page has no text layer.");
          return;
        }
        const el = canvas.current;
        if (!el) return;
        const original = p.getViewport({ scale: 1 });
        const cssScale = (Math.min(880, width) / original.width) * zoom;
        const scale = Math.min(
          cssScale * Math.min(2, window.devicePixelRatio),
          Math.sqrt(12_000_000 / (original.width * original.height)),
          8192 / Math.max(original.width, original.height),
        );
        if (!(scale > 0) || !Number.isFinite(scale)) throw new Error("Invalid page");
        const viewport = p.getViewport({ scale });
        el.width = Math.ceil(viewport.width);
        el.height = Math.ceil(viewport.height);
        el.style.width = Math.min(3200, original.width * cssScale) + "px";
        const work = p.render({ canvas: el, viewport });
        cancel = () => work.cancel();
        await work.promise;
      })
      .catch(() => {
        if (active) setError("This page could not be rendered. Download the PDF to continue.");
      });
    return () => {
      active = false;
      cancel?.();
    };
  }, [doc, page, width, zoom, plain]);
  return (
    <div className="files-reader">
      {doc && (
        <div className="files-reader-tools">
          <Button size="sm" onClick={() => setPage(page - 1)} disabled={page <= 1} aria-label="Previous page">
            ‹
          </Button>
          <span className="tabular">
            Page {page} of {doc.numPages}
          </span>
          <Button size="sm" onClick={() => setPage(page + 1)} disabled={page >= doc.numPages} aria-label="Next page">
            ›
          </Button>
          <Button size="sm" onClick={() => setPlain(!plain)}>
            {plain ? "Page" : "Text"}
          </Button>
          {!plain && <Zoom value={zoom} onChange={setZoom} />}
        </div>
      )}
      <div ref={frame} className="files-reader-body files-pdf">
        {error ? (
          <p className="files-message" role="alert">
            {error}
          </p>
        ) : !doc ? (
          <p role="status">Opening PDF…</p>
        ) : plain ? (
          <pre className="files-text">{text}</pre>
        ) : (
          <canvas ref={canvas} aria-label={`Page ${page}`} />
        )}
      </div>
    </div>
  );
}
