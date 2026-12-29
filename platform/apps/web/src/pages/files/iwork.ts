import { openArchive, openRangedArchive, supportedEntry } from "./archive";
import type { ZipSource } from "./archive-range";
import { MiB } from "./formats";

export type SavedPreview = {
  path: string;
  type: "application/pdf" | "image/jpeg" | "image/png";
  bytes: ArrayBuffer;
};

const rasterLimit = 8 * MiB;
const pdfLimit = 16 * MiB;
const previewNames = [
  "QuickLook/Preview.pdf",
  "preview.jpg",
  "preview.jpeg",
  "preview.png",
  "QuickLook/Thumbnail.jpg",
  "QuickLook/Thumbnail.png",
  "preview-web.jpg",
  "preview-micro.jpg",
];
const markers = ["Index/Document.iwa", "Index.zip", "index.xml", "index.xml.gz", "index.apxl", "index.apxl.gz"];
const valid = (width: number, height: number) =>
  width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 32_000_000;

// Check size before assigning a blob URL. Never infer an image type
// just from the ZIP entry name, and never interpret XML or HTML as art.
function raster(bytes: Uint8Array, png: boolean) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (png)
    return (
      bytes.length >= 33 &&
      data.getUint32(0) === 0x89504e47 &&
      data.getUint32(4) === 0x0d0a1a0a &&
      data.getUint32(8) === 13 &&
      data.getUint32(12) === 0x49484452 &&
      valid(data.getUint32(16), data.getUint32(20))
    );
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let at = 2;
  while (at + 4 <= bytes.length && at < MiB) {
    if (bytes[at++] !== 0xff) return false;
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (at + 2 > bytes.length || marker === 0xda || marker === 0xd9) return false;
    const len = data.getUint16(at);
    if (len < 2 || at + len > bytes.length) return false;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) return len >= 8 && valid(data.getUint16(at + 5), data.getUint16(at + 3));
    at += len;
  }
  return false;
}

/** Read one stored Quick Look preview, never the document payload,
 * external references, individual photographs or other attachments. */
export async function readIwork(source: ArrayBuffer | ZipSource, signal: AbortSignal): Promise<SavedPreview | null> {
  signal.throwIfAborted();
  const archive = source instanceof ArrayBuffer ? await openArchive(source, signal) : await openRangedArchive(source, signal);
  try {
    const { entries, duplicates } = archive;
    if (
      duplicates.size ||
      !markers.some((p) => {
        const marker = entries.get(p);
        return marker && !marker.symlink && !marker.directory && marker.uncompressedSize > 0;
      })
    )
      return null;
    for (const [path, entry] of entries) if (entry.encrypted || /\.iwph$/i.test(path)) return null;
    for (const path of previewNames) {
      const entry = entries.get(path);
      const pdf = path.endsWith(".pdf"),
        png = path.endsWith(".png");
      const cap = pdf ? pdfLimit : rasterLimit;
      if (
        !entry ||
        entry.directory ||
        entry.symlink ||
        !supportedEntry(entry) ||
        entry.compressedSize > cap + MiB ||
        entry.uncompressedSize > cap
      )
        continue;
      const bytes = await archive.read(path, cap);
      signal.throwIfAborted();
      if (pdf ? String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-" : raster(bytes, png))
        return { path, type: pdf ? "application/pdf" : png ? "image/png" : "image/jpeg", bytes: bytes.buffer };
      // Do not switch to a second image after reading unexpected bytes.
      return null;
    }
    return null;
  } finally {
    await archive.close();
  }
}
