import { countFolders, type SourceEntry } from "./file-drop";

export type PathAdjustment = { from: string; to?: string };
type Plan = {
  levels: number;
  deepest: number;
  folders: number;
  changes: PathAdjustment[];
  fits: SourceEntry[];
  split?: SourceEntry[];
  splitFolders?: number;
};
const key = (name: string) => name.normalize("NFC").trim().toLowerCase();
function allocate(name: string, taken: Set<string>) {
  let next = name;
  for (let i = 2; taken.has(key(next)); i++) {
    const suffix = " (" + i + ")";
    // Preserve UTF-16 pairs even at the 255-code-unit name limit.
    next = name.slice(0, 255 - suffix.length).replace(/[\ud800-\udbff]$/u, "") + suffix;
  }
  taken.add(key(next));
  return next;
}
function display(s: SourceEntry) {
  return s.path.join("/") + "/" + (s.file?.name ?? "");
}

/** Construct an optional, local-only split before contacting the destination
 * with a single file name. Each deep branch gets its own root. Names already
 * in the local selection are reserved, and the server's collision check still
 * runs on the approved result. No source File or its path is mutated. */
export function folderPlan(sources: SourceEntry[], levels: number): Plan {
  const deepest = sources.reduce((n, s) => Math.max(n, s.path.length), 0);
  const folders = countFolders(sources);
  const fits = sources.filter((s) => s.path.length <= levels);
  const changes: PathAdjustment[] = [];
  const base = { folders, deepest, fits, changes, levels };
  if (fits.length === sources.length) return base;
  if (!levels) {
    for (const s of sources) if (s.path.length) changes.push({ from: display(s) });
    return base;
  }
  const taken = new Set(fits.map((s) => key(s.path[0] ?? s.file!.name)));
  const branch = new Map<string, string>();
  const split = sources.map((s) => {
    const start = s.path.length - levels;
    if (start <= 0) return s;
    const id = s.path.slice(0, start + 1).join("/");
    if (!branch.has(id)) branch.set(id, allocate(s.path[start]!, taken));
    const short = { ...s, path: [branch.get(id)!, ...s.path.slice(start + 1)] };
    changes.push({ from: display(s), to: display(short) });
    return short;
  });
  try {
    const splitFolders = countFolders(split);
    return { ...base, split, splitFolders };
  } catch {
    // Separate roots can exceed the directory budget even when the original
    // local tree fit. Keep the opportunity to import only paths that fit.
    return { ...base, changes: changes.map(({ from }) => ({ from })) };
  }
}
