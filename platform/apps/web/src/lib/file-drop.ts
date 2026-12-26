import { isValidName } from "./file-format";

export interface SourceFile {
  file: File;
  /** Directory names relative to the selected destination. */
  path: string[];
}
/** A directory-only entry creates the entire path without uploading a fake zero-byte object. */
export type SourceEntry = SourceFile | { file?: undefined; path: string[] };
export const batchLimit = 2000;
export const sourceFiles = (files: File[]): SourceFile[] =>
  files.map((file) => ({
    file,
    path: file.webkitRelativePath?.split("/").slice(0, -1) ?? [],
  }));

export function checkSources(sources: SourceEntry[]) {
  if (sources.length > batchLimit) throw new Error("Choose up to 2,000 files and empty folders at a time.");
  const invalid = sources.find(
    (source) => source.path.length > 31 || !source.path.every(isValidName) || (source.file ? !isValidName(source.file.name) : !source.path.length),
  );
  if (invalid)
    throw new Error("Check the name and folder depth of " + (invalid.file?.name ?? invalid.path.at(-1) ?? "that folder") + " before uploading.");
}

/** readEntries is paged in Chromium. Capture entries before leaving the drop
 * event and drain each reader completely, preserving every path component. */
export async function droppedFiles(data: DataTransfer): Promise<SourceEntry[]> {
  const items = Array.from(data.items).filter((item) => item.kind === "file");
  const roots = items.map((item) => item.webkitGetAsEntry?.());
  if (!roots.length || roots.some((entry) => !entry)) return sourceFiles([...data.files]);
  const out: SourceEntry[] = [];
  let directories = 0;
  async function walk(entry: FileSystemEntry, path: string[]) {
    if (path.length > 31) throw new Error("This folder is nested too deeply.");
    if (out.length >= batchLimit) throw new Error("Choose up to 2,000 files and empty folders at a time.");
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      out.push({ file, path });
    } else if (entry.isDirectory) {
      if (++directories > batchLimit) throw new Error("Choose up to 2,000 folders at a time.");
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const nested = [...path, entry.name];
      let empty = true;
      for (;;) {
        const children = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!children.length) break;
        empty = false;
        for (const child of children) await walk(child, nested);
      }
      if (empty) out.push({ path: nested });
    }
  }
  for (const root of roots) await walk(root!, []);
  if (!out.length) throw new Error("This drop did not contain readable files or folders.");
  return out;
}
