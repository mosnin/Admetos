/**
 * What a file is, from its first bytes (ADR 0053 decision 6). The declared
 * type is a hint for text only: bytes that look like a PNG are a PNG
 * whatever the uploader said, and bytes that look like nothing are
 * `application/octet-stream`. How a type is served is decided here too.
 */

const MAGIC: { type: string; at?: number; bytes: number[] }[] = [
  { type: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { type: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { type: "image/vnd.adobe.photoshop", bytes: [0x38, 0x42, 0x50, 0x53, 0, 1, 0, 0, 0, 0, 0, 0] },
  { type: "image/tiff", bytes: [0x49, 0x49, 0x2a, 0x00] },
  { type: "image/tiff", bytes: [0x4d, 0x4d, 0x00, 0x2a] },
  { type: "image/gif", bytes: [0x47, 0x49, 0x46, 0x38] },
  { type: "application/pdf", bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { type: "application/zip", bytes: [0x50, 0x4b, 0x03, 0x04] },
  { type: "application/zip", bytes: [0x50, 0x4b, 0x05, 0x06] },
  { type: "application/x-7z-compressed", bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
  { type: "application/vnd.rar", bytes: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] },
  { type: "audio/flac", bytes: [0x66, 0x4c, 0x61, 0x43] },
  { type: "image/x-icon", bytes: [0, 0, 1, 0] },
  { type: "application/gzip", bytes: [0x1f, 0x8b] },
  { type: "audio/mpeg", bytes: [0x49, 0x44, 0x33] },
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
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: head.length === 512 });
    // Control bytes other than tab, newline, form feed and carriage return mean binary.
    return !head.subarray(0, 512).some((b) => (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0c && b !== 0x0d) || b === 0x7f);
  } catch {
    return false;
  }
}

/** The media type of a file whose first bytes are `head` (up to 512). */
export function sniff(head: Uint8Array, declared?: string | null): string {
  if(ascii(head,0,22)==="age-encryption.org/v1\n" || ascii(head,0,34)==="-----BEGIN AGE ENCRYPTED FILE-----")return "application/x-age";
  for (const m of MAGIC) if (startsWith(head, m.bytes, m.at)) return m.type;
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) {
    // WebM and Matroska share an EBML signature. Recognize the explicit
    // Matroska DocType element in the header, not a filename or a tag.
    return ascii(head, 4, 128).includes("\x42\x82\x88matroska") ? "video/x-matroska" : "video/webm";
  }
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "image/webp";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WAVE") return "audio/wav";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "AVI ") return "video/x-msvideo";
  if (ascii(head, 0, 2) === "BM" && head.length >= 26 && head[6] === 0 && head[7] === 0) return "image/bmp";
  if (ascii(head, 0, 4) === "OggS") return ascii(head, 0, 160).includes("theora") ? "video/ogg" : "audio/ogg";
  if (head[0] === 0xff && head[1] !== undefined && (head[1] & 0xe0) === 0xe0)
    return (head[1] & 0x06) === 0 ? "audio/aac" : "audio/mpeg";
  if (ascii(head, 4, 8) === "ftyp") {
    const brand = ascii(head, 8, 12);
    if (["avif", "avis"].includes(brand)) return "image/avif";
    if (["heic", "heix", "mif1", "msf1"].includes(brand)) return "image/heic";
    if (["M4A ", "M4B ", "F4A "].includes(brand)) return "audio/mp4";
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  if (head.length === 0) return "text/plain";
  if (!isUtf8(head)) return "application/octet-stream";
  const text = new TextDecoder().decode(head.subarray(0, 512)).trimStart().toLowerCase();
  if (text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg"))) return "image/svg+xml";
  if (text.startsWith("<!doctype html") || text.startsWith("<html") || text.startsWith("<script")) return "text/html";
  const want = (declared ?? "").split(";")[0]!.trim().toLowerCase();
  return TEXT_TYPES.has(want) ? want : "text/plain";
}

/** Types a browser may show in place. Everything else is a download, so nothing Drive serves can run as a page. */
const INLINE = new Set(["image/bmp", "image/x-icon", "image/avif", "image/heic", "image/tiff", "audio/aac", "audio/mp4", "audio/ogg", "audio/flac", "video/ogg", "video/quicktime", "image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "audio/mpeg", "audio/wav", "video/mp4", "video/webm", "video/x-matroska", "video/x-msvideo", "text/plain", "text/markdown", "text/csv", "application/json", "text/tab-separated-values"]);

export function servesInline(mediaType: string): boolean {
  return INLINE.has(mediaType);
}

export function isText(mediaType: string): boolean {
  return TEXT_TYPES.has(mediaType);
}

export function isImage(mediaType: string): boolean {
  return mediaType.startsWith("image/") && mediaType !== "image/svg+xml";
}
