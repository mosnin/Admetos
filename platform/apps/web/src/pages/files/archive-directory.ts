import { entryIssue, type BrowsableArchive as Archive } from "./archive";
import { streamType } from "./archive-path";
import { format, limits } from "./formats";

export type Sort = "name" | "reverse" | "largest" | "smallest";
export interface Place {
  at: string;
  query: string;
  page: number;
  sort: Sort;
}
export const top: Place = { at: "", query: "", page: 0, sort: "name" };
export const nestedLimit = 2;
export const pageSize = 100;
const fold = (value: string) => value.normalize("NFC").toLocaleLowerCase();
export const leaf = (path: string) => path.replace(/\/$/, "").split("/").at(-1)!;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Only directory metadata is used. Never unpack members to search them. */
export function archiveDirectory(archive: Archive, place: Place, depth: number) {
  const { at, sort } = place;
  const query = fold(place.query.trim());
  const paths = new Set<string>();
  for (const path of archive.entries.keys()) {
    if (path === at || !path.startsWith(at)) continue;
    const relative = path.slice(at.length);
    const slash = relative.indexOf("/");
    if (query) {
      if (fold(relative).includes(query)) paths.add(path);
      // Directories are optional in ZIP. Include matching virtual folders.
      let start = 0;
      for (let i = 0; i < 31; i++) {
        const end = relative.indexOf("/", start);
        if (end < 0) break;
        if (fold(relative.slice(start, end)).includes(query)) paths.add(at + relative.slice(0, end + 1));
        start = end + 1;
      }
    } else paths.add(slash < 0 ? path : at + relative.slice(0, slash + 1));
  }
  const entries = Array.from(paths, (path) => {
    const name = leaf(path),
      entry = archive.entries.get(path);
    const folder = path.endsWith("/");
    const type = format({ name, kind: folder ? "folder" : "other" });
    const nested = type.reader === "zip";
    const size = folder ? 0 : (entry?.uncompressedSize ?? 0);
    const issue = entryIssue(path, entry, archive.duplicates);
    const cap = limits[type.reader];
    const why = folder
      ? undefined
      : nested && depth >= nestedLimit
        ? "Nested " + (streamType(name) ?? "ZIP") + " limit reached"
        : type.reader === "download"
          ? "No preview"
          : cap && size > cap
            ? "Too large to preview"
            : undefined;
    return { path, name, relative: path.slice(at.length), folder, type, size, nested, issue, why, canPreview: !folder && !issue && !why };
  });
  return entries.sort((a, b) => {
    const group = Number(b.folder) - Number(a.folder);
    if (group) return group;
    if (a.size !== b.size && (sort === "smallest" || sort === "largest")) return (a.size - b.size) * (sort === "largest" ? -1 : 1);
    return collator.compare(a.relative, b.relative) * (sort === "reverse" ? -1 : 1);
  });
}
export type EntryRow = ReturnType<typeof archiveDirectory>[number];
