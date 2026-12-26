import { servesInline } from "./sniff.js";

/** `bytes=a-b`, `bytes=a-`, `bytes=-n` for a file of `size`; null when absent or unsatisfiable (the whole file is sent). */
export function parseRange(header: string | undefined, size: number): { offset: number; length: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (!m[1] && !m[2]) || size === 0) return null;
  let start: number;
  let end: number;
  if (!m[1]) {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return null;
  return { offset: start, length: end - start + 1 };
}

type Content = { file: { name: string }; object: { body: ReadableStream<Uint8Array> }; mediaType: string; bytes: number };

/** Both the public download origin and the signed-in reader use the same allowlist.
 * On the app origin only native media is inline. Readers fetch all other formats
 * as bytes, including PDFs. A navigation can never render an uploaded document. */
export function contentResponse(
  r: Content,
  range: { offset: number; length: number } | null,
  opts: { download?: boolean; cache: string; cors?: Record<string, string> },
): Response {
  const inline = !opts.download && servesInline(r.mediaType) && (opts.cors || /^(audio|video|image)\//.test(r.mediaType));
  const name = encodeURIComponent(r.file.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const headers = new Headers({
    "content-type": inline ? r.mediaType : "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "accept-ranges": "bytes",
    "cache-control": opts.cache,
    "content-length": String(range?.length ?? r.bytes),
    ...(opts.cors ?? { "cross-origin-resource-policy": "same-origin", "referrer-policy": "no-referrer" }),
  });
  if (range) headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${r.bytes}`);
  return new Response(r.object.body, { status: range ? 206 : 200, headers });
}
