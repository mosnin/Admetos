// Loaded only in the isolated worker and in interoperability tests.
// The on-disk format is age v1 with no Files-specific framing or sidecars.
import { Decrypter, Encrypter, armor, generateIdentity, identityToRecipient } from "age-encryption";

export type Origin = { size: number; input: File | ReadableStream<Uint8Array> };
export type Job =
  { kind: "encrypt"; recipients: string[] } | { kind: "decrypt"; key: File } | { kind: "rotate"; key: File; recipients: string[] };
export const limit = 32 * 1024 ** 2;
export function recipients(values: string[]) {
  if (values.length < 1 || values.length > 2 || new Set(values).size !== values.length) throw Error();
  const writer = new Encrypter();
  for (const publicKey of values) {
    if (publicKey.length > 4096 || !/^age1[a-z0-9]+$/.test(publicKey)) throw Error();
    writer.addRecipient(publicKey);
  }
  return writer;
}
export async function createKey() {
  const key = await generateIdentity();
  const publicKey = await identityToRecipient(key);
  return {
    publicKey,
    secret: new Blob(["# Keep this age identity private.\n# public key: ", publicKey, "\n", key, "\n"], { type: "application/octet-stream" }),
  };
}
async function identity(file: File) {
  if (!file.size || file.size > 8192) throw Error();
  const values = (await file.text())
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter((v) => v && !v.startsWith("#"));
  if (values.length !== 1 || !values[0]?.startsWith("AGE-SECRET-KEY-")) throw Error();
  return values[0];
}
export async function recipient(file: File) {
  return identityToRecipient(await identity(file));
}
function bytes(input: Origin["input"]) {
  return input instanceof ReadableStream ? input : input.stream();
}
async function binary(origin: Origin) {
  const { size } = origin;
  const reader = bytes(origin.input).getReader();
  const queue: Uint8Array[] = [];
  let total = 0;
  while (total < 5) {
    const { value, done } = await reader.read();
    if (done) throw Error();
    queue.push(value);
    total += value.byteLength;
  }
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (queue.length) return controller.enqueue(queue.shift()!);
      const { value, done } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  if (queue[0]?.[0] !== 45) return { stream, size };
  if (size > limit) throw Error();
  const decoded = armor.decode(await new Response(stream).text());
  return { stream: new Blob([new Uint8Array(decoded)]).stream(), size: decoded.length };
}
export async function transform(job: Job, origin: Origin) {
  if (!Number.isSafeInteger(origin.size) || origin.size < 0 || origin.size > 5 * 1024 ** 3) throw Error();
  let stream: ReadableStream<Uint8Array>, size: number;
  if (job.kind === "encrypt") {
    stream = bytes(origin.input);
    size = origin.size;
  } else {
    const reader = new Decrypter();
    reader.addIdentity(await identity(job.key));
    const encrypted = await binary(origin);
    const opened = await reader.decrypt(encrypted.stream);
    size = opened.size(encrypted.size);
    stream = opened;
  }
  if (job.kind === "decrypt") return { stream, size };
  const sealed = await recipients(job.recipients).encrypt(stream);
  return { stream: sealed, size: sealed.size(size) };
}

// Bound memory and respect downstream backpressure. Always drive the
// reader past the final chunk before committing a file or an upload.
export async function* blocks(stream: ReadableStream<Uint8Array>, size: number, blockSize: number) {
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(blockSize) || blockSize < 1 || blockSize > 16 * 1024 ** 2) throw Error();
  const reader = stream.getReader();
  let remaining = size;
  let block = new Uint8Array(Math.min(remaining, blockSize)),
    used = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let offset = 0;
      if (value.byteLength > remaining) throw Error();
      while (offset < value.byteLength) {
        const n = Math.min(block.length - used, value.byteLength - offset);
        block.set(value.subarray(offset, offset + n), used);
        used += n;
        offset += n;
        remaining -= n;
        if (used === block.length && remaining) {
          yield block.buffer;
          block = new Uint8Array(Math.min(remaining, blockSize));
          used = 0;
        }
      }
    }
    if (remaining !== 0) throw Error();
    if (used || size === 0) yield block.buffer;
  } finally {
    reader.releaseLock();
  }
}
