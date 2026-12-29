import { MiB } from "./formats";
import type { Segment } from "./text-section";

export type Cursor = { offset: number; line: number };
export type FoundText = Cursor & { length: number };
export type TextScan = { cursor: Cursor; matches: FoundText[] };
export const firstByte = { offset: 0, line: 1 };
export const passSize = 32 * MiB;
export const searchLimit = 5000;
export const perBatch = 100;
// Up to four UTF-8 bytes per query character, plus room to cross CRLF
// or a multibyte code point. The next read starts on a character boundary.
const edge = 1040;

export function literal(input: string, exact: boolean) {
  if (!input || input.length > 256 || /[\r\n\0]/.test(input)) throw Error("Enter up to 256 characters on one line.");
  return new RegExp(
    input.replace(/[.*+?^$|\-(){}[\]\\]/g, (ch) => (ch === "-" ? "\\x2d" : "\\" + ch)),
    exact ? "gu" : "giu",
  );
}

export class InvalidSection extends Error {}
/** Search one bounded range without duplicating text at the overlap. Store
 * only offsets. No excerpts, query strings or derived text leave the tab. */
export function matchRange(data: ArrayBuffer, total: number, start: Cursor, search: RegExp, room: number): TextScan {
  const bytes = new Uint8Array(data);
  const last = start.offset + bytes.length === total;
  if (!bytes.length || start.offset + bytes.length > total || (!last && bytes.length <= edge) || room < 1) throw Error("Incomplete range");
  const available = last ? bytes.length : bytes.length - edge;
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes, { stream: !last });
  } catch {
    throw new InvalidSection();
  }
  const encoder = new TextEncoder();
  let line = start.line,
    at = 0,
    chars = 0,
    through = 0;
  const hits: FoundText[] = [];
  function count(to: number) {
    for (; at < to; at++) if (bytes[at] === 13 || (bytes[at] === 10 && bytes[at - 1] !== 13)) line++;
  }
  search.lastIndex = 0;
  while (hits.length < room) {
    const hit = search.exec(content);
    if (!hit) break;
    const from = through + encoder.encode(content.slice(chars, hit.index)).length;
    if (from >= available) break;
    const length = encoder.encode(hit[0]).length;
    if (!length || length > 1024 || from + length > bytes.length) throw new InvalidSection();
    count(from);
    hits.push({ offset: start.offset + from, length, line });
    through = from + length;
    chars = search.lastIndex;
  }
  let next = hits.length === room ? through : Math.max(through, available);
  while (next < bytes.length && (bytes[next]! & 0xc0) === 0x80) next++;
  if (bytes[next] === 10 && bytes[next - 1] === 13) next++;
  count(next);
  return { matches: hits, cursor: { offset: start.offset + next, line } };
}

type Read = (range: Segment, signal: AbortSignal) => Promise<ArrayBuffer>;
export async function scanText(args: {
  total: number;
  from: Cursor;
  room: number;
  input: string;
  matchCase: boolean;
  complete: boolean;
  read: Read;
  signal: AbortSignal;
  onStep: (progress: TextScan) => void;
}) {
  const { total, signal } = args;
  const pattern = literal(args.input, args.matchCase);
  let cursor = args.from;
  let room = Math.min(args.room, perBatch);
  const until = args.complete ? total : Math.min(total, args.from.offset + passSize);
  // A small initial read keeps common matches fast. Grow to 4 MiB only
  // for long stretches. A bounded pass includes its look-ahead in the cap.
  let budget = passSize;
  let window = 256 * 1024;
  while (cursor.offset < until && room > 0) {
    signal.throwIfAborted();
    const length = Math.min(total - cursor.offset, window, args.complete ? Infinity : budget);
    if (length <= edge && cursor.offset + length < total) break;
    const data = await args.read({ offset: cursor.offset, length, total }, signal);
    signal.throwIfAborted();
    if (data.byteLength !== length) throw Error("Incomplete range");
    const step = matchRange(data, total, cursor, pattern, room);
    cursor = step.cursor;
    room -= step.matches.length;
    budget -= length;
    args.onStep(step);
    window = Math.min(window * 4, 4 * MiB);
    if (cursor.offset < until && room > 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}
