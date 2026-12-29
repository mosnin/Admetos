import { lazy, useEffect, useState } from "react";
import { FileMatchLocation, FileReview } from "../../lib/file-review";
import type { OfflineFiles } from "../../lib/offline-files";
import type { SavedPreview } from "./iwork";
import { Zoom } from "./zoom";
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
  useEffect(() => {
    if (pdf) return;
    const url = URL.createObjectURL(new Blob([preview.bytes], { type: preview.type }));
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [preview, pdf]);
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
            <img
              src={source}
              alt={"Saved preview of " + name}
              draggable={false}
              style={{ width: zoom * 100 + "%", height: zoom * 100 + "%" }}
              onError={() => fail(true)}
            />
          )}
        </div>
      )}
    </div>
  );
}
