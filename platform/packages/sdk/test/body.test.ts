import { describe, expect, it, vi } from "vitest";
import { readBodyBytes, readBodyJson } from "../src/body.js";

const encode = (text: string) => new TextEncoder().encode(text);
const invalid = { ok: false, error: "invalid" };
const oversized = { ok: false, error: "too_large" };

function source(chunks: Uint8Array<ArrayBuffer>[], declared?: string, cancel = vi.fn()) {
  const headers = new Headers();
  if (declared !== undefined) headers.set("content-length", declared);
  let reads = 0;
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      pull(controller) {
        const chunk = chunks[reads++];
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  return { headers, body, cancel, reads: () => reads };
}

describe("bounded Worker request bodies", () => {
  it("refuses an oversized declaration without reading any part of the stream", async () => {
    const input = source([encode("small")], "10000");
    expect(await readBodyBytes(input, 100)).toEqual(oversized);
    expect(input.reads()).toBe(0);
    expect(input.cancel).toHaveBeenCalledOnce();
    expect(input.body.locked).toBe(false);
  });

  it.each(["-1", "1e2", "3.0", "4, 4", ""])("rejects malformed Content-Length %j", async (header) => {
    const input = source([encode("123")], header);
    expect(await readBodyBytes(input, 1024)).toEqual(invalid);
    expect(input.reads()).toBe(0);
  });

  it("stops an unknown-length transfer at the first overflowing chunk, even if cancellation fails", async () => {
    const cancel = vi.fn(async () => {
      throw Error("late response");
    });
    const input = source([encode("1234"), encode("5"), encode("unread")], undefined, cancel);
    expect(await readBodyBytes(input, 4)).toEqual(oversized);
    expect(input.reads()).toBe(2);
    expect(cancel).toHaveBeenCalledOnce();
    expect(input.body.locked).toBe(false);
  });

  it("rejects a body that ends before or extends beyond its declared length", async () => {
    const long = source([encode("ab"), encode("cd"), encode("ef")], "3");
    expect(await readBodyBytes(long, 10)).toEqual(invalid);
    expect(long.reads()).toBe(2);
    expect(long.cancel).toHaveBeenCalledOnce();
    expect(await readBodyBytes(source([encode("ab")], "3"), 3)).toEqual(invalid);
    expect(await readBodyBytes({ body: null, headers: new Headers({ "content-length": "1" }) }, 1)).toEqual(invalid);
  });

  it("copies exact bytes across uneven chunks and omits unused capacity", async () => {
    const bytes = Uint8Array.from({ length: 32787 }, (_, i) => i % 251);
    const chunks = [bytes.subarray(0, 1), new Uint8Array(0), bytes.subarray(1, 4098), bytes.subarray(4098)];
    for (const declared of [undefined, String(bytes.length)]) {
      const input = source(chunks, declared);
      const result = await readBodyBytes(input, 65536);
      expect(result.ok).toBe(true);
      if (!result.ok) throw Error(result.error);
      expect(result.value.byteLength).toBe(bytes.length);
      expect(result.value.buffer.byteLength).toBe(bytes.length);
      expect(result.value.every((value, i) => value === bytes[i])).toBe(true);
      expect(input.body.locked).toBe(false);
      expect(input.cancel).not.toHaveBeenCalled();
    }
  });

  it("counts multibyte JSON on the wire even with a split Unicode character", async () => {
    const bytes = encode(JSON.stringify({ name: "📁" }));
    const chunks = Array.from(bytes, (b) => Uint8Array.of(b));
    expect(await readBodyJson(source(chunks), bytes.length)).toEqual({ ok: true, value: { name: "📁" } });
    expect(await readBodyJson(source(chunks), bytes.length - 1)).toEqual(oversized);
    expect(await readBodyJson(source([Uint8Array.of(34, 255, 34)]), 3)).toEqual(invalid);
    expect(await readBodyJson(source([encode("{")]), 8)).toEqual(invalid);
  });

  it("accepts an empty JSON body only when the route allows it", async () => {
    const empty = { body: null, headers: new Headers() };
    expect(await readBodyBytes(empty, 0)).toEqual({ ok: true, value: new Uint8Array(0) });
    expect(await readBodyJson(empty, 0)).toEqual(invalid);
    expect(await readBodyJson(empty, 0, { allowEmpty: true })).toEqual({ ok: true, value: null });
  });

  it("discards a partial stream on disconnect and releases its lock", async () => {
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(encode("["));
      },
      pull(controller) {
        controller.error(new Error("disconnected"));
      },
    });
    expect(await readBodyBytes({ headers: new Headers(), body }, 20)).toEqual(invalid);
    expect(body.locked).toBe(false);
  });

  it("rejects invalid limits before attempting to allocate or read", async () => {
    const input = source([encode("data")]);
    for (const limit of [-1, Number.POSITIVE_INFINITY, Number.NaN, 1.1]) {
      await expect(readBodyBytes(input, limit)).rejects.toThrow(RangeError);
    }
    expect(input.reads()).toBe(0);
  });
});
