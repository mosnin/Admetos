import { useEffect, useRef, useState, type ImgHTMLAttributes } from "react";
import type { DriveItem } from "../../client/types";
import { MiB } from "./formats";
import { useRendition } from "./rendition";

type ImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "onError"> & { alt: string; unavailable: () => void };
function Converted({ item, unavailable, ...attrs }: ImageProps & { item: DriveItem }) {
  const { state, source } = useRendition(item, "photo", true);
  const onFailure = useRef(unavailable);
  onFailure.current = unavailable;
  useEffect(() => {
    if (state === "failed" || state === "disabled") onFailure.current();
  }, [state]);
  if (state !== "ready" || !source) return null;
  return <img {...attrs} data-converted="true" onError={unavailable} src={source.url} />;
}

/** Key this component by revision. Public links and offline items have
 * no renderer. A native decoder always gets the first opportunity. */
export function StoredPhoto({ source, item, unavailable, ...attrs }: ImageProps & { source: string; item?: DriveItem }) {
  const [convert, prepare] = useState(false);
  if (convert && item) return <Converted item={item} unavailable={unavailable} {...attrs} />;
  function fallback() {
    if (!item?.versionId || !/^image\/(heic|avif|tiff)$/.test(item.mediaType ?? "") || (item.sizeBytes ?? Infinity) > 24 * MiB) {
      unavailable();
      return;
    }
    prepare(true);
  }
  return <img {...attrs} src={source} onError={fallback} />;
}
