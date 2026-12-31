import { Folder, Book, Calculator, Camera, Cube, Music } from "../../../components/icons";
import { useRef, useState, useEffect } from "react";
import type { DriveItem } from "../../../client/types";
import { useClient } from "../../../lib/data";
import { format, MiB } from "../formats";
import { GridFormat, TextSample } from "../tiles";
import { folderColor } from "../display";

const icons = { folder: Folder, document: Book, sheet: Calculator, slides: Book, image: Camera, zip: Cube, audio: Music };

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
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [d.id, d.versionId, d.thumbnail]);
  const Icon = icons[kind as keyof typeof icons];
  // A full page reduced to the size of a row can be entirely white.
  // Reserve those covers for cards. Skip the thumbnail request as well.
  if (!large && (kind === "document" || kind === "sheet" || kind === "slides"))
    return <GridFormat kind={kind} label={label} reader={reader} compact />;
  const image =
    !iconsOnly &&
    !d.trashedAt &&
    !failed &&
    ((d.thumbnail && (large || kind === "image" || kind === "video")) ||
      (kind === "image" && d.sizeBytes != null && d.sizeBytes <= 3 * MiB && large && !!d.versionId));
  if (image) {
    const picture = (
      <img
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
        onError={() => setFailed(true)}
        src={
          d.thumbnail
            ? "/api/drive/files/" + encodeURIComponent(d.id) + "/thumbnail" + (d.versionId ? "?v=" + encodeURIComponent(d.versionId) : "")
            : client.driveContentUrl(d.id, { version: d.versionId })
        }
      />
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
      return <VideoStill src={client.driveContentUrl(d.id, { version: d.versionId })} fallback={() => setFailed(true)} />;
    if (d.sample?.trim() && ["code", "document", "sheet", "pdf", "slides"].includes(kind))
      return <TextSample reader={reader} text={d.sample} kind={kind} label={label} />;
  }
  return (
    <span className="files-type" aria-hidden="true" data-kind={kind} data-large={large} style={{ color: folderColor(d) }}>
      {kind === "video" ? (
        <span className="files-play" />
      ) : Icon ? (
        <Icon variant={kind === "folder" ? "solid" : undefined} size={large ? 42 : kind === "folder" ? 25 : 19} />
      ) : (
        <b>{kind === "code" ? "</>" : kind === "pdf" ? "PDF" : label.slice(0, 3)}</b>
      )}
    </span>
  );
}
