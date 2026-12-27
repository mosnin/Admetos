/**
 * What a file is, from its first bytes (ADR 0053 decision 6). The declared
 * type is a hint for text only: bytes that look like a PNG are a PNG
 * whatever the uploader said, and bytes that look like nothing are
 * `application/octet-stream`. How a type is served is decided here too.
 */

const MAGIC: { type: string; at?: number; bytes: number[] }[] = [
  { type: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { type: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { type: "image/gif", bytes: [0x47, 0x49, 0x46, 0x38] },
  { type: "application/pdf", bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { type: "application/zip", bytes: [0x50, 0x4b, 0x03, 0x04] },
  { type: "application/gzip", bytes: [0x1f, 0x8b] },
  { type: "audio/mpeg", bytes: [0x49, 0x44, 0x33] },
  { type: "video/webm", bytes: [0x1a, 0x45, 0xdf, 0xa3] },
  { type: "application/x-msdownload", bytes: [0x4d, 0x5a] },
  { type: "application/x-elf", bytes: [0x7f, 0x45, 0x4c, 0x46] },
];

/** The text types an uploader may declare for bytes that are valid UTF-8. */
const TEXT_TYPES = new Set(["text/plain", "text/markdown", "text/csv", "application/json", "text/tab-separated-values"]);

function startsWith(head: Uint8Array, bytes: number[], at = 0): boolean {
  return head.length >= at + bytes.length && bytes.every((b, i) => head[at + i] === b);
}

function ascii(head: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...head.subarray(from, to));
}

function isUtf8(head: Uint8Array): boolean {
  try {
    // A multi-byte character cut at the end of the head is not a reason to call it binary.
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(head.subarray(0, Math.max(0, head.length - 3)));
    // Control bytes other than tab, newline, form feed and carriage return mean binary.
    return !head.subarray(0, 512).some((b) => (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0c && b !== 0x0d) || b === 0x7f);
  } catch {
    return false;
  }
}

/** The media type of a file whose first bytes are `head` (up to 512). */
export function sniff(head: Uint8Array, declared?: string | null): string {
  for (const m of MAGIC) if (startsWith(head, m.bytes, m.at)) return m.type;
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "image/webp";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WAVE") return "audio/wav";
  if (ascii(head, 4, 8) === "ftyp") return "video/mp4";
  if (head.length === 0) return "text/plain";
  if (!isUtf8(head)) return "application/octet-stream";
  const text = new TextDecoder().decode(head.subarray(0, 512)).trimStart().toLowerCase();
  if (text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg"))) return "image/svg+xml";
  if (text.startsWith("<!doctype html") || text.startsWith("<html") || text.startsWith("<script")) return "text/html";
  const want = (declared ?? "").split(";")[0]!.trim().toLowerCase();
  return TEXT_TYPES.has(want) ? want : "text/plain";
}

/** Types a browser may show in place. Everything else is a download, so nothing Drive serves can run as a page. */
const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "audio/mpeg", "audio/wav", "video/mp4", "video/webm", "text/plain", "text/markdown", "text/csv", "application/json", "text/tab-separated-values"]);

export function servesInline(mediaType: string): boolean {
  return INLINE.has(mediaType);
}

export function isText(mediaType: string): boolean {
  return TEXT_TYPES.has(mediaType);
}

export function isImage(mediaType: string): boolean {
  return mediaType.startsWith("image/") && mediaType !== "image/svg+xml";
}
