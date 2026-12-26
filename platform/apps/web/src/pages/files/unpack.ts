import { type SourceEntry, checkSources } from "../../lib/file-drop";
import { memberLimit, safePath, type Archive } from "./archive";
import { isValidName, MiB } from "./formats";

export interface ArchiveDestination {
  label: string;
  save: (contents: SourceEntry[]) => void;
}
export interface UnpackPlan {
  folder: string;
  files: string[];
  empty: string[];
  bytes: number;
}
const tooLarge =
  "Extract up to 100 files, 200 folders and 64 MiB at once. Each file can be up to 24 MiB. Save smaller items individually or download the ZIP.";

/** Validate the whole directory before inflating any bytes or making folders.
 * An archive cannot silently skip entries, flatten paths or combine names
 * that resolve to the same destination after the server trims them. */
export function planUnpack(archive: Pick<Archive, "entries">, name: string): UnpackPlan {
  const base = name.replace(/\.zip$/i, "").trim();
  const folder = isValidName(base) ? base : "Extracted files";
  const files = new Set<string>();
  const folders = new Set<string>();
  const filled = new Set<string>();
  let bytes = 0;
  for (const entry of archive.entries.values()) {
    const path = entry.filename;
    const parts = path.replace(/\/$/, "").split("/");
    if (!safePath(path) || parts.some((part) => part !== part.trim()) || (entry.directory && parts.length >= 31))
      throw new Error("This ZIP contains an unsupported file path. Save individual items instead.");
    if (entry.encrypted) throw new Error("Download this ZIP to open encrypted files.");
    const levels = parts.length - (entry.directory ? 0 : 1);
    for (let n = 1; n <= levels; n++) {
      const dir = parts.slice(0, n).join("/");
      folders.add(dir);
      if (n < parts.length) filled.add(dir);
    }
    if (!entry.directory) {
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || entry.uncompressedSize > memberLimit)
        throw new Error(tooLarge);
      files.add(path);
      bytes += entry.uncompressedSize;
    }
    if (files.size > 100 || folders.size > 200 || bytes > 64 * MiB) throw new Error(tooLarge);
  }
  for (const path of files) if (folders.has(path)) throw new Error("A file and a folder use the same path. Save individual items instead.");
  return { folder, files: [...files], empty: [...folders].filter((path) => !filled.has(path)), bytes };
}

export async function unpack(archive: Archive, plan: UnpackPlan, progress: (count: number) => void): Promise<SourceEntry[]> {
  const entries: SourceEntry[] = plan.empty.map((path) => ({ path: [plan.folder, ...path.split("/")] }));
  let ready = 0;
  for (const path of plan.files) {
    const parts = path.split("/");
    const filename = parts.pop()!;
    const data = await archive.read(path);
    entries.push({ path: [plan.folder, ...parts], file: new File([data], filename, { type: "application/octet-stream" }) });
    progress(++ready);
  }
  checkSources(entries);
  return entries;
}
