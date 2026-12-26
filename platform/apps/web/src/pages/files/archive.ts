import { Uint8ArrayReader, ZipReader, type Entry } from "@zip.js/zip.js/index-native.js";
import { MiB, isValidName } from "./formats";

const ENTRY_LIMIT = 10_000;
export const memberLimit = 24 * MiB;
export function safePath(path: string) {
  const parts = path.replace(/\/$/, "").split("/");
  return parts.length <= 31 && parts.every((p) => isValidName(p) && !p.includes(":"));
}

/** Names are a directory listing only. Opening a ZIP never extracts its members.
 * Refuse unsafe paths, encrypted members and oversized output on individual reads. */
export async function openArchive(bytes: ArrayBuffer, signal?: AbortSignal) {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)), {
    useWebWorkers: false,
    checkCrc32: true,
    signal,
  });
  const entries = new Map<string, Entry>();
  try {
    let nameBytes = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      signal?.throwIfAborted();
      nameBytes += entry.filename.length;
      if (entries.size >= ENTRY_LIMIT || nameBytes > MiB || entries.has(entry.filename)) throw new Error("Invalid or oversized archive directory");
      entries.set(entry.filename, entry);
    }
  } catch (error) {
    await reader.close();
    throw error;
  }
  const read = async (name: string, limit = memberLimit) => {
    const entry = entries.get(name);
    if (
      !entry ||
      entry.directory ||
      entry.encrypted ||
      !safePath(name) ||
      entry.uncompressedSize > limit ||
      !Number.isSafeInteger(entry.uncompressedSize) ||
      entry.uncompressedSize < 0
    )
      throw new Error("Member unavailable");
    const result = new Uint8Array(entry.uncompressedSize);
    let position = 0;
    await entry.getData(
      new WritableStream<Uint8Array>({
        write(chunk) {
          signal?.throwIfAborted();
          if (position + chunk.byteLength > result.byteLength) throw new Error("Archive size mismatch");
          result.set(chunk, position);
          position += chunk.byteLength;
        },
      }),
      { signal },
    );
    if (position !== result.length) throw new Error("Archive size mismatch");
    return result;
  };
  return { entries, read, close: () => reader.close() };
}
export type Archive = Awaited<ReturnType<typeof openArchive>>;
