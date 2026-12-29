import { ArchiveProblem, maxTar, maxGzip, streamType } from "./archive-path";
import { checkTarPath, tarIndex, type TarItem } from "./tar-index";

export type TarData = { bytes: ArrayBuffer; items: TarItem[] };
export type TarRequest = { bytes: ArrayBuffer; name: string; remaining: number };
const damaged = "The gzip stream is damaged or contains multiple parts. Download a fresh copy or open it with a compatible app.";
const tooLarge = "This archive exceeds the preview memory limit. Open up to 64 MiB of expanded data and 96 MiB across nested archives.";

function checksum(bytes: Uint8Array) {
  // The gzip trailer refers to the uncompressed bytes, including padding.
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    table[n] = c;
  }
  let sum = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) sum = (sum >>> 8) ^ table[(sum ^ bytes[i]!) & 255]!;
  return ~sum >>> 0;
}
async function gunzip(buffer: ArrayBuffer, limit: number) {
  if (buffer.byteLength > maxGzip) throw new ArchiveProblem("The gzip preview limit is 32 MiB before expansion.");
  if (typeof DecompressionStream === "undefined") throw new ArchiveProblem("This browser can’t expand gzip files. Download to open.");
  const data = new DataView(buffer),
    n = data.byteLength;
  if (n < 18 || data.getUint16(0) !== 0x1f8b || data.getUint8(2) !== 8 || data.getUint8(3) & 224) throw new ArchiveProblem(damaged);
  // Never trust ISIZE. Check each chunk before copying into the allocation
  // and verify both the final length and CRC before exposing any data.
  const size = data.getUint32(n - 4, true);
  if (size > limit) throw new ArchiveProblem(tooLarge);
  const output = new Uint8Array(size);
  const reader = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  let at = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.byteLength > size) throw new ArchiveProblem(damaged);
      output.set(value, at);
      at += value.byteLength;
    }
  } catch {
    void reader.cancel().catch(() => undefined);
    throw new ArchiveProblem(damaged);
  }
  if (at !== size || checksum(output) !== data.getUint32(n - 8, true)) throw new ArchiveProblem(damaged);
  return output.buffer;
}
export async function readTarData(request: TarRequest): Promise<TarData> {
  const type = streamType(request.name);
  if (!type || !["TAR","TAR.GZ","GZIP"].includes(type)) throw new ArchiveProblem("Choose a TAR, TGZ or gzip archive.");
  const limit = Math.min(maxTar, request.remaining);
  if (!Number.isSafeInteger(limit) || limit < 0) throw new ArchiveProblem(tooLarge);
  const bytes = type === "TAR" ? request.bytes : await gunzip(request.bytes, limit);
  if (bytes.byteLength > limit) throw new ArchiveProblem(tooLarge);
  if (type === "GZIP") {
    // Ignore the optional original filename in the untrusted gzip header.
    const filename = request.name.slice(0, -3) || "Contents";
    checkTarPath(filename);
    return { bytes, items: [{ filename, directory: false, offset: 0, size: bytes.byteLength }] };
  }
  return { bytes, items: tarIndex(new Uint8Array(bytes)) };
}
