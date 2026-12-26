import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRIVE_MAX_FILE_BYTES } from "@admetos/contracts";
import { r2BlobStore } from "../src/blob.js";
import { streamVersion } from "../src/drive.js";
import { world } from "./harness.js";

const MiB = 1024 ** 2;
const bytes = DRIVE_MAX_FILE_BYTES;
const video = { object_key: "movie/v1", bytes, media_type: "video/mp4" };
const file = { name: "Scene.mp4" };
type Span = { offset: number; length: number };

// Node doesn't implement the Worker's fixed-length pipe. Check the requested
// length here. The local workerd suite exercises the real native stream.
const lengths: number[] = [];
beforeEach(() => {
  lengths.length = 0;
  vi.stubGlobal(
    "FixedLengthStream",
    class extends TransformStream<Uint8Array, Uint8Array> {
      constructor(length: number) {
        super();
        lengths.push(length);
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function sample(read: (span: Span, n: number) => { body: ReadableStream<Uint8Array>; version?: string } | null) {
  const spans: Span[] = [];
  const bucket = {
    async get(key: string, opts?: { range: Span }) {
      expect(key).toBe(video.object_key);
      const span = opts?.range ?? { offset: 0, length: bytes };
      spans.push(span);
      const entry = read(span, spans.length);
      return entry && { size: bytes, version: "one", etag: "same", ...entry };
    },
  };
  const drive = { ...world().drive, blobs: r2BlobStore(bucket as unknown as R2Bucket) };
  return { drive, spans };
}

function data(n: number, length = 1) {
  return { body: new Response(new Uint8Array(length).fill(n)).body! };
}

describe("R2 media playback", () => {
  it("streams the exact requested bytes across 4 GiB and two internal boundaries", async () => {
    const { drive, spans } = sample(({ length }, n) => data(n, length));
    const start = 4 * 1024 ** 3 - 512;
    const length = 10 * MiB + 23;
    const end = start + length - 1;
    const r = await streamVersion(drive, file, video, { range: "bytes=" + start + "-" + end });
    expect(r.status).toBe(206);
    expect(r.headers.get("content-range")).toBe("bytes " + start + "-" + end + "/" + bytes);
    expect(Number(r.headers.get("content-length"))).toBe(length);
    expect(lengths).toEqual([length]);
    const result = new Uint8Array(await r.arrayBuffer());
    expect(result.length).toBe(length);
    expect(spans).toEqual([
      { offset: start, length: 2 * MiB },
      { offset: start + 2 * MiB, length: 8 * MiB },
      { offset: start + 10 * MiB, length: 23 },
    ]);
    for (const [index, span] of spans.entries()) {
      const offset = span.offset - start;
      expect(result.subarray(offset, offset + span.length).every((v) => v === index + 1)).toBe(true);
    }
  });

  it("requests at most 43 contiguous ranges for the largest file", async () => {
    // One marker per R2 response avoids allocating 5 GiB in the unit test.
    const { drive, spans } = sample((_, n) => data(n));
    const r = await streamVersion(drive, file, video, {});
    expect(r.status).toBe(200);
    expect(lengths).toEqual([bytes]);
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual(Array.from({ length: 43 }, (_, i) => i + 1));
    let at = 0;
    for (const span of spans) {
      expect(span.offset).toBe(at);
      expect(span.length).toBeLessThanOrEqual(128 * MiB);
      at += span.length;
    }
    expect(at).toBe(bytes);
  });

  it("cancels the current R2 read without starting another after a seek", async () => {
    const cancel = vi.fn();
    const { drive, spans } = sample(() => ({ body: new ReadableStream<Uint8Array>({ cancel }) }));
    const r = await streamVersion(drive, file, { ...video, media_type: "audio/wav" }, { range: "bytes=192-" });
    await r.body!.cancel();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(spans).toEqual([{ offset: 192, length: 2 * MiB }]);
  });

  it.each(["replaced", "removed"])("ends the stream if the pinned R2 object is %s", async (change) => {
    const { drive, spans } = sample((_, n) => (n === 1 ? data(1) : change === "removed" ? null : { ...data(2), version: "two" }));
    const r = await streamVersion(drive, file, video, {});
    await expect(r.arrayBuffer()).rejects.toThrow("Media version unavailable");
    expect(spans).toHaveLength(2);
  });

  it("uses one native read for a download, a small seek or a non-media request", async () => {
    const { drive, spans } = sample((_, n) => data(n));
    const binary = { ...video, media_type: "application/octet-stream" };
    for (const [version, opts] of [
      [video, { download: true }],
      [video, { range: "bytes=-101" }],
      [binary, {}],
    ] as const) {
      const r = await streamVersion(drive, file, version, opts);
      await r.body!.cancel();
    }
    expect(lengths).toEqual([]);
    expect(spans).toEqual([
      { offset: 0, length: bytes },
      { offset: bytes - 101, length: 101 },
      { offset: 0, length: bytes },
    ]);
  });
});
