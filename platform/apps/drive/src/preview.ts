/**
 * Previews (ADR 0053 decision 9): a small thumbnail of an image and the
 * plain text of a PDF, made in the background after an upload and stored
 * beside the bytes. Thumbnails sit behind the `Thumbnailer` port; Cloudflare
 * Images is the adapter (`imagesThumbnailer`), named only in the composition
 * root, and without it images simply have none. PDF text needs no binding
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
    transform(t: { width: number; height: number; fit: "scale-down" }): { output(o: { format: "image/webp"; quality: number; anim: boolean }): Promise<{ response(): Response }> };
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
