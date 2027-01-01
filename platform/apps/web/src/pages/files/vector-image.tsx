import { Select } from "../../components/ui";
import { useEffect, useState } from "react";
import type { OfflineFiles } from "../../lib/offline-files";
import type { Diagram } from "./static-vector";
import { readHtml } from "./text-reader";
import { needsInlineMedia, releaseLocal } from "./local-media";
import "./vector-image.css";

type Drawing = { source: string; preview?: { url: string; diagram: Diagram } };
export default function VectorImage({ svg, offline }: { svg: string; offline?: OfflineFiles }) {
  const [drawing, set] = useState<Drawing>();
  const [zoom, resize] = useState(0);
  const [paper, change] = useState("white");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    void Promise.all([readHtml({ svg }, signal, offline), needsInlineMedia(!!offline)])
      .then(([{ body, diagram }, inline]) => {
        if (signal.aborted) return;
        if (!diagram) throw new Error("Unsupported drawing");
        url = inline
          ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(body)
          : URL.createObjectURL(new Blob([body], { type: "image/svg+xml" }));
        set({ source: svg, preview: { url, diagram } });
      })
      .catch(() => {
        if (!signal.aborted) set({ source: svg });
      });
    return () => {
      controller.abort();
      releaseLocal(url);
    };
  }, [svg, offline]);
  if (drawing?.source !== svg)
    return (
      <p className="files-message" role="status">
        Preparing static drawing…
      </p>
    );
  if (!drawing.preview)
    return (
      <p className="files-message" role="alert">
        This drawing uses unsupported features or is too complex. Go back to source to inspect it.
      </p>
    );
  const { url, diagram } = drawing.preview;
  return (
    <section className="files-vector" aria-label="Static SVG preview">
      <div className="files-reader-tools">
        <Select aria-label="Drawing zoom" value={zoom} onValueChange={(nextValue) => resize(Number(nextValue))}>
          <option value={0}>Fit to window</option>
          {[50, 100, 150, 200, 400].map((n) => (
            <option key={n} value={n}>
              {n}%
            </option>
          ))}
        </Select>
        <Select aria-label="Drawing background" value={paper} onValueChange={(nextValue) => change(nextValue)}>
          <option value="white">White</option>
          <option value="dark">Dark</option>
          <option value="check">Checkerboard</option>
        </Select>
        <span role="status">{diagram.incomplete ? "Some features were omitted. " : ""}Static drawing · no scripts or linked images</span>
      </div>
      <div className="files-vector-stage" role="region" aria-label="Drawing" tabIndex={0} data-background={paper}>
        <picture className="contents"><img decoding="async"
          alt={diagram.title || "SVG drawing"}
          src={url}
          draggable={false}
          onError={() => set({ source: svg })}
          style={zoom ? { width: (diagram.width * zoom) / 100, height: (diagram.height * zoom) / 100 } : { width: "100%", height: "100%" }}
        /></picture>
      </div>
    </section>
  );
}
