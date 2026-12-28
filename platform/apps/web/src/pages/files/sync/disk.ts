import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { fileDigests } from "../import-reader";
import { MiB } from "../formats";
import { canonical, excluded, folders, leaf, limit, looksBinary, pathError, type Node } from "./plan";
type Picker = { showDirectoryPicker?: (o: { mode: "readwrite" | "read" }) => Promise<FileSystemDirectoryHandle> };
type Dir = FileSystemDirectoryHandle & { values: () => AsyncIterable<FileSystemFileHandle | FileSystemDirectoryHandle> };
export const supported = () => window.isSecureContext && typeof (window as Picker).showDirectoryPicker === "function";
export function pickFolder(readOnly: boolean) {
  return (window as Picker).showDirectoryPicker!({ mode: readOnly ? "read" : "readwrite" });
}
const part = 8 * MiB;
// Follow the storage service's multipart digest without ever collecting
// a whole file or depending on the browser's stream chunk boundaries.
export class Digest {
  private current = sha256.create();
  private parts = sha256.create();
  private sent = 0;
  private n = 0;
  constructor(private bytes: number) {}
  push(bytes: Uint8Array) {
    this.sent += bytes.length;
    if (this.sent > this.bytes) throw Error("Unexpected file size.");
    let offset = 0;
    while (offset < bytes.length) {
      const take = Math.min(part - this.n, bytes.length - offset);
      this.current.update(bytes.subarray(offset, offset + take));
      this.n += take;
      offset += take;
      if (this.n === part && this.bytes > part) {
        this.parts.update(this.current.digest());
        this.current = sha256.create();
        this.n = 0;
      }
    }
  }
  finish() {
    if (this.sent !== this.bytes) throw Error("The transfer ended early.");
    if (this.bytes <= part) return bytesToHex(this.current.digest());
    if (this.n) this.parts.update(this.current.digest());
    return bytesToHex(this.parts.digest());
  }
  clear() {
    this.current.destroy();
    this.parts.destroy();
  }
}

export const recovery = "Admetos recovery";
export const isExcluded = (name: string, rules: string[]) => canonical(name) === canonical(recovery) || excluded(name, rules);
export async function scanDisk(dir: FileSystemDirectoryHandle, rules: string[], signal: AbortSignal, tell: (s: string) => void) {
  const nodes: Node[] = [];
  let skipped = 0,
    bytes = 0,
    seen = 0;
  async function visit(base: string, root: FileSystemDirectoryHandle) {
    for await (const item of (root as Dir).values()) {
      signal.throwIfAborted();
      if (++seen > limit.entries * 4) throw Error("Choose a smaller folder with fewer excluded entries.");
      if (isExcluded(item.name, rules)) {
        skipped++;
        continue;
      }
      if (nodes.length >= limit.entries) throw Error("Choose a folder with up to 2,000 files and subfolders.");
      const path = base + item.name,
        folder = item.kind === "directory";
      const n: Node = { path, folder, updated: 0, hash: "", bytes: 0 };
      nodes.push(n);
      const issue = pathError(path);
      if (issue) {
        n.issue = issue;
        continue;
      }
      if (item.kind === "directory") {
        await visit(path + "/", item);
        continue;
      }
      tell("Checking " + path);
      const f = await item.getFile();
      n.updated = f.lastModified;
      n.bytes = f.size;
      if (f.size > limit.files) {
        n.issue = "Over the sync file limit";
        continue;
      }
      bytes += f.size;
      if (bytes > limit.bytes) throw Error("Choose a smaller folder or exclude some items. Sync checks up to 8 GiB at a time.");
      n.hash = (await fileDigests(f, signal)).storage;
      n.suspicious = looksBinary(path, new Uint8Array(await f.slice(0, 4096).arrayBuffer()));
    }
  }
  await visit("", dir);
  return { nodes, skipped };
}

function pathChanged() {
  return Error("A local file changed after review. Compare the folders again.");
}
async function findFile(dir: FileSystemDirectoryHandle, name: string) {
  try {
    return await dir.getFileHandle(name);
  } catch (e) {
    if ((e as Error).name === "NotFoundError") return null;
    throw e;
  }
}
export async function folder(dir: FileSystemDirectoryHandle, parts: string[], signal: AbortSignal, create = false) {
  let handle = dir;
  for (const part of parts) {
    signal.throwIfAborted();
    if (pathError(part) || part.includes("/")) throw pathChanged();
    handle = await handle.getDirectoryHandle(part, { create });
    if (handle.name !== part) throw pathChanged();
  }
  return handle;
}
export async function localFile(dir: FileSystemDirectoryHandle, source: Node, signal: AbortSignal) {
  const parent = await folder(dir, folders(source.path), signal);
  const handle = await parent.getFileHandle(leaf(source.path));
  return verify(handle, source, signal);
}
async function verify(handle: FileSystemFileHandle, source: Node, signal: AbortSignal) {
  const file = await handle.getFile();
  if (
    handle.name !== leaf(source.path) ||
    file.size !== source.bytes ||
    file.lastModified !== source.updated ||
    (await fileDigests(file, signal)).storage !== source.hash
  )
    throw pathChanged();
  signal.throwIfAborted();
  return file;
}

// The browser stages writes until close. Verify both the incoming stream and
// any existing file again before committing. No operation removes a user file.
export async function writeDisk(
  dir: FileSystemDirectoryHandle,
  path: string,
  source: Node,
  open: () => Promise<ReadableStream<Uint8Array>>,
  signal: AbortSignal,
  confirm: () => Promise<void>,
  progress: (n: number) => void,
  existing?: Node,
) {
  if (pathError(path) || (existing && existing.path !== path)) throw pathChanged();
  signal.throwIfAborted();
  const dest = await folder(dir, folders(path), signal, true);
  const name = leaf(path);
  const before = await findFile(dest, name);
  if (before ? !existing : !!existing) throw pathChanged();
  if (existing && before) await verify(before, existing, signal);
  const target = before ?? (await dest.getFileHandle(name, { create: true }));
  const initial = await target.getFile();
  if (initial.name !== name || (!before && initial.size !== 0)) throw pathChanged();
  let pending: FileSystemWritableFileStream | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const digest = new Digest(source.bytes);
  let sent = 0;
  try {
    pending = await target.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions);
    signal.throwIfAborted();
    reader = (await open()).getReader();
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      signal.throwIfAborted();
      digest.push(chunk.value);
      await pending.write(chunk.value as Uint8Array<ArrayBuffer>);
      sent += chunk.value.byteLength;
      progress(sent);
    }
    if (digest.finish() !== source.hash) throw Error("The file contents did not match. Compare again.");
    if (existing) await verify(target, existing, signal);
    await confirm();
    signal.throwIfAborted();
    const last = await target.getFile();
    if (last.size !== initial.size || last.lastModified !== initial.lastModified || !(await target.isSameEntry(await dest.getFileHandle(name))))
      throw pathChanged();
    signal.throwIfAborted();
    await pending.close();
    pending = undefined;
  } catch (e) {
    await reader?.cancel().catch(() => {});
    await pending?.abort().catch(() => {});
    // Drop only an untouched empty file created by this request.
    if (!before) {
      try {
        const empty = await target.getFile();
        if (!empty.size && initial.lastModified === empty.lastModified && (await target.isSameEntry(await dest.getFileHandle(name))))
          await dest.removeEntry(name);
      } catch {
        /* Some providers can leave an empty placeholder after a failed write. */
      }
    }
    throw e;
  } finally {
    reader?.releaseLock();
    digest.clear();
  }
}
