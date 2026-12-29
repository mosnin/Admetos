import { describe, expect, it, vi } from "vitest";
import { localMedia, needsInlineMedia, releaseLocal } from "../src/pages/files/local-media";
import { MiB } from "../src/pages/files/formats";

describe("Local media transport", () => {
  it("preserves all bytes and final base64 padding across complete and partial chunks", () => {
    for (const len of [0, 1, 2, 3, 24575, 24576, 24577, 51001]) {
      const bytes = new Uint8Array(len).map((_, n) => (n * 113 + 17) % 256);
      expect(localMedia(bytes.buffer, "video/mp4", true)).toBe("data:video/mp4;base64," + Buffer.from(bytes).toString("base64"));
    }
  });
  it("keeps unknown, active and decorated MIME types out of both paths", () => {
    for (const type of [
      "image/svg+xml",
      "application/octet-stream",
      "image/html",
      "text/html",
      "video/mp4;base64,test",
      "audio/mpeg;",
      "image/png\ntext/html",
      "video/mpeg,html",
    ]) {
      for (const inline of [true, false]) expect(() => localMedia(new ArrayBuffer(1), type, inline)).toThrow();
    }
    expect(() => localMedia(new ArrayBuffer(32 * MiB + 1), "image/png", true)).toThrow();
  });
  it("uses the inline copy only for offline previews on a disconnected device that rejects local reads", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    try {
      expect(await needsInlineMedia(true)).toBe(false);
      const unreadable = vi.spyOn(Blob.prototype, "arrayBuffer").mockRejectedValue(new Error("Disconnected"));
      expect(await needsInlineMedia(false)).toBe(false);
      expect(unreadable).not.toHaveBeenCalled();
      expect(await needsInlineMedia(true)).toBe(true);
      expect(unreadable).toHaveBeenCalledOnce();
      vi.stubGlobal("navigator", { onLine: true });
      expect(await needsInlineMedia(true)).toBe(false);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
  it("revokes only object URLs", () => {
    const clear = vi.spyOn(URL, "revokeObjectURL");
    try {
      const url = localMedia(new ArrayBuffer(1), "image/png", false);
      expect(url.startsWith("blob:")).toBe(true);
      releaseLocal(localMedia(new ArrayBuffer(1), "image/png", true));
      releaseLocal(undefined);
      expect(clear).not.toHaveBeenCalled();
      releaseLocal(url);
      expect(clear).toHaveBeenCalledExactlyOnceWith(url);
    } finally {
      clear.mockRestore();
    }
  });
});
