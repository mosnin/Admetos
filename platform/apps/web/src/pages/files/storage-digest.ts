import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { MiB } from "./formats";

export const partBytes = 8 * MiB;
const part = partBytes;
// Follow the storage service's multipart digest without ever collecting
// a whole file or depending on the browser's stream chunk boundaries.
export class Digest {
  private current = sha256.create();
  private parts = sha256.create();
  private sent = 0;
  private n = 0;
  constructor(private bytes: number) {}
  push(bytes: Uint8Array) {
    this.sent += bytes.length;
    if (this.sent > this.bytes) throw Error("Unexpected file size.");
    let offset = 0;
    while (offset < bytes.length) {
      const take = Math.min(part - this.n, bytes.length - offset);
      this.current.update(bytes.subarray(offset, offset + take));
      this.n += take;
      offset += take;
      if (this.n === part && this.bytes > part) {
        this.parts.update(this.current.digest());
        this.current = sha256.create();
        this.n = 0;
      }
    }
  }
  finish() {
    if (this.sent !== this.bytes) throw Error("The transfer ended early.");
    if (this.bytes <= part) return bytesToHex(this.current.digest());
    if (this.n) this.parts.update(this.current.digest());
    return bytesToHex(this.parts.digest());
  }
  clear() {
    this.current.destroy();
    this.parts.destroy();
  }
}

/** The D1 checksum uses the concatenated binary digests above for large
 * objects. Compute standard whole-file SHA-256 on the same pass. Never
 * buffer the entire stream or trust its chunk boundaries or claimed length. */
export async function streamDigests(
  stream: ReadableStream<Uint8Array>,
  bytes: number,
  signal: AbortSignal,
  progress?: (count: number) => void,
) {
  const reader = stream.getReader();
  const digest = new Digest(bytes);
  const whole = bytes > partBytes ? sha256.create() : undefined;
  let read = 0,
    lastDraw = performance.now(),
    lastYield = lastDraw;
  const stop = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw Error("Invalid byte count.");
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      const step = 256 * 1024;
      for (let i = 0; i < value.length; i += step) {
        signal.throwIfAborted();
        const slice = value.subarray(i, i + step);
        digest.push(slice);
        whole?.update(slice);
        read += slice.length;
        const now = performance.now();
        if (now - lastDraw > 100) {
          progress?.(read);
          lastDraw = now;
        }
        // When a fast stream resolves entirely as microtasks, let the UI
        // paint and process Cancel between bounded pieces of hashing work.
        if (now - lastYield > 20) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }
    }
    const storage = digest.finish();
    progress?.(read);
    signal.throwIfAborted();
    return { storage, source: whole ? bytesToHex(whole.digest()) : storage };
  } catch (err) {
    stop();
    throw err;
  } finally {
    signal.removeEventListener("abort", stop);
    reader.releaseLock();
    digest.clear();
    whole?.destroy();
  }
}
