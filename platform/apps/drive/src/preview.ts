/**
 * Background previews (ADR 0053 decision 9) live beside the original bytes.
 * Images use the optional Cloudflare Images adapter. The private renderer
 * can also generate covers for documents and videos, and for supported
 * raster images without the Images binding. PDF text needs no binding
 * (`pdftext.ts`). Nothing here decides who may see a preview: Drive serves one
 * only through the same check as the file's bytes.
 */

/** The most bytes Drive reads to make a preview. A bigger file has none. */
export const PREVIEW_MAX_BYTES = 20 * 1024 * 1024;
/** The longest side of a thumbnail. */
export const THUMBNAIL_PX = 512;
/** A thumbnail bigger than this is not kept. */
export const THUMBNAIL_MAX_BYTES = 512 * 1024;
/** An image with more pixels than this is not decoded. */
export const THUMBNAIL_MAX_PIXELS = 50_000_000;
/** The most text kept from a PDF, in characters. */
export const PREVIEW_TEXT_CHARS = 256 * 1024;
/** What every thumbnail is. */
export const THUMBNAIL_TYPE = "image/webp";

export interface Thumbnailer {
  /** A WebP no larger than THUMBNAIL_PX on its longest side, or null when the image should have none. Throws when it could not try. */
  thumbnail(bytes: Uint8Array): Promise<Uint8Array | null>;
}

/** Where a preview of the object `o/<org>/<file>/<version>` lives: beside it, under `p/`. */
export function previewKey(objectKey: string, kind: "thumbnail" | "text"): string {
  return `p/${objectKey.slice(2)}/${kind}`;
}

/** The two calls of the Images binding Drive makes, typed as narrowly as it uses them. */
export interface ImagesLike {
  info(stream: ReadableStream<Uint8Array>): Promise<{ format: string; width?: number; height?: number }>;
  input(stream: ReadableStream<Uint8Array>): {
    transform(t: { width: number; height: number; fit: "scale-down" }): {
      output(o: { format: "image/webp"; quality: number; anim: boolean }): Promise<{ response(): Response }>;
    };
  };
}

const streamOf = (b: Uint8Array) => new Blob([b as Uint8Array<ArrayBuffer>]).stream();

/** Cloudflare Images through its Worker binding: the size first, so an image bomb is never decoded. */
export function imagesThumbnailer(images: ImagesLike): Thumbnailer {
  return {
    async thumbnail(bytes) {
      const info = await images.info(streamOf(bytes));
      if (!info.width || !info.height || info.width * info.height > THUMBNAIL_MAX_PIXELS) return null;
      const out = await images
        .input(streamOf(bytes))
        .transform({ width: THUMBNAIL_PX, height: THUMBNAIL_PX, fit: "scale-down" })
        .output({ format: THUMBNAIL_TYPE, quality: 80, anim: false });
      return new Uint8Array(await out.response().arrayBuffer());
    },
  };
}

// The private renderer accepts a small closed vocabulary. Do not derive
// extensions for arbitrary archives, SVG or lengths outside the preview budget.
export function posterExtension(type: string, name?: string) {
  const mapping: Record<string, string> = {
    "application/pdf": "pdf",
    "image/jpeg": "jpeg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/heic": "heic",
    "image/avif": "avif",
    "image/tiff": "tiff",
    "image/vnd.adobe.photoshop": "psd",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/x-matroska": "mkv",
    "video/x-msvideo": "avi",
    "video/quicktime": "mov",
    "video/ogg": "ogg",
  };
  if (type === "application/zip") return name?.toLowerCase().match(/\.(docx|xlsx|pptx|odt|ods|odp)$/)?.[1];
  return Object.hasOwn(mapping, type) ? mapping[type] : undefined;
}
export const PHOTO_MAX_BYTES = 8 * 1024 ** 2;
export const validateCover = (data: Uint8Array) => validWebP(data, THUMBNAIL_MAX_BYTES, THUMBNAIL_PX);
export const validatePhoto = (data: Uint8Array) => validWebP(data, PHOTO_MAX_BYTES, 4096);
/** Only a single, bounded lossy VP8 image, no frames or metadata. */
function validWebP(data: Uint8Array, bytes: number, side: number) {
  if (data.length < 30 || data.length > bytes) return false;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const width = view.getUint16(26, true) & 0x3fff,
    height = view.getUint16(28, true) & 0x3fff;
  const size = view.getUint32(16, true);
  return (
    view.getUint32(0) === 0x52494646 &&
    view.getUint32(4, true) + 8 === data.length &&
    view.getUint32(8) === 0x57454250 &&
    view.getUint32(12) === 0x56503820 &&
    size + 20 + (size % 2) === data.length &&
    data[23] === 0x9d &&
    data[24] === 1 &&
    data[25] === 0x2a &&
    width > 0 &&
    width <= side &&
    height > 0 &&
    height <= side
  );
}
