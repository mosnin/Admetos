import type { DriveFileDetail, DriveItem } from "../../client/types";
import { format } from "./formats";

export type Photo = { id: string; version: string; thumbnail: boolean };
export type Reel = { images: Photo[]; start: number };

function reference(item: DriveItem): Photo | undefined {
  if (!item.versionId || item.trashedAt || format(item).reader !== "image") return;
  return { id: item.id, version: item.versionId, thumbnail: !!item.thumbnail };
}

/** The gallery is a snapshot of the visible order, not a grant. Names
 * and original URLs only come from a fresh read of each individual file. */
export function photos(current: DriveItem, order: DriveItem[]): Reel | undefined {
  const first = reference(current);
  if (!first) return;
  const images: Photo[] = [];
  const seen = new Set<string>();
  let start = -1;
  for (const d of order) {
    const image = d.id === current.id ? first : reference(d);
    if (!image || seen.has(d.id)) continue;
    if (d.id === current.id) start = images.length;
    seen.add(d.id);
    images.push(image);
  }
  return start < 0 ? { images: [first], start: 0 } : { images, start };
}

export function photoStatus(photo: Photo, data: DriveFileDetail) {
  const file = data.item;
  if (file.id !== photo.id || !file.versionId || file.trashedAt || data.external || data.delivery?.denied.includes("download"))
    return "unavailable";
  if (!data.mediaType.startsWith("image/") || data.mediaType === "image/svg+xml" || !reference(file)) return "unsupported";
  return file.versionId === photo.version ? "ready" : "changed";
}

export type Point = { x: number; y: number };
export type Box = { width: number; height: number };
export type PhotoView = Point & { zoom: number; turns: number };
export const fit: PhotoView = { x: 0, y: 0, zoom: 1, turns: 0 };
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function frame(image: Box, stage: Box, view: PhotoView) {
  const { width, height } = image;
  const flip = view.turns % 2 !== 0;
  const w = flip ? height : width,
    h = flip ? width : height;
  const scale = Math.min(stage.width / (w || 1), stage.height / (h || 1)) * view.zoom;
  const edge = (length: number, available: number) => Math.max(0, (length * scale - available) / 2);
  const mx = edge(w, stage.width),
    my = edge(h, stage.height);
  return { width: width * scale, height: height * scale, x: clamp(view.x, -mx, mx), y: clamp(view.y, -my, my) };
}

// Points are measured from the viewport center. Keep the same source
// pixel under the pointer as the scale or pinch midpoint changes.
export function reframe(image: Box, stage: Box, initial: PhotoView, zoom: number, from: Point, to: Point = from): PhotoView {
  const z = clamp(zoom, 1, 8);
  const ratio = z / initial.zoom;
  const prior = frame(image, stage, initial);
  const next = { ...initial, zoom: z, x: to.x - (from.x - prior.x) * ratio, y: to.y - (from.y - prior.y) * ratio };
  const { x, y } = frame(image, stage, next);
  return { ...next, x, y };
}
