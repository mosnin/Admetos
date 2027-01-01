import { useEffect, useLayoutEffect, useRef, useState, type ImgHTMLAttributes } from "react";
import type { DriveItem } from "../../client/types";
import { designType, MiB } from "./formats";
import { useRendition } from "./rendition";

type ImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "onError"> & { alt: string; unavailable: () => void };
function Converted({ item, unavailable, ...attrs }: ImageProps & { item: DriveItem }) {
  const { state, source } = useRendition(item, "photo", true);
  const onFailure = useRef(unavailable);
  useLayoutEffect(() => { onFailure.current = unavailable; });
  useEffect(() => {
    if (state === "failed" || state === "disabled") onFailure.current();
  }, [state]);
  if (state !== "ready" || !source) return null;
  return <picture className="contents"><img decoding="async" {...attrs} data-converted="true" onError={unavailable} src={source.url} /></picture>;
}

/** Key this component by revision. Public links and offline items have
 * no renderer. PSD originals are downloads, so ask only for the verified
 * composite. Other photos get a turn in the browser decoder first. */
export function StoredPhoto({ source, item, unavailable, ...attrs }: ImageProps & { source: string; item?: DriveItem }) {
  const [convert, prepare] = useState(false);
  if (item && (convert || item.mediaType === designType)) return <Converted item={item} unavailable={unavailable} {...attrs} />;
  function fallback() {
    if (!item?.versionId || !/^image\/(heic|avif|tiff)$/.test(item.mediaType ?? "") || (item.sizeBytes ?? Infinity) > 24 * MiB) {
      unavailable();
      return;
    }
    prepare(true);
  }
  return <picture className="contents"><img decoding="async" {...attrs} src={source} onError={fallback} /></picture>;
}
