import { DriveError, type Drive } from "./core/context.js";
import type { Principal } from "./core/identity.js";
import { throttle } from "./core/throttle.js";
import { builtinScanner } from "./scan.js";
const max = 12 * 1024 ** 2;
const pdf = (bytes: Uint8Array) => new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
export async function searchable(d: Drive, p: Principal, input: Uint8Array) {
  if (p.kind !== "person" || p.guest) throw new DriveError("forbidden", "A workspace session is required");
  if (input.byteLength > max) throw new DriveError("too_large", "Scans can be up to 12 MiB");
  if (!pdf(input)) throw new DriveError("invalid", "A scanned PDF is required");
  if (!d.ocr?.searchable || (d.requireScanner && !d.scanner?.managed)) throw new DriveError("unavailable", "Searchable scans are unavailable");
  await throttle(d, p, "scan.pdf", 30);
  // The capture is checked before it enters the separate converter. The result
  // only goes back to this caller. Saving is a normal upload with all its checks.
  const verdict = await (d.scanner ?? builtinScanner)
    .scan({
      head: input.subarray(0, 512),
      mediaType: "application/pdf",
      bytes: input.length,
      text: null,
      open: async () => new Response(input.slice()).body!,
    })
    .catch(() => null);
  if (verdict === "blocked") throw new DriveError("blocked", "The file failed inspection");
  if (verdict !== "clean") throw new DriveError("unavailable", "File inspection failed");
  const result = await d.ocr.searchable(input).catch(() => null);
  if (!result || result.byteLength > max || !pdf(result)) throw new DriveError("unavailable", "Couldn’t recognize these pages");
  return result;
}
export async function requestPdf(binding: Fetcher, bytes: Uint8Array) {
  const response = await binding.fetch("https://files-ocr.internal/searchable", {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/pdf", "x-files-length": String(bytes.length) },
    signal: AbortSignal.timeout(105000),
    body: bytes.slice().buffer,
  });
  const n = Number(response.headers.get("x-files-length") ?? response.headers.get("content-length"));
  if (
    !response.ok ||
    !response.body ||
    response.headers.get("content-type") !== "application/pdf" ||
    !Number.isInteger(n) ||
    n < 12 ||
    n > max
  ) {
    await response.body?.cancel();
    throw new Error("OCR failed");
  }
  const out = new Uint8Array(n),
    reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      out.set(part.value, offset);
      offset += part.value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== n) throw new Error("Incomplete PDF");
  return out;
}
