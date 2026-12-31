import { type SourceEntry, checkSources } from "../../lib/file-drop";
import { maxPacked } from "./archive-range";
import { memberLimit, safePath, supportedEntry, type BrowsableArchive as Archive } from "./archive";
import { isValidName, MiB } from "./formats";

export interface ArchiveDestination {
  member?: import("./archive-stream").MemberTarget;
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
  "Extract up to 100 files, 200 folders and 64 MiB at once. Each file can be up to 24 MiB. Save smaller items individually or download the archive.";

/** Validate the whole directory before inflating any bytes or making folders.
 * An archive cannot silently skip entries, flatten paths or combine names
 * that resolve to the same destination after the server trims them. */
export function planUnpack(
  archive: Pick<Archive, "entries"> & Partial<Pick<Archive, "duplicates">>,
  name: string,
  selected?: ReadonlySet<string>,
): UnpackPlan {
  const base = name.replace(/\.(zip|tar\.(?:gz|bz2|xz)|tar|tgz|tbz2?|txz|gz|7z|rar|xz|bz2|eml)$/i, "").trim();
  const folder = isValidName(base) ? base : "Extracted files";
  const files = new Set<string>();
  const folders = new Set<string>();
  const filled = new Set<string>();
  let bytes = 0,
    packed = 0;
  for (const entry of archive.entries.values()) {
    const path = entry.filename;
    if (selected && !selected.has(path)) {
      let match = false;
      for (let index = path.indexOf("/"), depth = 0; index >= 0 && depth < 31; index = path.indexOf("/", index + 1), depth++) {
        if (selected.has(path.slice(0, index + 1))) {
          match = true;
          break;
        }
      }
      if (!match) continue;
    }
    if (archive.duplicates?.has(path)) throw new Error("Multiple entries use the same path. Select unambiguous items to extract.");
    if (entry.blocked) {
      const link = entry.blocked === "Symbolic link" || entry.blocked === "Hard link";
      if (link || entry.blocked === "Special file")
        throw new Error(entry.blocked + " in selection. Select regular files and folders to extract.");
      throw new Error(entry.blocked + ". Select other files and folders to extract.");
    }
    if (entry.symlink) throw new Error("This selection contains a symbolic link. Select regular files and folders instead.");
    if (!entry.directory && !supportedEntry(entry))
      throw new Error("This selection uses unsupported compression. Select other items or download the original ZIP.");
    const parts = path.replace(/\/$/, "").split("/");
    if (!safePath(path) || parts.some((part) => part !== part.trim()) || (entry.directory && parts.length >= 31))
      throw new Error("This archive contains an unsupported file path. Save individual items instead.");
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
      const compressed = entry.compressedSize ?? entry.uncompressedSize;
      if (!Number.isSafeInteger(compressed) || compressed < 0 || compressed > maxPacked || (packed += compressed) > 80 * MiB)
        throw new Error("The compressed data in this selection exceeds the reading limit. Select fewer items or download the archive.");
      files.add(path);
      bytes += entry.uncompressedSize;
    }
    if (files.size > 100 || folders.size > 200 || bytes > 64 * MiB) throw new Error(tooLarge);
  }
  for (const path of files) if (folders.has(path)) throw new Error("A file and a folder use the same path. Save individual items instead.");
  if (!files.size && !folders.size) throw new Error("Select at least one file or folder.");
  return { folder, files: [...files], empty: [...folders].filter((path) => !filled.has(path)), bytes };
}

export async function unpack(
  archive: Archive,
  plan: UnpackPlan,
  progress: (count: number) => void,
  signal?: AbortSignal,
): Promise<SourceEntry[]> {
  const entries: SourceEntry[] = plan.empty.map((path) => ({ path: [plan.folder, ...path.split("/")] }));
  let ready = 0;
  for (const path of plan.files) {
    const parts = path.split("/");
    const filename = parts.pop()!;
    signal?.throwIfAborted();
    const data = await archive.read(path, undefined, signal);
    signal?.throwIfAborted();
    entries.push({ path: [plan.folder, ...parts], file: new File([data], filename, { type: "application/octet-stream" }) });
    progress(++ready);
  }
  checkSources(entries);
  return entries;
}
