import { type BrowsableArchive, type ListedEntry, memberLimit, openArchive } from "./archive";
import { ArchiveProblem, maxArchiveMemory, safePath, streamLimit, streamType } from "./archive-path";
import type { TarData, TarRequest } from "./tar-data";
import TarWorker from "./tar.worker?worker";

function inspect(request: TarRequest, signal?: AbortSignal) {
  return new Promise<TarData>((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new TarWorker();
    const timer = setTimeout(() => finish(undefined, "Opening the archive took too long. Try a smaller file."), 18000);
    const stop = () => finish(undefined, "Reading stopped.");
    function finish(result?: TarData, error?: string) {
      clearTimeout(timer);
      worker.terminate();
      signal?.removeEventListener("abort", stop);
      if (result) resolve(result);
      else reject(new ArchiveProblem(error ?? "Couldn’t open this archive. Download to open with a compatible app."));
    }
    signal?.addEventListener("abort", stop, { once: true });
    worker.onerror = worker.onmessageerror = () => finish();
    worker.onmessage = ({ data }) => finish(data.result, data.error);
    // Clone the input. The offline reader can still own the original.
    try {
      worker.postMessage(request);
    } catch {
      finish();
    }
  });
}
export function tarListing(data: TarData, label: NonNullable<BrowsableArchive["label"]>, signal?: AbortSignal): BrowsableArchive {
  const entries = new Map<string, ListedEntry>();
  const duplicates = new Set<string>(),
    positions = new Map<string, number>();
  let storage: ArrayBuffer | undefined = data.bytes;
  const retained = storage.byteLength;
  for (const item of data.items) {
    const { filename, directory, offset, size, issue } = item;
    if (entries.has(filename)) {
      duplicates.add(filename);
      continue;
    }
    if (
      !safePath(filename) ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(size) ||
      offset < 0 ||
      size < 0 ||
      offset + size > retained
    )
      throw new ArchiveProblem("This archive contains an invalid entry.");
    positions.set(filename, offset);
    entries.set(filename, {
      filename,
      directory,
      compressedSize: size,
      uncompressedSize: size,
      compressionMethod: 0,
      encrypted: false,
      symlink: issue === "Symbolic link",
      blocked: issue ?? (size > memberLimit ? "Download the " + label + " to extract" : undefined),
    });
  }
  return {
    label,
    entries,
    duplicates,
    retained,
    ranged: false,
    async read(name, limit = memberLimit, task) {
      signal?.throwIfAborted();
      task?.throwIfAborted();
      const entry = entries.get(name),
        start = positions.get(name);
      if (
        !storage ||
        !entry ||
        start === undefined ||
        entry.blocked ||
        entry.directory ||
        duplicates.has(name) ||
        !Number.isSafeInteger(limit) ||
        entry.uncompressedSize > Math.min(memberLimit, limit)
      )
        throw new ArchiveProblem("Member unavailable");
      // Never expose the underlying archive buffer to another decoder.
      return new Uint8Array(storage.slice(start, start + entry.uncompressedSize));
    },
    async close() {
      storage = undefined;
      entries.clear();
      positions.clear();
      duplicates.clear();
    },
  };
}

export async function browseArchive(name: string, bytes: ArrayBuffer, signal?: AbortSignal, retained = 0): Promise<BrowsableArchive> {
  signal?.throwIfAborted();
  const remaining = maxArchiveMemory - retained;
  const label = streamType(name);
  if (!label) {
    if (bytes.byteLength > remaining) throw new ArchiveProblem("Nested archives exceed the 96 MiB preview limit.");
    return { ...(await openArchive(bytes, signal, { browse: true })), label: "ZIP", retained: bytes.byteLength };
  }
  if (bytes.byteLength > streamLimit(name)!) throw new ArchiveProblem("This archive exceeds the preview limit. Download to open.");
  const result = await inspect({ bytes, name, remaining }, signal);
  signal?.throwIfAborted();
  return tarListing(result, label, signal);
}
