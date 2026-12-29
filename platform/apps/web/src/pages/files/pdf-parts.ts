import { MiB } from "./formats";

export const pdfChunk = MiB / 4;
const piece = 2 * MiB;
const largestSegment = 16 * MiB;
export type PdfSource = {
  size: number;
  read: (offset: number, length: number, signal: AbortSignal) => Promise<ArrayBuffer>;
  failed: (error: unknown) => void;
};
export class PdfSizeError extends Error {}

type Range = { begin: number; end: number };

/** PDF.js groups adjacent chunks in one request. The worker uses offsets
 * from the document, so validate every group before allocating, and cap
 * both the number of outstanding requests and the lifetime byte budget.
 * Responses are transferred once to the worker. No second document cache. */
export class PdfParts {
  private scope = new AbortController();
  private pending: Range[] = [];
  private active = 0;
  private requested = 0;
  private calls = 0;

  constructor(
    private source: PdfSource,
    private deliver: (begin: number, bytes: Uint8Array) => void,
  ) {}
  abort() {
    this.scope.abort();
    this.pending.length = 0;
  }

  private reject(error: unknown) {
    if (this.scope.signal.aborted) return;
    this.abort();
    this.source.failed(error);
  }

  request(begin: number, end: number) {
    if (this.scope.signal.aborted) return;
    const { size } = this.source;
    const length = end - begin;
    if (
      !Number.isSafeInteger(begin) ||
      !Number.isSafeInteger(end) ||
      begin < 0 ||
      end > size ||
      length <= 0 ||
      length > largestSegment ||
      this.requested + length > size + 4 * MiB ||
      this.calls + 1 > Math.ceil(size / pdfChunk) + 32
    )
      return this.reject(new PdfSizeError());
    this.calls++;
    this.requested += length;
    this.pending.push({ begin, end });
    this.pump();
  }

  private pump() {
    while (this.active < 2 && this.pending.length && !this.scope.signal.aborted) {
      const next = this.pending.shift()!;
      this.active++;
      void this.send(next)
        .catch((error) => this.reject(error))
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  private async send({ begin, end }: Range) {
    const { signal } = this.scope;
    const out = new Uint8Array(end - begin);
    for (let offset = begin; offset < end; offset += piece) {
      const length = Math.min(piece, end - offset);
      signal.throwIfAborted();
      const bytes = await this.source.read(offset, length, signal);
      signal.throwIfAborted();
      if (bytes.byteLength !== length) throw new Error("Incomplete PDF segment");
      out.set(new Uint8Array(bytes), offset - begin);
    }
    this.deliver(begin, out);
  }
}
