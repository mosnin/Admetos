import { Reader, type CreateReadableOptions } from "@zip.js/zip.js/index-native.js";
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
  private stream?: { packed: number };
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

  async extract<T>(work: () => Promise<T>, signal?: AbortSignal, streamBytes?: number) {
    this.check();
    if (this.mode !== "ready") throw new ZipReadError("Finish the current read first.");
    signal?.throwIfAborted();
    if (streamBytes !== undefined && (!Number.isSafeInteger(streamBytes) || streamBytes <= 0 || streamBytes > this.size))
      throw new ZipReadError("Invalid ZIP entry length.");
    this.mode = "extracting";
    this.transfer = signal;
    this.stream = streamBytes === undefined ? undefined : { packed: streamBytes };
    // Header, name, extra fields and optional descriptor are in addition
    // to the (separately limited) compressed and expanded member.
    this.remaining = (streamBytes ?? maxPacked) + MiB;
    this.requests = streamBytes ? Math.ceil(streamBytes / directoryLimit) + 16 : 96;
    try {
      const value = await work();
      this.check();
      return value;
    } finally {
      this.transfer = undefined;
      this.stream = undefined;
      if (this.mode === "extracting") this.mode = "ready";
    }
  }

  // Single-entry transfers get one checked range at a time. Feed the inflater
  // only small pieces, even for large reads, so its expansion stays bounded.
  // The central directory and ordinary in-memory previews retain their own
  // much smaller aggregate transfer budgets.
  override createReadable(options: CreateReadableOptions = {}) {
    const job = this.stream;
    if (!job) return super.createReadable(options);
    const { offset = 0, size } = options;
    if (size !== job.packed || !Number.isSafeInteger(offset) || offset < 0 || offset > this.size - size)
      throw new ZipReadError("Invalid ZIP data range.");
    let block = new Uint8Array(0),
      position = 0,
      sent = 0;
    return new ReadableStream<Uint8Array>({
      pull: async (out) => {
        this.check();
        if (this.stream !== job) throw new ZipReadError("This transfer ended.");
        if (position === block.length) {
          block = await this.readUint8Array(offset + sent, Math.min(directoryLimit, size - sent));
          if (this.stream !== job) throw new ZipReadError("This transfer ended.");
          position = 0;
        }
        const piece = block.subarray(position, position + 64 * 1024);
        sent += piece.length;
        position += piece.length;
        out.enqueue(piece);
        if (sent === size) out.close();
      },
    });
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
    const slice = this.stream === undefined ? requestSize : directoryLimit;
    const requests = Math.ceil(length / slice);
    if (this.mode === "ready" || length > directoryLimit || length > this.remaining || requests > this.requests)
      throw new ZipReadError(
        this.mode === "listing"
          ? "This ZIP directory is too large or complex to browse here. Download the original to open it."
          : "This entry is too large or complex to read here. Download the original to open it.",
      );
    this.remaining -= length;
    this.requests -= requests;
    const bytes = new Uint8Array(length);
    for (let pos = 0; pos < length; pos += slice) {
      this.check();
      const size = Math.min(slice, length - pos);
      const part = await this.source.read(offset + pos, size, this.transfer ?? this.signal);
      this.check();
      if (part.byteLength !== size)
        throw new ZipReadError("The server did not return the requested part of this ZIP. Try opening it again.");
      bytes.set(new Uint8Array(part), pos);
    }
    return bytes;
  }
}
