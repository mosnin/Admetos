import { lazy, useEffect, useState } from "react";
import { FileMatchLocation, FileReview } from "../../lib/file-review";
import type { OfflineFiles } from "../../lib/offline-files";
import type { SavedPreview } from "./iwork";
import { Zoom } from "./zoom";
import { localMedia, needsInlineMedia, releaseLocal } from "./local-media";
import "./iwork.css";

const Pdf = lazy(() => import("./pdf"));

export default function IworkView({
  preview,
  name,
  slides,
  offline,
}: {
  preview: SavedPreview;
  name: string;
  slides: boolean;
  offline?: OfflineFiles;
}) {
  const pdf = preview.type === "application/pdf";
  const [source, setSource] = useState("");
  const [zoom, scale] = useState(1);
  const [failed, fail] = useState(false);
  const [documentSource, setDocumentSource] = useState({ preview, offline });
  if (documentSource.preview !== preview || documentSource.offline !== offline) {
    setDocumentSource({ preview, offline });
    setSource("");
    fail(false);
  }
  useEffect(() => {
    if (pdf) return;
    let live = true,
      url: string | undefined;
    void needsInlineMedia(!!offline)
      .then((inline) => {
        if (!live) return;
        url = localMedia(preview.bytes, preview.type, inline);
        setSource(url);
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
      releaseLocal(url);
    };
  }, [preview, pdf, offline]);
  return (
    <div className="files-reader files-iwork">
      <div className="files-reader-tools">
        <strong>{pdf ? "Saved PDF preview" : "Saved image preview"}</strong>
        <span>{pdf ? "The original may include other content." : "Single image · Open the original for the full document."}</span>
        {!pdf && !failed && <Zoom value={zoom} onChange={scale} />}
      </div>
      {pdf ? (
        <FileMatchLocation.Provider value={undefined}>
          <FileReview.Provider value={null}>
            <Pdf bytes={preview.bytes} slides={slides} offline={offline} />
          </FileReview.Provider>
        </FileMatchLocation.Provider>
      ) : failed ? (
        <p className="files-message" role="status">
          The saved preview could not be displayed. Open the original in a compatible app.
        </p>
      ) : (
        <div className="files-reader-body files-iwork-image" tabIndex={0} role="region" aria-label="Saved image preview">
          {source && (
            <picture className="contents"><img loading="lazy" decoding="async"
              src={source}
              alt={"Saved preview of " + name}
              draggable={false}
              style={{ width: zoom * 100 + "%", height: zoom * 100 + "%" }}
              onError={() => fail(true)}
            /></picture>
          )}
        </div>
      )}
    </div>
  );
}
