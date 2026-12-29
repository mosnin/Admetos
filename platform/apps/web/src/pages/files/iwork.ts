import { raster } from "./raster-header";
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
