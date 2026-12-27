import { DRIVE_MAX_FILE_BYTES, DRIVE_PART_BYTES } from "@admetos/contracts";
import { AdmetosError } from "./http.js";

/** An immutable host object. A second read of a range must produce the same bytes. */
export interface AttachmentReader {
  readonly bytes: number;
  read(offset: number, length: number, signal?: AbortSignal): Uint8Array | Promise<Uint8Array>;
}

/** Bound to a complete input pass. Recreate this handle from the same source after restart. */
export interface AttachmentSource {
  readonly bytes: number;
  /** The Drive file checksum. For multipart data this covers the concatenated binary part digests. */
  readonly checksum: string;
  /** One-based. Checks a fresh copy against the prepared part before returning it. */
  part(number: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>>;
}

export const partCount = (bytes: number): number => Math.max(1, Math.ceil(bytes / DRIVE_PART_BYTES));
const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const digest = async (bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

function active(signal?: AbortSignal) {
  if (signal?.aborted) throw new AdmetosError("aborted");
}

/**
 * Match Drive's existing checksum rule. Up to 640 part digests and one owned part
 * at a time. Reading a remote source can itself cost a full transfer. This is
 * input verification. The product still controls access to the upload and file.
 */
export async function prepareAttachment(input: Uint8Array | AttachmentReader, signal?: AbortSignal): Promise<AttachmentSource> {
  const bytes = input instanceof Uint8Array ? input.byteLength : input?.bytes;
  const read =
    input instanceof Uint8Array
      ? (offset: number, length: number) => input.subarray(offset, offset + length)
      : typeof input?.read === "function"
        ? input.read.bind(input)
        : undefined;
  if (!read || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > DRIVE_MAX_FILE_BYTES) {
    throw new AdmetosError("invalid_argument");
  }
  const count = partCount(bytes);
  const hashes = new Uint8Array(count * 32);
  async function capture(n: number, signal?: AbortSignal) {
    active(signal);
    if (!Number.isInteger(n) || n < 1 || n > count) throw new AdmetosError("invalid_argument");
    const offset = (n - 1) * DRIVE_PART_BYTES;
    const size = Math.min(DRIVE_PART_BYTES, bytes - offset);
    let raw: Uint8Array;
    try {
      const answer = read!(offset, size, signal);
      raw = answer instanceof Uint8Array ? answer : await answer;
    } catch {
      active(signal);
      throw new AdmetosError("unavailable");
    }
    active(signal);
    if (!(raw instanceof Uint8Array) || raw.byteLength !== size) throw new AdmetosError("precondition_failed");
    // A Buffer.slice can alias the source. Own the selected bytes before hashing.
    const part = new Uint8Array(raw);
    const hash = await digest(part);
    active(signal);
    return { part, hash };
  }
  for (let n = 1; n <= count; n++) hashes.set((await capture(n, signal)).hash, (n - 1) * 32);
  const checksum = hex(count === 1 ? hashes : await digest(hashes));
  active(signal);
  return Object.freeze({
    bytes,
    checksum,
    async part(number: number, signal?: AbortSignal) {
      const { part, hash } = await capture(number, signal);
      if (hash.some((b, i) => b !== hashes[(number - 1) * 32 + i])) throw new AdmetosError("precondition_failed");
      return part;
    },
  });
}
