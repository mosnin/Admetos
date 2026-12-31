/**
 * Request readers for Worker routes that must hand a complete value to
 * another service. A header permits early refusal, never a larger read.
 * Use a streaming interface for payloads that should not fit in memory.
 */
type Source = Pick<Request, "headers" | "body">;
export type BodyRead<T> = { ok: true; value: T } | { ok: false; error: "too_large" | "invalid" };

const invalid = { ok: false, error: "invalid" } as const;
const oversized = { ok: false, error: "too_large" } as const;

/** Count bytes before buffering. When present, Content-Length must agree
 * with the body. Stop at the first overflowing chunk and release the reader
 * without waiting for the sender to finish or acknowledge cancellation. */
export async function readBodyBytes(source: Source, maxBytes: number): Promise<BodyRead<Uint8Array<ArrayBuffer>>> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("Invalid body limit");
  const raw = source.headers.get("content-length");
  let length: number | undefined;
  if (raw !== null) {
    const valid = /^\d+$/.test(raw);
    length = Number(raw);
    if (!valid || length > maxBytes) {
      void source.body?.cancel().catch(() => undefined);
      return valid ? oversized : invalid;
    }
  }
  if (!source.body) return length ? invalid : { ok: true, value: new Uint8Array(0) };

  const reader = source.body.getReader();
  let bytes = new Uint8Array(0);
  let offset = 0;
  let done = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        done = true;
        break;
      }
      const next = offset + chunk.value.byteLength;
      if (next > maxBytes) return oversized;
      if (length !== undefined && next > length) return invalid;
      if (next > bytes.length) {
        // A known-size part needs one allocation. Unknown-size input grows
        // geometrically so tiny chunks cannot create an unbounded list.
        const capacity = length ?? Math.min(maxBytes, Math.max(next, 4096, bytes.length * 2));
        const larger = new Uint8Array(capacity);
        larger.set(bytes);
        bytes = larger;
      }
      bytes.set(chunk.value, offset);
      offset = next;
    }
  } catch {
    return invalid;
  } finally {
    if (!done) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (length !== undefined && offset !== length) return invalid;
  // Do not pass unused capacity across a service binding.
  return { ok: true, value: offset === bytes.length ? bytes : bytes.slice(0, offset) };
}

/** Parse UTF-8 JSON only after the complete encoded body fits. */
export async function readBodyJson(
  source: Source,
  maxBytes: number,
  options?: { allowEmpty?: boolean },
): Promise<BodyRead<unknown>> {
  const body = await readBodyBytes(source, maxBytes);
  if (!body.ok) return body;
  if (options?.allowEmpty && !body.value.length) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body.value)) };
  } catch {
    return invalid;
  }
}
