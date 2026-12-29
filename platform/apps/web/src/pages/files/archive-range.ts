import { Reader } from "@zip.js/zip.js/index-native.js";
import { MiB } from "./formats";

export type ZipSource = {
  size: number;
  read: (offset: number, length: number, signal?: AbortSignal) => Promise<ArrayBuffer>;
};

export const maxPacked = 32 * MiB;
const requestSize = 2 * MiB;
const directoryLimit = 8 * MiB;
export class ZipReadError extends Error {}

/** ZIP offsets and lengths are untrusted, including the Zip64 directory
 * metadata. Bound seeks, single allocations and cumulative transfers
 * before requesting any bytes. Use the same pinned version for every read. */
export class ZipRanges extends Reader<number> {
  private transfer?: AbortSignal;
  private remaining = 2 * directoryLimit;
  private requests = 48;
  private mode: "listing" | "ready" | "extracting" | "closed" = "listing";
  constructor(
    private source: ZipSource,
    private signal?: AbortSignal,
  ) {
    super(source.size);
    if (!Number.isSafeInteger(source.size) || source.size < 22 || source.size > 5 * 1024 * MiB)
      throw new ZipReadError("Cannot open this archive size.");
    this.size = source.size;
  }

  listed() {
    if (this.mode === "listing") this.mode = "ready";
  }

  async extract<T>(work: () => Promise<T>, signal?: AbortSignal) {
    this.check();
    if (this.mode !== "ready") throw new ZipReadError("Finish the current read first.");
    signal?.throwIfAborted();
    this.mode = "extracting";
    this.transfer = signal;
    // Header, name, extra fields and optional descriptor are in addition
    // to the (separately limited) compressed and expanded member.
    this.remaining = maxPacked + MiB;
    this.requests = 96;
    try {
      const value = await work();
      this.check();
      return value;
    } finally {
      this.transfer = undefined;
      if (this.mode === "extracting") this.mode = "ready";
    }
  }

  stop() {
    this.mode = "closed";
  }

  private check() {
    this.signal?.throwIfAborted();
    this.transfer?.throwIfAborted();
    if (this.mode === "closed") throw new DOMException("Archive closed", "AbortError");
  }

  async readUint8Array(offset: number, length: number) {
    this.check();
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 0 ||
      offset > this.size ||
      length > this.size - offset
    )
      throw new ZipReadError("This archive refers to bytes outside the file.");
    const requests = Math.ceil(length / requestSize);
    if (this.mode === "ready" || length > directoryLimit || length > this.remaining || requests > this.requests)
      throw new ZipReadError(
        this.mode === "listing"
          ? "This ZIP directory is too large or complex to browse here. Download the original to open it."
          : "This entry is too large or complex to read here. Download the original to open it.",
      );
    this.remaining -= length;
    this.requests -= requests;
    const bytes = new Uint8Array(length);
    for (let pos = 0; pos < length; pos += requestSize) {
      this.check();
      const size = Math.min(requestSize, length - pos);
      const part = await this.source.read(offset + pos, size, this.transfer ?? this.signal);
      this.check();
      if (part.byteLength !== size)
        throw new ZipReadError("The server did not return the requested part of this ZIP. Try opening it again.");
      bytes.set(new Uint8Array(part), pos);
    }
    return bytes;
  }
}
