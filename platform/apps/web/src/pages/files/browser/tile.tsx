import { FileArt, FolderArt } from "../../../components/file-art";
import { useRef, useState, useEffect } from "react";
import type { DriveItem } from "../../../client/types";
import { useClient } from "../../../lib/data";
import { format, MiB } from "../formats";
import { TextSample } from "../tiles";
import { folderColor } from "../display";


/** Fetch only visible thumbnails, never start playback in the grid. */
function VideoStill({ src, fallback }: { src: string; fallback: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver((entries) => setNear(!!entries[0]?.isIntersecting), { rootMargin: "80px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <span className="files-video-still" aria-hidden="true">
      <video tabIndex={-1} ref={ref} src={near ? src + "#t=0.04" : undefined} muted playsInline preload="metadata" onError={fallback} />
      <span className="files-play" />
    </span>
  );
}

export function Tile({ d, large = false, iconsOnly = false }: { d: DriveItem; large?: boolean; iconsOnly?: boolean }) {
  const client = useClient();
  const { kind, label, reader } = format(d);
  const source = JSON.stringify([d.id, d.versionId, d.thumbnail]);
  const [failedSource, fail] = useState<string>();
  const failed = source === failedSource;

  // A full page reduced to the size of a row can be entirely white.
  // Reserve those covers for cards. Skip the thumbnail request as well.
  const image =
    !iconsOnly &&
    !d.trashedAt &&
    !failed &&
    ((d.thumbnail && (large || kind === "image" || kind === "video")) ||
      (kind === "image" && d.sizeBytes != null && d.sizeBytes <= 3 * MiB && large && !!d.versionId));
  if (image) {
    const picture = (
      <picture className="contents"><img
        className="files-thumb"
        data-type={kind}
        alt=""
        decoding="async"
        loading="lazy"
        onLoad={({ currentTarget: img }) => {
          // Keep the whole frame for panoramas, tall scans and wide receipts.
          const ratio = img.naturalWidth / img.naturalHeight;
          img.toggleAttribute("data-fit", kind === "image" && (ratio >= 2 || ratio < 0.85));
        }}
        onError={() => fail(source)}
        src={
          d.thumbnail
            ? "/api/drive/files/" + encodeURIComponent(d.id) + "/thumbnail" + (d.versionId ? "?v=" + encodeURIComponent(d.versionId) : "")
            : client.driveContentUrl(d.id, { version: d.versionId })
        }
      /></picture>
    );
    if (large && kind === "video")
      return (
        <span className="files-video-still" aria-hidden="true">
          {picture}
          <span className="files-play" />
        </span>
      );
    return picture;
  }
  if (large && !d.trashedAt && !iconsOnly) {
    if (kind === "video" && !failed && d.mediaType?.startsWith("video/") && d.versionId && (d.sizeBytes ?? Infinity) <= 32 * MiB)
      return <VideoStill src={client.driveContentUrl(d.id, { version: d.versionId })} fallback={() => fail(source)} />;
    if (d.sample?.trim() && ["code", "document", "sheet", "pdf", "slides"].includes(kind))
      return <TextSample reader={reader} text={d.sample} kind={kind} label={label} />;
  }
  return (
    <span className="files-type" aria-hidden="true" data-kind={kind} data-large={large}>
      {kind === "folder" ? <FolderArt color={folderColor(d)} large={large} /> :
        <FileArt name={d.name} label={label} size={large ? 67 : 29}/>}
    </span>
  );
}
