import {
  ERR_UNSAFE_FILENAME,
  ERR_ENCRYPTED_CENTRAL_DIRECTORY,
  Uint8ArrayReader,
  ZipReader,
  getSupportedCompressionMethods,
  type Entry,
} from "@zip.js/zip.js/index-native.js";
import { MiB } from "./formats";
import { ArchiveProblem, safePath } from "./archive-path";
export { safePath } from "./archive-path";
import { ZipRanges, ZipReadError, maxPacked, type ZipSource } from "./archive-range";
import { savedPart } from "../../lib/transfer-folder";
import { readZipEntry } from "./zip-stream";
import type { ReadMember } from "./import-stream";

const ENTRY_LIMIT = 10_000;
export const memberLimit = 24 * MiB;
export function archiveNotice(error: unknown) {
  if (error instanceof ZipReadError || error instanceof ArchiveProblem) return error.message;
  if (!(error instanceof Error)) return;
  if (error.message === ERR_UNSAFE_FILENAME)
    return "This ZIP contains an unsafe path. Files blocked browsing and extraction to keep files inside the chosen folder.";
  if (error.message === ERR_ENCRYPTED_CENTRAL_DIRECTORY)
    return "This ZIP directory is encrypted. Download it to open with a compatible app.";
  if (error.message === "Invalid or oversized archive directory")
    return "This ZIP exceeds the directory limit of 10,000 entries or 1,048,576 characters in names.";
}
const methods = new Set(
  getSupportedCompressionMethods()
    .filter((m) => m.decompression)
    .map((m) => m.compressionMethod),
);
export type ListedEntry = Pick<
  Entry,
  "filename" | "directory" | "compressedSize" | "uncompressedSize" | "compressionMethod" | "encrypted" | "symlink"
> & {
  blocked?: string;
};
export const supportedEntry = (entry: ListedEntry) => entry.compressionMethod === undefined || methods.has(entry.compressionMethod);
function unsafeEntry(path: string, entry?: ListedEntry, duplicates?: ReadonlySet<string>) {
  if (duplicates?.has(path)) return "Duplicate path";
  if (!safePath(path)) return "Unsupported path";
  if (!entry) return;
  if (entry.blocked) return entry.blocked;
  if (entry.symlink) return "Symbolic link";
  if (entry.encrypted) return "Encrypted";
  if (entry.directory) return;
  if (!supportedEntry(entry)) return "Unsupported compression";
  if (
    !Number.isSafeInteger(entry.uncompressedSize) ||
    entry.uncompressedSize < 0 ||
    !Number.isSafeInteger(entry.compressedSize) ||
    entry.compressedSize < 0
  )
    return "Invalid size";
}
export function entryIssue(path: string, entry?: ListedEntry, duplicates?: ReadonlySet<string>) {
  const issue = unsafeEntry(path, entry, duplicates);
  if (issue || !entry || entry.directory) return issue;
  if (entry.uncompressedSize > memberLimit || entry.compressedSize > maxPacked) return "Download the ZIP to extract";
}

// Streaming is only offered for a single regular stored or deflated ZIP
// member, never for individual reads made by a document parser. Retain a
// separate expansion limit even if there is plenty of space in the account.
export function transferableMember(path: string, entry?: ListedEntry, duplicates?: ReadonlySet<string>) {
  if (!entry || entry.filename !== path || entry.directory || unsafeEntry(path, entry, duplicates)) return false;
  const { uncompressedSize: size, compressedSize: packed, compressionMethod: method } = entry;
  if (size <= memberLimit || size > 5 * 1024 * MiB || packed <= 0 || packed > 5 * 1024 * MiB || size > 256 * packed) return false;
  if (method !== 8 && (method !== 0 || size !== packed)) return false;
  return !path.split("/").some((p) => p !== p.trim() || savedPart(p) || /[\u200b\ufeff]/u.test(p));
}
/** Names are a directory listing only. Opening a ZIP never extracts its members.
 * Refuse unsafe paths, encrypted members and oversized output on individual reads. */
export async function openArchive(bytes: ArrayBuffer, signal?: AbortSignal, options?: { browse: boolean }) {
  return inspect(new Uint8ArrayReader(new Uint8Array(bytes)), signal, options?.browse);
}

export async function openRangedArchive(source: ZipSource, signal?: AbortSignal) {
  return inspect(new ZipRanges(source, signal), signal, true);
}

async function inspect(source: Uint8ArrayReader | ZipRanges, signal?: AbortSignal, browse = false) {
  const remote = source instanceof ZipRanges ? source : undefined;
  const reader = new ZipReader(source, {
    useWebWorkers: false,
    checkCrc32: true,
    ...(remote ? { checkLocalFilename: true, maxAppendedDataSize: 65535 } : {}),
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
        if (!browse) throw new Error("Duplicate ZIP path");
        duplicates.add(entry.filename);
        continue;
      }
      entries.set(entry.filename, entry);
    }
  } catch (error) {
    remote?.stop();
    await reader.close();
    throw error;
  }
  remote?.listed();
  const inflate = async (name: string, limit = memberLimit, request = signal) => {
    request?.throwIfAborted();
    signal?.throwIfAborted();
    const entry = entries.get(name);
    if (
      !entry ||
      duplicates.has(name) ||
      entry.symlink ||
      entry.directory ||
      entry.encrypted ||
      !Number.isSafeInteger(entry.compressedSize) ||
      entry.compressedSize < 0 ||
      (browse && (entry.compressedSize > maxPacked || entry.uncompressedSize > memberLimit)) ||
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
          request?.throwIfAborted();
          if (position + chunk.byteLength > result.byteLength) throw new Error("Archive size mismatch");
          result.set(chunk, position);
          position += chunk.byteLength;
        },
      }),
      { signal: request },
    );
    request?.throwIfAborted();
    if (position !== result.length) throw new Error("Archive size mismatch");
    return result;
  };
  const stream =
    (name: string): ReadMember =>
    async (task, consume) => {
      const entry = entries.get(name);
      if (!browse || !entry || entry.directory || !transferableMember(name, entry, duplicates))
        throw new ZipReadError("Member unavailable.");
      const request = signal && AbortSignal.any ? AbortSignal.any([task, signal]) : task;
      request.throwIfAborted();
      signal?.throwIfAborted();
      const run = () => readZipEntry(entry)(request, consume);
      if (remote) await remote.extract(run, request, entry.compressedSize);
      else await run();
      signal?.throwIfAborted();
    };
  return {
    entries,
    duplicates,
    ranged: !!remote,
    ...(browse ? { stream } : {}),
    read: (name: string, limit?: number, task?: AbortSignal) => {
      const request = signal && task && AbortSignal.any ? AbortSignal.any([task, signal]) : (task ?? signal);
      const run = () => inflate(name, limit, request);
      return remote ? remote.extract(run, request) : run();
    },
    close: () => {
      remote?.stop();
      return reader.close();
    },
  };
}
export type Archive = Awaited<ReturnType<typeof openArchive>>;

// Structured document readers still require the concrete ZIP API. The
// archive browser only needs a listing and bounded member reads.
export type BrowsableArchive = Omit<Archive, "entries"> & {
  entries: ReadonlyMap<string, ListedEntry>;
  label?: "ZIP" | NonNullable<ReturnType<typeof import("./archive-path").streamType>> | "Attachments";
  retained?: number;
};
