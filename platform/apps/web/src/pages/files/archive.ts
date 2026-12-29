import { ERR_UNSAFE_FILENAME, ERR_ENCRYPTED_CENTRAL_DIRECTORY, Uint8ArrayReader, ZipReader, getSupportedCompressionMethods, type Entry } from "@zip.js/zip.js/index-native.js";
import { MiB, isValidName } from "./formats";

const ENTRY_LIMIT = 10_000;
export const memberLimit = 24 * MiB;
export function archiveNotice(error:unknown){
  if(!(error instanceof Error))return;
  if(error.message===ERR_UNSAFE_FILENAME)return "This ZIP contains an unsafe path. Files blocked browsing and extraction to keep files inside the chosen folder.";
  if(error.message===ERR_ENCRYPTED_CENTRAL_DIRECTORY)return "This ZIP directory is encrypted. Download it to open with a compatible app.";
  if(error.message==="Invalid or oversized archive directory")return "This ZIP exceeds the directory limit of 10,000 entries or 1,048,576 characters in names.";
}
const methods = new Set(
  getSupportedCompressionMethods()
    .filter((m) => m.decompression)
    .map((m) => m.compressionMethod),
);
export const supportedEntry = (entry: Entry) => entry.compressionMethod === undefined || methods.has(entry.compressionMethod);
export function entryIssue(path: string, entry?: Entry, duplicates?: ReadonlySet<string>) {
  if (duplicates?.has(path)) return "Duplicate path";
  if (!safePath(path)) return "Unsupported path";
  if (!entry) return;
  if (entry.symlink) return "Symbolic link";
  if (entry.encrypted) return "Encrypted";
  if (entry.directory) return;
  if (!supportedEntry(entry)) return "Unsupported compression";
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) return "Invalid size";
  if (entry.uncompressedSize > memberLimit) return "Download the ZIP to extract";
}
export function safePath(path: string) {
  const parts = path.replace(/\/$/, "").split("/");
  return parts.length <= 31 && !/[\u202a-\u202e\u2066-\u2069]/u.test(path) && parts.every((p) => isValidName(p) && !p.includes(":"));
}

/** Names are a directory listing only. Opening a ZIP never extracts its members.
 * Refuse unsafe paths, encrypted members and oversized output on individual reads. */
export async function openArchive(bytes: ArrayBuffer, signal?: AbortSignal, options?: { browse: boolean }) {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)), {
    useWebWorkers: false,
    checkCrc32: true,
    signal,
  });
  const entries = new Map<string, Entry>();
  const duplicates = new Set<string>();
  try {
    let nameBytes = 0,
      count = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      signal?.throwIfAborted();
      nameBytes += entry.filename.length;
      if (++count > ENTRY_LIMIT || nameBytes > MiB) throw new Error("Invalid or oversized archive directory");
      if (entries.has(entry.filename)) {
        // Browsing can show a conflict but must never choose which bytes
        // to read. Structured documents require a unique part directory.
        if (!options?.browse) throw new Error("Duplicate ZIP path");
        duplicates.add(entry.filename);
        continue;
      }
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
      duplicates.has(name) ||
      entry.symlink ||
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
  return { entries, duplicates, read, close: () => reader.close() };
}
export type Archive = Awaited<ReturnType<typeof openArchive>>;
