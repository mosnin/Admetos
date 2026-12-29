import { describe, expect, it, vi } from "vitest";
import { PdfParts, PdfSizeError, pdfChunk } from "../src/pages/files/pdf-parts";
import { MiB } from "../src/pages/files/formats";

const ready = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const fixture = (read: (a: number, n: number, s: AbortSignal) => Promise<ArrayBuffer> = async (_, n) => new ArrayBuffer(n)) => {
  const failed = vi.fn(),
    delivered = vi.fn(),
    fetch = vi.fn(read);
  const q = new PdfParts({ size: 96 * MiB, failed, read: fetch }, delivered);
  return { q, failed, delivered, fetch };
};
describe("PDF page access", () => {
  it("splits a larger contiguous group, honors an odd tail and keeps offsets absolute", async () => {
    const { q, delivered, failed, fetch } = fixture(async (a, n) => new Uint8Array(n).fill(1 + Math.floor(a / MiB)).buffer);
    q.request(91 * MiB, 95 * MiB + 77);
    await ready();
    expect(fetch.mock.calls.map(([a, n]) => [a, n])).toEqual([
      [91 * MiB, 2 * MiB],
      [93 * MiB, 2 * MiB],
      [95 * MiB, 77],
    ]);
    expect(failed).not.toHaveBeenCalled();
    const [begin, bytes] = delivered.mock.calls[0]!;
    expect(begin).toBe(91 * MiB);
    expect([bytes[0], bytes[2 * MiB], bytes.at(-1), bytes.length]).toEqual([92, 94, 96, 4 * MiB + 77]);
  });
  it("keeps two ranges in flight, drops the queue and both responses on close", async () => {
    let signals: AbortSignal[] = [];
    const { q, delivered, failed } = fixture(async (_, n, s) => {
      signals.push(s);
      return new ArrayBuffer(n);
    });
    for (let i = 0; i < 6; i++) q.request(i * pdfChunk, (i + 1) * pdfChunk);
    expect(signals).toHaveLength(2);
    q.abort();
    await ready();
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(delivered).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  });
  it("never sends a truncated response to the worker and reports a failed grant once", async () => {
    for (const bad of [
      async () => new ArrayBuffer(1),
      async () => {
        throw new Error("Withdrawn");
      },
    ]) {
      const { q, delivered, failed, fetch } = fixture(bad);
      for (let i = 0; i < 8; i++) q.request(i * pdfChunk, (i + 1) * pdfChunk);
      await ready();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(delivered).not.toHaveBeenCalled();
      expect(failed).toHaveBeenCalledTimes(1);
      q.request(0, 4);
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });
  it("bounds offsets and both per-request and aggregate work before allocating bytes", () => {
    for (const [a, b] of [
      [0, 0],
      [2, 1],
      [-1, 1],
      [0, 96 * MiB + 1],
      [96 * MiB - 1, 96 * MiB + 1],
      [0, 16 * MiB + 1],
      [NaN, 10],
      [0, 1.5],
    ] as const) {
      const { q, failed, fetch } = fixture();
      q.request(a, b);
      expect(failed.mock.calls[0]?.[0]).toBeInstanceOf(PdfSizeError);
      expect(fetch).not.toHaveBeenCalled();
    }
    const stalled = () => new Promise<ArrayBuffer>(() => {});
    for (const count of [true, false]) {
      const { q, failed } = fixture(stalled);
      for (let i = 0; i < 500; i++) q.request(0, count ? 1 : MiB);
      expect(failed).toHaveBeenCalledTimes(1);
    }
  });
});
