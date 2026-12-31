import type { FileEntry } from "@zip.js/zip.js/index-native.js";
import type { ReadMember } from "./import-stream";

/** Read exactly one ordinary file, with back pressure from each consumer.
 * A cancelled decoder may reject while the last network write is pending.
 * Drain it before retrying or releasing the multipart reservation. */
export function readZipEntry(entry: FileEntry): ReadMember {
  return async (signal, consume) => {
    signal.throwIfAborted();
    let pending: Promise<void> | undefined;
    let count = 0;
    const out = new WritableStream<Uint8Array>({
      write(chunk) {
        signal.throwIfAborted();
        if (chunk.byteLength > entry.uncompressedSize - count) throw new Error("Invalid ZIP length");
        count += chunk.byteLength;
        pending = consume(chunk);
        return pending;
      },
    });
    try {
      await entry.getData(out, { signal, checkCrc32: true, checkLocalFilename: true });
    } finally {
      await pending;
    }
    signal.throwIfAborted();
    if (count !== entry.uncompressedSize) throw new Error("Incomplete ZIP entry");
  };
}
