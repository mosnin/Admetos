import type { DropApproval, FolderTransferReview } from "@admetos/contracts";
import { checkSources, type SourceEntry, type SourceFile } from "./file-drop";

export type TreeSlots = {
  readonly folders: ReadonlyMap<string, number>;
  readonly files: WeakMap<File, number>;
};
export type FolderManifest = {
  fingerprint: string;
  root: string;
  bytes: number;
  slots: TreeSlots;
  sources: SourceEntry[];
  files: SourceFile[];
  empty: number[];
};

/** An independent tree has exactly one top folder. Split/renamed paths
 * within a tree need a different review, as do mixed file selections. */
export function folderRoot(sources: SourceEntry[], max = Infinity) {
  const root = sources[0]?.path[0];
  if (!root || !sources.some((s) => s.file)) return;
  if (
    sources.some(
      (s) =>
        s.path[0] !== root ||
        s.path.some((n) => n.trim() !== n) ||
        (s.file && (s.file.type === "application/x-age" || s.file.size > max || s.file.name.trim() !== s.file.name)),
    )
  )
    return;
  return root;
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), (n) => n.toString(16).padStart(2, "0")).join("");
const hash = async (bytes: Uint8Array<ArrayBuffer>) => hex(await crypto.subtle.digest("SHA-256", bytes));

/** Only one salted fingerprint leaves the device. A cheap sample detects
 * common accidental substitutions even with equal names, sizes and times.
 * It never replaces the verification of every previously saved part. */
export async function folderManifest(
  sources: SourceEntry[],
  salt: string,
  options: { originalRoot?: string; destinationRoot?: string; signal?: AbortSignal; progress?: (count: number) => void } = {},
): Promise<FolderManifest> {
  checkSources(sources);
  const root = folderRoot(sources);
  if (!root) throw Error("Choose the original folder.");
  const directories = new Set<string>();
  const names = new Set<string>();
  const files: { name: string; source: SourceFile }[] = [];
  const target = options.destinationRoot ?? root;
  const entries: SourceEntry[] = [];
  let bytes = 0;
  for (const source of sources) {
    const path = [target, ...source.path.slice(1)];
    const entry = { ...source, path };
    entries.push(entry);
    for (let i = 1; i <= path.length; i++) directories.add(path.slice(0, i).join("/"));
    const name = path.join("/") + (entry.file ? "/" + entry.file.name : "");
    if (names.has(name)) throw Error("There are repeated paths in this folder.");
    names.add(name);
    if (entry.file) {
      bytes += entry.file.size;
      files.push({ name, source: { file: entry.file, path } });
    }
  }
  if (directories.size > 2000 || files.some(({ name }) => directories.has(name)))
    throw Error("Check the folder paths and number of folders.");
  const sorted = [...directories].sort(compare);
  files.sort((a, b) => compare(a.name, b.name));
  const slots: TreeSlots = {
    folders: new Map(sorted.map((folder, i) => [folder, i])),
    files: new WeakMap(files.map((entry, i) => [entry.source.file, i])),
  };
  if (new Set(files.map((f) => f.source.file)).size !== files.length) throw Error("Choose the folder once.");
  // Read bounded slices, even for multi-gigabyte media. Preserve sorted order
  // across OS directory enumeration and across devices.
  const sampled: unknown[] = [];
  for (let offset = 0; offset < files.length; offset += 6) {
    options.signal?.throwIfAborted();
    const group = files.slice(offset, offset + 6);
    const values = await Promise.all(
      group.map(async ({ name, source: { file } }) => {
        const sample = file.size <= 8192 ? file : new Blob([file.slice(0, 4096), file.slice(-4096)]);
        return [name, file.size, file.lastModified, await hash(new Uint8Array(await sample.arrayBuffer()))];
      }),
    );
    sampled.push(...values);
    options.progress?.(sampled.length);
  }
  options.signal?.throwIfAborted();
  const data = ["admetos.folder.v1", salt, options.originalRoot ?? root, sorted, sampled];
  return {
    fingerprint: await hash(new TextEncoder().encode(JSON.stringify(data))),
    root: target,
    bytes,
    slots,
    empty: entries
      .filter((s) => !s.file)
      .map((s) => slots.folders.get(s.path.join("/"))!)
      .sort((a, b) => a - b),
    sources: entries,
    files: files.map((entry) => entry.source),
  };
}

export function entryApproval(drop: DropApproval | undefined, slot: number | undefined) {
  if (!drop?.tree) return drop;
  if (slot === undefined) throw Error("The entry is outside this folder upload.");
  return { ...drop, tree: { ...drop.tree, slot } };
}

export function remainingFolder(manifest: FolderManifest, review: FolderTransferReview) {
  const saved = new Set(review.folders);
  const started = new Map(review.files.map((s) => [s.slot, s]));
  const missing = manifest.sources.filter((s) =>
    s.file ? !started.has(manifest.slots.files.get(s.file)!) : !saved.has(manifest.slots.folders.get(s.path.join("/"))!),
  );
  const pending = review.files.flatMap((s) => {
    if (s.state !== "reserved" || !s.transfer) return [];
    const source = manifest.files[s.slot],
      t = s.transfer;
    if (!source || source.file.size !== t.bytes || source.file.name !== t.name || t.busy || !t.review || !t.destination)
      throw Error("Check the original files and the saved parts.");
    return [{ source, transfer: t }];
  });
  return {
    missing,
    pending,
    freshBytes: missing.reduce((n, s) => n + (s.file?.size ?? 0), 0),
    received: pending.reduce((n, r) => n + r.transfer.receivedBytes, 0),
    unsent: pending.reduce((n, r) => n + r.transfer.bytes - r.transfer.receivedBytes, 0),
    saved: review.files.filter((s) => s.state === "saved").length,
    skipped: review.files.filter((s) => s.state === "discarded" || s.state === "unavailable").length,
  };
}
