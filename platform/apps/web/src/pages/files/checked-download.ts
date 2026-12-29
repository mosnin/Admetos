import type { FilesReplies } from "@admetos/contracts";
import { launcherName, portableDeviceName, privateDeviceName } from "@admetos/sdk/files";
import { type AdmetosClient, ClientError, type FilesActor } from "../../client/port";

type Receipt = FilesReplies["verifyBytes"];
type DownloadTarget = { id: string; name: string; versionId: string };
type Picker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
export type CopyProgress = {
  phase: "receiving" | "paused" | "interrupted" | "committing" | "checking";
  bytes: number;
};
export class CopyProblem extends Error {}
export class CopyDenied extends CopyProblem {}

// The user can still use their normal Download action for other originals.
// Keep the device writer limited to ordinary, portable data files.
const types = new Set(
  (
    "pdf doc docx odt rtf pages xls xlsx ods numbers csv tsv ppt pptx odp key epub " +
    "txt md log json ndjson ipynb xml yaml yml " +
    "png jpg jpeg tif tiff gif heif heic webp avif bmp psd raw dng " +
    "aac mp3 m4a wav flac ogg opus mp4 webm mov m4v mkv avi mpeg mpg " +
    "zip gz tar tgz rar 7z bz2 xz zst age bin eml"
  ).split(" "),
);
function extension(name: string) {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase();
  if (!ext || !types.has(ext) || !portableDeviceName(name) || launcherName(name) || privateDeviceName(name)) return;
  return ext;
}
export function copyPicker(name: string) {
  if (typeof window === "undefined" || !window.isSecureContext || !extension(name)) return;
  const picker = (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker;
  return picker?.bind(window);
}

const accessLost = "This version or your access changed. Reopen Files and check access before saving.";
const notEmpty = "Choose a new file with the same extension. Files won’t replace an existing copy.";
const changed = "The bytes don’t match the upload record. No file content was saved. Keep your original and check the version.";
const committed = "A copy was saved, but its final check could not finish. Use Choose local copy to verify it.";
async function empty(handle: FileSystemFileHandle, original: string) {
  if (!extension(original) || extension(original) !== extension(handle.name)) throw new CopyProblem(notEmpty);
  const file = await handle.getFile();
  if (file.name !== handle.name || file.size !== 0) throw new CopyProblem(notEmpty);
  return file.lastModified;
}

const canRetry = (e: unknown) =>
  e instanceof TypeError ||
  (e instanceof ClientError &&
    (e.code === "offline" || (e.code === "unavailable" && (!e.status || e.status >= 500 || e.status === 408 || e.status === 429))));

/** The browser stages writes until close. Keep the only writer and resume
 * position in this tab. Never close on a partial read or on loss of access. */
export class CheckedDownload {
  private lifetime = new AbortController();
  private request?: AbortController;
  private wake?: () => void;
  private paused?: "paused" | "interrupted";
  private offset = 0;
  private started = false;
  private final = false;
  private recheck = true;

  constructor(private readonly report: (state: CopyProgress) => void) {}

  private notify(phase: CopyProgress["phase"], bytes = this.offset) {
    if (!this.lifetime.signal.aborted) this.report({ phase, bytes });
  }
  cancel() {
    this.lifetime.abort();
    this.request?.abort();
    this.wake?.();
  }
  pause(reason: "paused" | "interrupted" = "paused") {
    if (this.paused || this.final || this.lifetime.signal.aborted) return;
    this.recheck = true;
    this.paused = reason;
    this.request?.abort();
    this.notify(reason);
  }
  resume() {
    if (!this.paused || this.lifetime.signal.aborted) return;
    this.paused = undefined;
    this.notify("receiving");
    this.wake?.();
  }
  private async ready() {
    const signal = this.lifetime.signal;
    signal.throwIfAborted();
    if (this.paused) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
    }
    signal.throwIfAborted();
  }

  async save(
    client: Pick<AdmetosClient, "files" | "driveRead">,
    actor: FilesActor,
    target: DownloadTarget,
    info: Receipt,
    handle: FileSystemFileHandle,
  ) {
    if (this.started) throw new CopyProblem("Choose a new download.");
    this.started = true;
    const { partBytes, streamDigests } = await import("./storage-digest");
    const { bytes, version, storage } = info;
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      bytes > 5 * 1024 ** 3 ||
      info.partBytes !== partBytes ||
      !/^[a-f0-9]{64}$/.test(storage) ||
      target.versionId !== version
    )
      throw new CopyDenied(accessLost);
    const signal = this.lifetime.signal;
    const verify = async (request: AbortSignal) => {
      const now = await client.files({ op: "verifyBytes", id: target.id, version, actor }, request);
      if (
        now.version !== version ||
        now.number !== info.number ||
        now.storage !== storage ||
        now.partBytes !== partBytes ||
        now.bytes !== bytes
      )
        throw new CopyDenied(accessLost);
      return now;
    };

    let writer: FileSystemWritableFileStream | undefined;
    let saved = false;
    // Only the ordered 32-byte part digests survive across requests.
    const parts = new Uint8Array(Math.max(1, Math.ceil(bytes / partBytes)) * 32);
    try {
      signal.throwIfAborted();
      const stamp = await empty(handle, target.name);
      signal.throwIfAborted();
      writer = await handle.createWritable({ mode: "exclusive" } as FileSystemCreateWritableOptions);
      while (this.offset < bytes || this.recheck) {
        await this.ready();
        if (this.paused) continue;
        const pending = (this.request = new AbortController());
        const length = Math.min(partBytes, bytes - this.offset);
        let buffer: ArrayBuffer;
        try {
          if (this.recheck) {
            await verify(pending.signal);
            pending.signal.throwIfAborted();
            this.recheck = false;
          }
          if (!length) break;
          this.notify("receiving");
          buffer = await client.driveRead(target.id, {
            version,
            download: true,
            offline: true,
            actor,
            signal: pending.signal,
            limit: length,
            range: { offset: this.offset, length, total: bytes },
          });
          pending.signal.throwIfAborted();
          if (buffer.byteLength !== length) throw new CopyProblem(changed);
        } catch (e) {
          signal.throwIfAborted();
          if (pending.signal.aborted) continue;
          if (canRetry(e)) {
            this.pause("interrupted");
            continue;
          }
          if (e instanceof CopyProblem) throw e;
          throw new CopyDenied(accessLost);
        } finally {
          this.request = undefined;
        }
        const digest = await crypto.subtle.digest("SHA-256", buffer);
        signal.throwIfAborted();
        await writer.write(buffer);
        parts.set(new Uint8Array(digest), Math.floor(this.offset / partBytes) * 32);
        this.offset += length;
        this.notify(this.paused ?? "receiving");
      }
      const finalDigest =
        bytes <= partBytes
          ? bytes
            ? parts
            : new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array()))
          : new Uint8Array(await crypto.subtle.digest("SHA-256", parts));
      if (Array.from(finalDigest, (b) => b.toString(16).padStart(2, "0")).join("") !== storage) throw new CopyProblem(changed);
      // A pause, including a quick pause and resume while the check is
      // in flight, invalidates the decision to publish the staged bytes.
      for (;;) {
        await this.ready();
        if (this.paused) continue;
        const pending = (this.request = new AbortController());
        try {
          await verify(pending.signal);
        } catch (e) {
          signal.throwIfAborted();
          if (pending.signal.aborted) continue;
          if (canRetry(e)) {
            this.pause("interrupted");
            continue;
          }
          throw new CopyDenied(accessLost);
        }
        if (stamp !== (await empty(handle, target.name))) throw new CopyProblem(notEmpty);
        if (!pending.signal.aborted) break;
      }
      this.request = undefined;
      signal.throwIfAborted();
      this.final = true;
      this.notify("committing");
      await writer.close();
      saved = true;
      writer = undefined;
      signal.throwIfAborted();
      this.notify("checking", 0);
      const file = await handle.getFile();
      if (file.name !== handle.name || file.size !== bytes) throw new CopyProblem(committed);
      const result = await streamDigests(file.stream(), bytes, signal, (n) => this.notify("checking", n));
      if (result.storage !== storage) throw new CopyProblem("The file on this device has changed. Check it before use.");
      const receipt = await verify(signal);
      signal.throwIfAborted();
      return { source: result.source, receipt };
    } catch (error) {
      await writer?.abort().catch(() => {});
      signal.throwIfAborted();
      if (error instanceof CopyProblem) throw error;
      throw new CopyProblem(saved ? committed : "Couldn’t save to this location. Check free space and permission, then choose a new file.");
    } finally {
      parts.fill(0);
      this.final = true;
    }
  }
}
