import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
const fingerprint = async (blob: Blob, signal: AbortSignal) => (await import("./import-reader")).fingerprint(blob, signal);
/**
 * The operating system owns the saved document. This tab holds only a
 * handle to the file the user chose, never directory or background access.
 * Read the file again on request before offering a new revision.
 */
type SavePicker = (opts: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
  excludeAcceptAllOption: boolean;
}) => Promise<FileSystemFileHandle>;
const picker = () =>
  typeof window === "undefined" ? undefined : (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker?.bind(window);
const formats: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};
function extension(name: string) {
  const suffix = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase();
  return suffix && Object.hasOwn(formats, suffix) ? suffix : undefined;
}
export function desktopEditingAvailable(name: string) {
  return Boolean(extension(name) && picker() && window.isSecureContext);
}
export class DesktopIssue extends Error {}
export type DesktopFile = {
  name: string;
  size: number;
  savedAt: number;
  digest: string;
  handle: FileSystemFileHandle;
};
export function requestDesktopFile(name: string) {
  const choose = picker();
  const kind = extension(name);
  if (!choose || !kind) throw new DesktopIssue("Use Download and check in the edited file manually in this browser.");
  return choose({
    suggestedName: name,
    excludeAcceptAllOption: true,
    types: [{ description: kind.toUpperCase() + " file", accept: { [formats[kind]!]: ["." + kind] } }],
  });
}
async function emptyTarget(handle: FileSystemFileHandle, kind: string) {
  if (extension(handle.name) !== kind || /[\u202a-\u202e\u2066-\u2069\u200b\ufeff]/u.test(handle.name))
    throw new DesktopIssue("Choose a new file with the same extension.");
  if ((await handle.getFile()).size !== 0) throw new DesktopIssue("Choose a new name. Files won’t overwrite an existing document.");
}
export async function saveDesktopFile(
  handle: FileSystemFileHandle,
  name: string,
  size: number,
  authorize: () => Promise<ReadableStream<Uint8Array>>,
  signal: AbortSignal,
  progress: (bytes: number) => void,
): Promise<DesktopFile> {
  const kind = extension(name);
  if (!kind) throw new DesktopIssue("Choose a supported document.");
  await emptyTarget(handle, kind);
  signal.throwIfAborted();
  const body = await authorize();
  const hash = sha256.create();
  let digest: string;
  let writer: FileSystemWritableFileStream | undefined;
  const reader = body.getReader();
  try {
    signal.throwIfAborted();
    await emptyTarget(handle, kind);
    writer = await handle.createWritable();
    let received = 0;
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      if (received + value.byteLength > size) throw new DesktopIssue("The download size changed. No changes were saved.");
      hash.update(value);
      await writer.write(value as Uint8Array<ArrayBuffer>);
      received += value.byteLength;
      progress(received);
    }
    if (received !== size) throw new DesktopIssue("The download stopped early. Try again.");
    signal.throwIfAborted();
    // Check again before committing the staged bytes.
    await emptyTarget(handle, kind);
    signal.throwIfAborted();
    digest = bytesToHex(hash.digest());
    await writer.close();
    writer = undefined;
  } catch (error) {
    await reader.cancel().catch(() => {});
    await writer?.abort().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
    hash.destroy();
  }
  const saved = await handle.getFile();
  if (saved.size !== size || (await fingerprint(saved, signal)) !== digest)
    throw new DesktopIssue("The saved file already changed. Check it on your computer.");
  return { handle, name: saved.name, savedAt: saved.lastModified, size, digest };
}
export async function localChanges(target: DesktopFile, signal: AbortSignal) {
  const doc = await target.handle.getFile();
  signal.throwIfAborted();
  if (doc.name !== target.name) throw new DesktopIssue("The file moved or changed names. Choose the edited document manually.");
  if (!doc.size && target.size) throw new DesktopIssue("The local file is empty. Finish saving and try again.");
  if (doc.size === target.size && (await fingerprint(doc, signal)) === target.digest) return null;
  return doc;
}
