import { describe, expect, it, vi } from "vitest";
import { partBytes, streamDigests } from "../src/pages/files/storage-digest";

const hash = async (bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const hex = (bytes: Uint8Array) => Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
function stream(b: Uint8Array, stride: number) {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (at >= b.length) return c.close();
      c.enqueue(b.subarray(at, at + stride));
      at += stride;
    },
  });
}

describe("Files byte comparison", () => {
  it.each([0, 3, partBytes, partBytes + 1, 2 * partBytes, 2 * partBytes + 179])(
    "matches Web Crypto for %i bytes split independently of upload parts",
    async (size) => {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i += 4093) bytes[i] = (i % 199) + 1;
      const direct = hex(await hash(bytes));
      const digests = new Uint8Array(Math.ceil(size / partBytes) * 32);
      for (let at = 0; at < size; at += partBytes) digests.set(await hash(bytes.slice(at, at + partBytes)), (at / partBytes) * 32);
      const expected = size > partBytes ? hex(await hash(digests)) : direct;
      const progress = vi.fn();
      const got = await streamDigests(stream(bytes, 103103), size, new AbortController().signal, progress);
      expect(got).toEqual({ source: direct, storage: expected });
      expect(progress).toHaveBeenLastCalledWith(size);
    },
    15000,
  );
  it("refuses shortened, expanded, and unbounded reads", async () => {
    for (const size of [4, 8, -1, NaN, Infinity]) {
      const s = stream(new Uint8Array(7), 4);
      await expect(streamDigests(s, size, new AbortController().signal)).rejects.toThrow();
      expect(s.locked).toBe(false);
    }
  });
  it("cancels an unfinished read, even during a pause from storage", async () => {
    const stop = vi.fn();
    const s = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(20));
      },
      cancel: stop,
    });
    const c = new AbortController();
    const pending = streamDigests(s, 21, c.signal);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    c.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(s.locked).toBe(false);
  });
});
