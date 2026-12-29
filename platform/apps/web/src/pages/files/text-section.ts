import type { SourcePosition } from "./citation";

export const pageSize = 64 * 1024;
export type Segment = { offset: number; length: number; total: number };
type Bytes = NonNullable<SourcePosition["bytes"]>;

export function sectionRange(total: number, index: number, mark?: Bytes): Segment {
  const start = index * pageSize;
  if (!Number.isSafeInteger(total) || total < 1 || !Number.isSafeInteger(index) || index < 0 || start >= total)
    throw new Error("Section is outside this version");
  // Leave space for a partial UTF-8 sequence and a citation crossing a boundary.
  const offset = Math.max(0, start - 4);
  const end = mark && mark.offset >= start && mark.offset < start + pageSize && mark.length <= 2048 ? mark.offset + mark.length : 0;
  const limit = Math.min(total, Math.max(end, start + pageSize) + 4);
  return { total, offset, length: limit - offset };
}

export function readSection(data: ArrayBuffer, range: Segment, index: number, mark?: Bytes) {
  const bytes = new Uint8Array(data);
  if (bytes.length !== range.length) throw new Error("Incomplete section");
  const { offset, total } = range;
  // Assign a multibyte character and CRLF pair to the section in which
  // each starts. No replacement characters or duplicate lines on next.
  const align = (at: number) => {
    let n = Math.min(at, total) - offset;
    for (let i = 0; i < 3 && ((bytes[n] ?? 0) & 0xc0) === 0x80; i++) n++;
    if (bytes[n] === 10 && bytes[n - 1] === 13) n++;
    return n;
  };
  const start = align(index * pageSize),
    end = align((index + 1) * pageSize);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const decode = (a: number, b: number) => decoder.decode(bytes.subarray(a, b));
  const make = (before: string, hit: string, after: string, to: number) => ({
    before: index === 0 ? before.replace(/^\uFEFF/, "") : before,
    hit,
    after,
    from: start + offset,
    to: to + offset,
  });
  if (
    mark &&
    mark.offset >= start + offset &&
    mark.offset < end + offset &&
    mark.length >= 1 &&
    mark.length <= 2048 &&
    mark.offset + mark.length <= total
  ) {
    const a = mark.offset - offset,
      b = a + mark.length;
    try {
      return make(decode(start, a), decode(a, b), decode(b, Math.max(end, b)), Math.max(end, b));
    } catch {
      /* An incoming URL may split a character. Ignore the optional highlight. */
    }
  }
  return make(decode(start, end), "", "", end);
}
