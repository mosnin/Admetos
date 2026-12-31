import { DRIVE_INDEX_TEXT_BYTES } from "@admetos/contracts";
import type { Drive } from "../core/context.js";
import { isImage, isText } from "../sniff.js";
import { previewKey } from "./keys.js";
import { firstTextBytes } from "../text-sections.js";

// The search budget is independent of bounded agent and memory reads.
export const SEARCH_TEXT_BYTES = firstTextBytes;

export async function readText(d: Drive, key: string, mediaType: string, bytes: number): Promise<string | null> {
  return (await textOf(d, key, mediaType, bytes, DRIVE_INDEX_TEXT_BYTES))?.text ?? null;
}

/**
 * The text of the object at `key`, at most `max` bytes of it: a text file's own bytes, or the text extracted
 * from a PDF and stored beside it. Null for anything else, and for a PDF with no text (yet).
 */
export async function textOf(
  d: Drive,
  key: string,
  mediaType: string,
  bytes: number,
  max: number,
): Promise<{ text: string; truncated: boolean } | null> {
  if (isText(mediaType) && bytes === 0) return { text: "", truncated: false };
  const derived = mediaType === "application/pdf" || mediaType === "application/zip" || (isImage(mediaType) && !!d.ocr);
  const from = isText(mediaType) ? key : derived ? previewKey(key, "text") : null;
  const o = from ? await d.blobs.get(from, { offset: 0, length: max }) : null;
  if (!o) return null;
  return { text: new TextDecoder().decode(await new Response(o.body).arrayBuffer()), truncated: o.size > max };
}
