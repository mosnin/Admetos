import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { SequentialUpload } from "../../lib/upload";
import { partBytes } from "./storage-digest";

export type ReadMember = (signal: AbortSignal, consume: (chunk: Uint8Array) => Promise<void>) => Promise<void>;
export class ChangedMember extends Error {}

/** Group variable-sized decoder output into exact R2 upload parts. Back
 * pressure reaches the ZIP reader while a part is being acknowledged.
 * The scratch space belongs only to this single walk of the entry. */
export async function walkMember(
  read: ReadMember,
  size: number,
  signal: AbortSignal,
  inspect: (bytes: Uint8Array<ArrayBuffer>, index: number, read: number) => Promise<void>,
) {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(size) || size <= partBytes || size > 640 * partBytes) throw new ChangedMember();
  const block = new Uint8Array(partBytes);
  let index = 0,
    filled = 0,
    total = 0;
  try {
    await read(signal, async (chunk) => {
      signal.throwIfAborted();
      if (chunk.byteLength > size - total) throw new ChangedMember();
      let from = 0;
      while (from < chunk.byteLength) {
        const length = Math.min(chunk.byteLength - from, partBytes - filled);
        block.set(chunk.subarray(from, from + length), filled);
        filled += length;
        total += length;
        from += length;
        if (filled === partBytes || total === size) {
          await inspect(block.subarray(0, filled), index++, total);
          signal.throwIfAborted();
          filled = 0;
        }
      }
    });
    signal.throwIfAborted();
    if (filled || total !== size || index !== Math.ceil(size / partBytes)) throw new ChangedMember();
  } finally {
    block.fill(0);
  }
}
const digest = async (value: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", value));

/** The dry run reads the entire entry including its CRC before it can
 * appear as ready. No original bytes or individual digests are uploaded. */
export async function reviewMember(read: ReadMember, size: number, signal: AbortSignal, progress: (count: number) => void) {
  const parts: string[] = [];
  const original = sha256.create(),
    storage = sha256.create();
  let last = performance.now();
  try {
    await walkMember(read, size, signal, async (bytes, _index, count) => {
      for (let start = 0; start < bytes.length; start += 262144) {
        signal.throwIfAborted();
        original.update(bytes.subarray(start, start + 262144));
        if (performance.now() - last > 20) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          last = performance.now();
        }
      }
      const result = await digest(bytes);
      storage.update(result);
      parts.push(bytesToHex(result));
      progress(count);
    });
    return { source: bytesToHex(original.digest()), storage: bytesToHex(storage.digest()), parts };
  } finally {
    original.destroy();
    storage.destroy();
  }
}

/** Keep a reviewed entry bound to its exact ordered digests, even if
 * the browser's backing file changed or a transfer was interrupted. */
export function checkedMember(
  name: string,
  type: string,
  size: number,
  read: ReadMember,
  parts: readonly string[],
  signal: AbortSignal,
): SequentialUpload {
  return {
    name,
    type,
    size,
    async streamParts(length, write) {
      if (length !== partBytes || parts.length !== Math.ceil(size / partBytes)) throw new ChangedMember();
      await walkMember(read, size, signal, async (bytes, index) => {
        if (bytesToHex(await digest(bytes)) !== parts[index]) throw new ChangedMember();
        signal.throwIfAborted();
        // Blob snapshots these bytes before the buffer is reused.
        await write(new Blob([bytes]));
      });
    },
  };
}
