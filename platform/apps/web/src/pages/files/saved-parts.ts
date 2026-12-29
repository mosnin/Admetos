import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import type { FilesReplies } from "@admetos/contracts";
import { downloadFolder, savedPart, ProgressProblem } from "../../lib/transfer-folder";
import { partBytes } from "./storage-digest";

type Receipt = FilesReplies["verifyBytes"];
const nameOf = (index: number) => "part-" + String(index + 1).padStart(4, "0") + ".admetos-part";
const invalid = "Progress is unavailable for this version. Check your access or download without a progress folder.";
const folderError = "Can’t use this progress folder. Check permission and free space, or download without it.";
const hex = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const hash = async (value: Uint8Array<ArrayBuffer> | ArrayBuffer) =>
  bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", value)));

/** Explicit device export. No handle, key, filename or list of completed
 * parts is stored by the app. A fresh authorization provides a key and the
 * ordered hashes for one person and version. Only exact paths are read. */
export class SavedParts {
  private constructor(
    private readonly dir: FileSystemDirectoryHandle,
    private readonly key: CryptoKey,
    private readonly hashes: string[],
  ) {}

  static async open(receipt: Receipt, parent: FileSystemDirectoryHandle, destination: FileSystemFileHandle, signal: AbortSignal) {
    const { progressId, progressKey, parts, bytes, storage } = receipt;
    const count = Math.ceil(bytes / partBytes);
    if (
      !progressId ||
      !/^[a-f0-9]{16}$/.test(progressId) ||
      !hex(progressKey) ||
      count < 2 ||
      count > 640 ||
      !Array.isArray(parts) ||
      parts.length !== count ||
      !parts.every(hex)
    )
      throw new ProgressProblem(invalid);
    const ordered = new Uint8Array(count * 32);
    parts.forEach((value, i) => ordered.set(hexToBytes(value), i * 32));
    if ((await hash(ordered)) !== storage || (await hash(new TextEncoder().encode(progressKey))).slice(0, 16) !== progressId)
      throw new ProgressProblem(invalid);
    const name = downloadFolder(progressId);
    if (parent.name !== name && savedPart(parent.name))
      throw new ProgressProblem("This folder belongs to a different download. Choose its parent folder instead.");
    const raw = new Uint8Array(hexToBytes(progressKey));
    try {
      const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
      signal.throwIfAborted();
      const dir = parent.name === name ? parent : await parent.getDirectoryHandle(name, { create: true });
      if (dir.name !== name || (await dir.resolve(destination)) !== null)
        throw new ProgressProblem("Save the finished copy outside the folder for encrypted parts.");
      return new SavedParts(dir, key, parts);
    } catch (e) {
      signal.throwIfAborted();
      if (e instanceof ProgressProblem) throw e;
      throw new ProgressProblem(folderError);
    } finally {
      raw.fill(0);
    }
  }

  private options(index: number, iv: Uint8Array<ArrayBuffer>) {
    return {
      name: "AES-GCM",
      iv,
      tagLength: 128,
      additionalData: new TextEncoder().encode(JSON.stringify(["files.download.part.v1", index, this.hashes[index]])),
    };
  }

  /** undefined means missing. null means occupied, invalid or unreadable.
   * Either way fetch the exact range again, and never rewrite a collision. */
  async read(index: number, length: number, signal: AbortSignal): Promise<ArrayBuffer | null | undefined> {
    const name = nameOf(index);
    try {
      const handle = await this.dir.getFileHandle(name);
      const file = await handle.getFile();
      if (file.name !== name || file.size !== 12 + length + 16) return null;
      signal.throwIfAborted();
      const packet = new Uint8Array(await file.arrayBuffer());
      if (packet.length !== file.size) return null;
      const block = await crypto.subtle.decrypt(this.options(index, packet.subarray(0, 12)), this.key, packet.subarray(12));
      if (block.byteLength !== length || (await hash(block)) !== this.hashes[index]) return null;
      return block;
    } catch (e) {
      signal.throwIfAborted();
      if (e instanceof DOMException && e.name === "NotFoundError") return;
      if (e instanceof DOMException && e.name === "NotAllowedError") throw new ProgressProblem(folderError);
      return null;
    }
  }

  async keep(index: number, data: ArrayBuffer, digest: ArrayBuffer, signal: AbortSignal) {
    if (this.hashes[index] !== bytesToHex(new Uint8Array(digest)))
      throw new ProgressProblem("This part didn’t match its upload record. Check the version before trying again.");
    const name = nameOf(index);
    let writer: FileSystemWritableFileStream | undefined;
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt(this.options(index, iv), this.key, data);
      signal.throwIfAborted();
      const handle = await this.dir.getFileHandle(name, { create: true });
      const before = await handle.getFile();
      if (before.name !== name || before.size !== 0) return false;
      writer = await handle.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions);
      await writer.write(iv);
      await writer.write(encrypted);
      const after = await handle.getFile();
      signal.throwIfAborted();
      if (after.size !== 0 || before.lastModified !== after.lastModified) return false;
      await writer.close();
      writer = undefined;
      return true;
    } catch {
      signal.throwIfAborted();
      throw new ProgressProblem(folderError);
    } finally {
      await writer?.abort().catch(() => {});
    }
  }
}
