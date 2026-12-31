import { BlobReader, ZipReader } from "@zip.js/zip.js/index-native.js";
import { streamDigests, partBytes } from "./storage-digest";
import type { ReadMember } from "./import-stream";
import { MiB, isValidName } from "./formats";
import { savedPart } from "../../lib/transfer-folder";

export type InputEntry = {
  path: string;
  folder: boolean;
  bytes: number;
  issue?: string;
  open?: (signal: AbortSignal) => Promise<File>;
  stream?: ReadMember;
};
export type InputSet = { entries: InputEntry[]; close: () => Promise<void>; outside: number };
export const MAX_INPUTS = 2000;
export const MAX_TOTAL = 8 * 1024 ** 3;
export const zipMemberBytes = 640 * partBytes;
const maxNames = 2 * MiB;
const unsupported = "Choose a Google Takeout ZIP with a Drive directory or select the extracted Drive folder.";
const invalid = "This batch is too large. Choose up to 2,000 items and 8 GiB of extracted data.";
const blocked = /[\u202a-\u202e\u2066-\u2069\u200b\ufeff]/u;

export function pathIssue(path: string, folder = false) {
  const parts = path.split("/");
  if (parts.some(savedPart)) return "Saved download progress";

  if (parts.some((s) => !isValidName(s) || s !== s.trim() || blocked.test(s) || s.includes(":"))) return "Unsafe or ambiguous path";
  const extra = parts.length - (folder ? 30 : 31);
  if (extra > 0)
    return (
      "Path too deep. Choose Exported folder at least " + extra + (extra === 1 ? " level" : " levels") + " deeper in the extracted tree."
    );
  if (path.length > 2000) return "Path too long. Select a subfolder or shorten names to fit 2,000 characters.";
  if (parts.some((s) => /^(__MACOSX|\.DS_Store|desktop\.ini|Thumbs\.db)$/i.test(s))) return "System metadata";
  return "";
}
const mime: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  heic: "image/heic",
  gif: "image/gif",
  avif: "image/avif",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  pdf: "application/pdf",
  json: "application/json",
  zip: "application/zip",
  tsv: "text/tab-separated-values",
};
export function importType(name: string) {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return Object.hasOwn(mime, ext) ? mime[ext]! : "application/octet-stream";
}
// Reuse the same whole-file and multipart verification used in Files details.
export async function fileDigests(blob: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  return streamDigests(blob.stream(), blob.size, signal);
}

export async function fingerprint(blob: Blob, signal: AbortSignal) {
  return (await fileDigests(blob, signal)).source;
}

// No extraction to disk. Walk only the chosen Drive subtree in a Takeout
// archive. Process one entry at a time with an independent output bound.
export async function readExport(files: File[], mode: "archive" | "folder", signal: AbortSignal): Promise<InputSet> {
  const entries: InputEntry[] = [];
  const readers: ZipReader<Blob>[] = [];
  let names = 0,
    total = 0,
    outside = 0;
  const close = async () => {
    await Promise.allSettled(readers.splice(0).map((r) => r.close()));
  };
  function add(e: InputEntry) {
    const path = e.path.normalize("NFC");
    if (path.length > 4096) throw new Error("One pathname exceeds the import limit.");
    names += path.length;
    if (!e.issue) total += e.bytes;
    if (entries.length >= MAX_INPUTS || names > maxNames || total > MAX_TOTAL) throw new Error(invalid);
    entries.push({ ...e, path, issue: pathIssue(path, e.folder) || e.issue });
  }
  try {
    if (mode === "folder") {
      const selected = files[0]?.webkitRelativePath?.split("/")[0];
      if (!selected || !files.every((f) => f.webkitRelativePath.startsWith(selected + "/")))
        throw new Error("Select one exported folder at a time.");
      for (const file of files) {
        signal.throwIfAborted();
        let path = file.webkitRelativePath.slice(selected.length + 1);
        if (/^takeout$/i.test(selected)) {
          if (!/^Drive\//i.test(path)) {
            outside++;
            continue;
          }
          path = path.slice(6);
        }
        add({ path, folder: false, bytes: file.size, open: async () => file });
      }
    } else {
      if (files.length > 20) throw new Error("Select up to 20 independent Takeout ZIPs at once.");
      for (const file of files) {
        signal.throwIfAborted();
        const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false, checkCrc32: true, signal });
        readers.push(reader);
        let found = false;
        for await (const entry of reader.getEntriesGenerator()) {
          signal.throwIfAborted();
          const match = entry.filename.match(/^(?:Takeout\/)?Drive\/(.+)$/i);
          if (!match) {
            if (++outside > 50000) throw new Error(unsupported);
            continue;
          }
          found = true;
          const path = match[1]!.replace(/\/$/, "");
          const size = entry.uncompressedSize;
          const issue = entry.symlink
            ? "Symbolic link skipped"
            : entry.encrypted
              ? "Encrypted entry. Unlock your export first."
              : !Number.isSafeInteger(size) || size < 0
                ? "Invalid length"
                : size > zipMemberBytes
                  ? "Over the 5 GiB file limit."
                  : "";
          const bytes = Number.isSafeInteger(size) && size >= 0 ? size : 0;
          if (entry.directory || issue) {
            add({ path, folder: entry.directory, bytes, issue });
            continue;
          }
          if (bytes > partBytes) {
            // Keep a handle to the entry, not a decompressed Blob. Check
            // the CRC on every pass. Drain any pending network write on
            // cancellation before another attempt checks the upload.
            const stream: ReadMember = async (s, consume) => {
              s.throwIfAborted();
              let pending: Promise<void> | undefined;
              const out = new WritableStream<Uint8Array>({
                write(chunk) {
                  s.throwIfAborted();
                  pending = consume(chunk);
                  return pending;
                },
              });
              try {
                await entry.getData(out, { signal: s, checkCrc32: true });
              } finally {
                await pending;
              }
            };
            add({ path, folder: false, bytes, stream });
            continue;
          }
          add({
            path,
            folder: false,
            bytes,
            open: async (s) => {
              s.throwIfAborted();
              const buf = new Uint8Array(bytes);
              let done = 0;
              await entry.getData(
                new WritableStream<Uint8Array>({
                  write(chunk) {
                    s.throwIfAborted();
                    if (chunk.byteLength > bytes - done) throw new Error("Invalid ZIP length");
                    buf.set(chunk, done);
                    done += chunk.byteLength;
                  },
                }),
                { signal: s, checkCrc32: true },
              );
              if (done !== bytes) throw new Error("Incomplete entry");
              const name = path.split("/").at(-1)!;
              return new File([buf], name, { type: importType(name) });
            },
          });
        }
        if (!found) throw new Error(unsupported);
      }
    }
    if (!entries.length) throw new Error(unsupported);
    return { entries, close, outside };
  } catch (e) {
    await close();
    if (e instanceof Error && e.message === "Unsafe filename")
      throw new Error("Unsafe ZIP path. Check the export and choose a clean Drive folder.");
    throw e;
  }
}
